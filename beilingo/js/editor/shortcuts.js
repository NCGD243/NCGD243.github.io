/**
 * 编辑器快捷键。
 *
 * 集中定义按键 → 动作的映射，并在 `bind()` 里统一挂监听。
 * 各动作通过 handlers 注入，快捷键模块本身不直接操作 DOM 或数据。
 *
 * 平台差异：macOS 用 Cmd（metaKey），其它平台用 Ctrl。
 */

/** 是否 macOS */
export const IS_MAC = /mac|iphone|ipad|ipod/i.test(
  (typeof navigator !== "undefined" && (navigator.platform || navigator.userAgent)) || ""
);

/** 用于界面上显示的组合键前缀，例如 "⌘S" / "Ctrl+S" */
export const MOD_LABEL = IS_MAC ? "⌘" : "Ctrl";

/**
 * 快捷键表。
 *   key      : KeyboardEvent.key 的小写形式
 *   mod      : 需要 Ctrl / Cmd
 *   alt/shift: 需要 Alt / Shift
 *   run      : handlers 里的方法名
 *   allowInField : 焦点在输入框里时是否也触发
 *   label    : 给人看的说明
 */
export const SHORTCUTS = [
  { key: "s", mod: true, run: "save", allowInField: true, label: `${MOD_LABEL}+S`, desc: "保存" },
  { key: "enter", mod: true, run: "save", allowInField: true, label: `${MOD_LABEL}+Enter`, desc: "保存" },

  { key: "arrowdown", alt: true, run: "nextQuestion", allowInField: false, label: "Alt+↓", desc: "下一题" },
  { key: "arrowup", alt: true, run: "prevQuestion", allowInField: false, label: "Alt+↑", desc: "上一题" },
  { key: "arrowdown", alt: true, shift: true, run: "nextLesson", allowInField: false, label: "Alt+Shift+↓", desc: "下一个小节" },
  { key: "arrowup", alt: true, shift: true, run: "prevLesson", allowInField: false, label: "Alt+Shift+↑", desc: "上一个小节" },

  { key: "d", mod: true, run: "duplicateQuestion", allowInField: false, label: `${MOD_LABEL}+D`, desc: "复制当前题目" },
  { key: "enter", mod: true, shift: true, run: "addQuestion", allowInField: false, label: `${MOD_LABEL}+Shift+Enter`, desc: "新增题目" },

  { key: "delete", run: "deleteQuestion", allowInField: false, label: "Delete", desc: "删除当前题目" },
  { key: "backspace", mod: true, run: "deleteQuestion", allowInField: false, label: `${MOD_LABEL}+Backspace`, desc: "删除当前题目" },

  // 选项移动要在选项输入框里能用——不然得先点出输入框再按，反而更别扭。
  // 组合键带 Ctrl/Cmd，不会和输入本身冲突。
  { key: "arrowup", mod: true, alt: true, run: "moveOptionUp", allowInField: true, label: `${MOD_LABEL}+Alt+↑`, desc: "选项上移" },
  { key: "arrowdown", mod: true, alt: true, run: "moveOptionDown", allowInField: true, label: `${MOD_LABEL}+Alt+↓`, desc: "选项下移" },

  { key: "escape", run: "exitQuestion", allowInField: true, label: "Esc", desc: "回到题目列表" }
];

/** 焦点是否在可编辑元素里（输入框、文本域、下拉、可选区） */
export function isEditingField(element) {
  if (!element) return false;
  const tag = element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(element.isContentEditable);
}

/** 把一条快捷键渲染成界面上显示的文字 */
export function shortcutLabelOf(run) {
  return SHORTCUTS.filter(s => s.run === run).map(s => s.label);
}

/**
 * 判断事件是否精确匹配某条规则。
 * 修饰键必须一一对上：Ctrl+S 不能吃掉 Ctrl+Shift+S。
 */
function matches(event, shortcut) {
  const key = String(event.key || "").toLowerCase();
  if (key !== shortcut.key) return false;

  // macOS 上 Cmd 和 Ctrl 都算「mod」，其它平台只有 Ctrl
  const modPressed = IS_MAC ? (event.metaKey || event.ctrlKey) : event.ctrlKey;
  const wantMod = Boolean(shortcut.mod);
  if (modPressed !== wantMod) return false;

  if (Boolean(shortcut.alt) !== event.altKey) return false;
  if (Boolean(shortcut.shift) !== event.shiftKey) return false;
  return true;
}

/**
 * 挂上快捷键监听。
 *
 * @param {object} handlers 形如 { save: fn, nextQuestion: fn, ... }
 * @returns {() => void} 解绑函数
 */
export function bindShortcuts(handlers) {
  const onKeyDown = event => {
    // 输入法组合中不抢按键
    if (event.isComposing) return;

    const inField = isEditingField(event.target);

    for (const shortcut of SHORTCUTS) {
      if (!matches(event, shortcut)) continue;
      if (inField && !shortcut.allowInField) continue;

      const handler = handlers[shortcut.run];
      if (typeof handler !== "function") continue;

      event.preventDefault();
      event.stopPropagation();
      handler(event);
      return;
    }
  };

  document.addEventListener("keydown", onKeyDown, true);
  return () => document.removeEventListener("keydown", onKeyDown, true);
}
