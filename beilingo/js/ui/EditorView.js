import { POEMS, loadPoem } from "../data/poem.js";
import { REPO, IS_LOCAL, GitHubError, loadJsonFile, saveJsonFile, fileUrl } from "../editor/github.js";
import {
  QUESTION_TYPES,
  createQuestion,
  coordinateOptions,
  parseCoordinate,
  validateQuestion,
  renumberQuestions,
  formatCoordinates,
  stripPunct,
  cloneData
} from "../editor/editorData.js";
import { escapeHtml } from "./LoginDialog.js";
import { numbersToTone, convertInputInPlace } from "../editor/pinyin.js";
import { bindShortcuts, SHORTCUTS, isEditingField } from "../editor/shortcuts.js";

/**
 * 题库编辑器。
 *
 * 数据流：GitHub Contents API → 内存草稿 → 校验 → 回写 exercise.json。
 * 所有改动都停留在内存里，只有点「保存并提交」才发请求；
 * 离开时若有未保存改动会二次确认，避免误丢。
 */
export class EditorView {
  constructor(root, { session, onExit, onSessionLost }) {
    this.root = root;
    this.session = session;
    this.onExit = onExit;
    this.onSessionLost = onSessionLost;

    this.poemEntries = POEMS;
    this.selected = POEMS[0] ?? null;

    /** { entry, poem, sha, sections, dirty, path } */
    this.draft = null;
    this.loading = false;
    this.loadError = "";
    this.saving = false;
    this.selectedSectionId = null;
    this.selectedLessonIndex = 0;
    this.selectedQuestionIndex = null;
    this.toast = null;
    this.toastTimer = null;
  }

  /** 顶部显示的身份：本地模式标明改的是磁盘，线上模式显示 GitHub 账号 */
  userLabel() {
    return this.session?.local ? "本地文件" : `@${this.session?.login ?? ""}`;
  }

  userTooltip() {
    if (this.session?.local) return `${REPO.dataPath} · 直接写入磁盘`;
    return `@${this.session?.login ?? ""} · ${REPO.owner}/${REPO.repo}@${REPO.branch}`;
  }

  /* ---------------------------------------------------------------- */
  /* 渲染                                                              */
  /* ---------------------------------------------------------------- */

  /**
   * 重绘前记下各滚动容器的位置，重绘后接回去。
   *
   * 编辑器每次增删题目、切题型都会重建 DOM，浏览器会把滚动位置归零，
   * 用户编辑靠后的题目时会被弹回顶部。这里统一兜住，所有重绘路径都受益。
   */
  /** 快捷键说明面板：默认收起，点顶部「⌨ 快捷键」展开 */
  renderShortcutPanel() {
    const rows = SHORTCUTS
      // 同一个动作可能有多个键位，合并显示
      .reduce((list, item) => {
        const hit = list.find(x => x.desc === item.desc);
        if (hit) hit.keys.push(item.label);
        else list.push({ desc: item.desc, keys: [item.label] });
        return list;
      }, [])
      .map(({ desc, keys }) => `
        <li>
          <span>${escapeHtml(desc)}</span>
          <span class="editor-shortcut-keys">
            ${keys.map(k => `<kbd>${escapeHtml(k)}</kbd>`).join(" / ")}
          </span>
        </li>
      `).join("");

    return `
      <div class="editor-shortcuts" hidden>
        <div class="editor-shortcuts-card" role="dialog" aria-label="快捷键">
          <div class="editor-shortcuts-head">
            <h2>快捷键</h2>
            <button class="text-button editor-shortcuts-close" type="button" aria-label="关闭">✕</button>
          </div>
          <ul class="editor-shortcuts-list">${rows}</ul>
          <p class="editor-field-hint">
            在输入框里时，<kbd>Alt</kbd> / <kbd>Delete</kbd> 类快捷键不生效，避免误删。
          </p>
        </div>
      </div>
    `;
  }

  toggleShortcutPanel(force) {
    const panel = this.root.querySelector(".editor-shortcuts");
    const toggle = this.root.querySelector(".editor-shortcuts-toggle");
    if (!panel) return;
    const next = force ?? panel.hidden;
    panel.hidden = !next;
    toggle?.setAttribute("aria-expanded", String(next));
    if (next) panel.querySelector(".editor-shortcuts-close")?.focus();
    else toggle?.focus();
  }

  captureScroll() {
    const pick = selector => {
      const el = this.root.querySelector(selector);
      return el ? { top: el.scrollTop, left: el.scrollLeft } : null;
    };
    return {
      detail: pick(".editor-detail"),
      sidebar: pick(".editor-sidebar"),
      lessons: pick(".editor-lesson-list")
    };
  }

  restoreScroll(snapshot) {
    if (!snapshot) return;
    const apply = (selector, state) => {
      if (!state) return;
      const el = this.root.querySelector(selector);
      if (!el) return;
      if (state.top) el.scrollTop = state.top;
      if (state.left) el.scrollLeft = state.left;
    };
    apply(".editor-detail", snapshot.detail);
    apply(".editor-sidebar", snapshot.sidebar);
    apply(".editor-lesson-list", snapshot.lessons);
  }

  render() {
    const scroll = this.captureScroll();
    this.root.innerHTML = `
      <div class="editor-shell">
        <header class="editor-header">
          <div class="editor-header-main">
            <p class="eyebrow">题库编辑</p>
            <h1>编辑题目</h1>
          </div>
          <div class="editor-header-actions">
            <span class="editor-user" title="${escapeHtml(this.userTooltip())}">
              ${this.session.avatarUrl
                ? `<img class="editor-user-avatar" src="${escapeHtml(this.session.avatarUrl)}" alt="" referrerpolicy="no-referrer" />`
                : ""}
              <span class="editor-user-name">${escapeHtml(this.userLabel())}</span>
            </span>
            ${this.session.local
              ? ""
              : `<button class="secondary-button editor-logout" type="button">退出登录</button>`}
            <button class="text-button editor-shortcuts-toggle" type="button"
              aria-expanded="false" title="查看快捷键">⌨ 快捷键</button>
            <button class="text-button editor-back" type="button">← 返回选诗</button>
          </div>
          ${this.renderShortcutPanel()}
        </header>
        <div class="editor-body">
          <nav class="editor-sidebar" aria-label="选择要编辑的诗">
            <h2 class="editor-sidebar-title">选择诗篇</h2>
            <div class="editor-poem-list">
              ${this.renderPoemList()}
            </div>
          </nav>
          <main class="editor-main">
            ${this.renderMain()}
          </main>
        </div>
        <div class="editor-toast" role="status" aria-live="polite" hidden></div>
      </div>
    `;

    this.bindShellEvents();
    this.restoreScroll(scroll);
    if (this.selected && (!this.draft || this.draft.entry.name !== this.selected.name ||
        this.draft.entry.level !== this.selected.level)) {
      this.loadSelected();
    }
    this.renderToast();
    return this;
  }

  renderPoemList() {
    if (!this.poemEntries.length) {
      return `<p class="editor-empty">还没有可用诗篇。</p>`;
    }
    const groups = new Map();
    this.poemEntries.forEach(entry => {
      if (!groups.has(entry.level)) groups.set(entry.level, []);
      groups.get(entry.level).push(entry);
    });
    return [...groups.entries()].map(([level, entries]) => `
      <div class="editor-poem-group">
        <p class="editor-poem-group-title">${escapeHtml(level)}</p>
        ${entries.map(entry => {
          const active = this.selected && this.selected.level === entry.level &&
            this.selected.name === entry.name;
          return `
            <button class="editor-poem-item${active ? " is-active" : ""}" type="button"
              data-level="${escapeHtml(entry.level)}" data-poem="${escapeHtml(entry.name)}"
              aria-current="${active ? "true" : "false"}">
              ${escapeHtml(entry.name)}
            </button>
          `;
        }).join("")}
      </div>
    `).join("");
  }

  renderMain() {
    if (this.loading) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">⏳</p>
          <p>正在从 GitHub 读取题库…</p>
        </div>
      `;
    }
    if (this.loadError) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">⚠️</p>
          <p class="editor-placeholder-text">${escapeHtml(this.loadError)}</p>
          <button class="secondary-button editor-retry" type="button">重试</button>
        </div>
      `;
    }
    if (!this.draft) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">👈</p>
          <p>从左侧选一首诗开始编辑。</p>
        </div>
      `;
    }
    return `
      ${this.renderToolbar()}
      <div class="editor-workspace">
        ${this.renderLessonList()}
        <section class="editor-detail" aria-label="题目详情" tabindex="-1">
          ${this.renderDetail()}
        </section>
      </div>
    `;
  }

  renderToolbar() {
    const { entry, poem, dirty } = this.draft;
    return `
      <div class="editor-toolbar">
        <div class="editor-toolbar-title">
          <h2>《${escapeHtml(poem.title || entry.name)}》</h2>
          <p class="editor-toolbar-meta">
            ${escapeHtml(entry.level)} · ${poem.author.map(escapeHtml).join(" · ")}
            · ${poem.couplets.length} 联 ${poem.couplets.reduce((sum, c) => sum + c.length, 0)} 句
            ${dirty ? `<span class="editor-dirty">● 未保存</span>` : ""}
          </p>
        </div>
        <div class="editor-toolbar-actions">
          ${REPO?.owner && REPO?.repo ? `
            <a class="editor-link" href="${escapeHtml(fileUrl(entry, 'exercise.json'))}"
              target="_blank" rel="noopener">${IS_LOCAL ? "在本机打开" : "在 GitHub 查看"}</a>
          ` : ""}
          <button class="secondary-button editor-reload" type="button"
            ${dirty ? "disabled" : ""}>重新加载</button>
          <button class="primary-button editor-save" type="button"
            ${this.saving ? "disabled" : ""}>
            ${this.saving ? "提交中…" : IS_LOCAL ? "保存到本地" : "保存并提交"}
          </button>
        </div>
      </div>
    `;
  }

  renderLessonList() {
    const { sections, poem } = this.draft;
    const sectionIds = Object.keys(sections);
    if (!sectionIds.length) {
      return `<aside class="editor-lesson-list"><p class="editor-empty">这首诗还没有题库。</p></aside>`;
    }
    const activeSectionId = this.selectedSectionId && sections[this.selectedSectionId]
      ? this.selectedSectionId
      : sectionIds[0];

    // 延迟到事件里再同步，避免在渲染期改 state
    queueMicrotask(() => {
      if (!this.draft) return;
      this.selectedSectionId = activeSectionId;
      const lessons = sections[activeSectionId]?.lessons ?? [];
      if (!lessons[this.selectedLessonIndex]) {
        this.selectedLessonIndex = 0;
        this.selectedQuestionIndex = null;
      }
    });

    return `
      <aside class="editor-lesson-list" aria-label="阶段与课程">
        <div class="editor-section-tabs" role="tablist" aria-label="阶段">
          ${sectionIds.map(id => {
            const section = sections[id];
            const questionCount = section.lessons
              .reduce((sum, lesson) => sum + (lesson.questions?.length ?? 0), 0);
            const active = id === activeSectionId;
            return `
              <button class="editor-section-tab${active ? " is-active" : ""}" type="button"
                data-section="${escapeHtml(id)}" role="tab" aria-selected="${active}">
                <span class="editor-section-tab-name">${escapeHtml(section.name || id)}</span>
                <span class="editor-section-tab-count">${questionCount} 题</span>
              </button>
            `;
          }).join("")}
        </div>
        <div class="editor-lessons">
          ${this.renderLessons(activeSectionId)}
        </div>
      </aside>
    `;
  }

  renderLessons(sectionId) {
    const lessons = this.draft.sections[sectionId]?.lessons ?? [];
    if (!lessons.length) {
      return `
        <p class="editor-empty">这个阶段还没有课程。</p>
        <button class="secondary-button editor-add-lesson" type="button"
          data-section="${escapeHtml(sectionId)}">+ 新建课程</button>
      `;
    }
    return lessons.map((lesson, lessonIndex) => {
      const open = lessonIndex === this.selectedLessonIndex;
      const questions = lesson.questions ?? [];
      return `
        <div class="editor-lesson${open ? " is-open" : ""}">
          <button class="editor-lesson-head" type="button"
            data-lesson="${lessonIndex}" aria-expanded="${open}">
            <span class="editor-lesson-index">${lessonIndex + 1}</span>
            <span class="editor-lesson-name">${escapeHtml(lesson.name || lesson.id)}</span>
            <span class="editor-lesson-count">${questions.length} 题</span>
            <span class="editor-lesson-caret" aria-hidden="true">${open ? "▾" : "▸"}</span>
          </button>
          ${open ? `
            <ol class="editor-question-list">
              ${questions.map((question, questionIndex) => {
                const active = questionIndex === this.selectedQuestionIndex;
                const typeLabel = QUESTION_TYPES
                  .find(item => item.value === question.type)?.label ?? question.type;
                return `
                  <li>
                    <button class="editor-question-item${active ? " is-active" : ""}" type="button"
                      data-question="${questionIndex}">
                      <span class="editor-question-type">${escapeHtml(typeLabel)}</span>
                      <span class="editor-question-text">${escapeHtml(this.questionSummary(question))}</span>
                    </button>
                  </li>
                `;
              }).join("") || `<li class="editor-empty">这节还没有题目。</li>`}
            </ol>
            <div class="editor-lesson-actions">
              <button class="text-button editor-add-question" type="button"
                data-lesson="${lessonIndex}">+ 新建题目</button>
              <button class="text-button editor-remove-lesson" type="button"
                data-lesson="${lessonIndex}">删除本节</button>
            </div>
          ` : ""}
        </div>
      `;
    }).join("");
  }

  /* ---------------------------------------------------------------- */
  /* 详情面板                                                          */
  /* ---------------------------------------------------------------- */

  questionSummary(question) {
    const info = question.otherInfo ?? {};
    if (question.type === "read") return info.line || "（空）";
    if (question.type === "option") return info.content || info.prompt || "（空）";
    if (question.type === "spell") return `${info.content ?? ""} → ${info.answer ?? ""}`;
    if (question.type === "order") return (info.lines ?? []).join(" / ");
    return question.type;
  }

  currentLesson() {
    if (!this.draft) return null;
    return this.draft.sections[this.selectedSectionId]?.lessons[this.selectedLessonIndex] ?? null;
  }

  currentQuestion() {
    const lesson = this.currentLesson();
    if (!lesson || this.selectedQuestionIndex === null) return null;
    return lesson.questions[this.selectedQuestionIndex] ?? null;
  }

  renderDetail() {
    const lesson = this.currentLesson();
    if (!lesson) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">📝</p>
          <p>从左边的课程里选一题开始编辑。</p>
        </div>
      `;
    }
    const question = this.currentQuestion();
    if (!question) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">👆</p>
          <p>点击左侧题目查看和修改。</p>
          <button class="secondary-button editor-add-question" type="button"
            data-lesson="${this.selectedLessonIndex}">+ 新建题目</button>
        </div>
      `;
    }
    return this.renderQuestionForm(question);
  }

  renderQuestionForm(question) {
    const info = question.otherInfo ?? {};
    const pinyin = question.pinyinInfo ?? { show: false };
    const currentType = QUESTION_TYPES.find(item => item.value === question.type);
    const errors = validateQuestion(this.draft ? this.normalizeForValidation(question) : question,
      this.draft?.poem ?? { couplets: [] });

    return `
      <div class="editor-form" data-question-form>
        <div class="editor-form-head">
          <div>
            <p class="editor-form-id">${escapeHtml(question.id || "新题目")}</p>
            <h3>${escapeHtml(this.currentLesson()?.name ?? "")} · 第 ${
              (this.selectedQuestionIndex ?? 0) + 1} 题</h3>
          </div>
          <div class="editor-form-head-actions">
            <button class="text-button editor-duplicate" type="button">复制</button>
            <button class="text-button editor-delete" type="button">删除</button>
          </div>
        </div>

        <div class="editor-form-grid">
          <label class="editor-field">
            <span class="editor-field-label">题型</span>
            <select class="editor-input" data-field="type">
              ${QUESTION_TYPES.map(item => `
                <option value="${escapeHtml(item.value)}"
                  ${item.value === question.type ? "selected" : ""}>${escapeHtml(item.label)}</option>
              `).join("")}
            </select>
            <span class="editor-field-hint">${escapeHtml(currentType?.hint ?? "")}</span>
          </label>

          <label class="editor-field">
            <span class="editor-field-label">题干提示 prompt</span>
            <input class="editor-input" type="text" data-field="prompt"
              value="${escapeHtml(question.prompt ?? "")}" />
          </label>
        </div>

        ${this.renderTypeFields(question)}

        <div class="editor-form-grid">
          <div class="editor-field">
            <span class="editor-field-label">高亮诗句 highlighted</span>
            <div class="editor-coord-list" data-list="highlighted">
              ${this.renderCoordinateRows("highlighted", question.highlighted ?? [])}
            </div>
            <button class="editor-add-coord" type="button" data-list="highlighted">+ 添加高亮</button>
          </div>
          <div class="editor-field">
            <span class="editor-field-label">覆盖诗句 covered</span>
            <div class="editor-coord-list" data-list="covered">
              ${this.renderCoordinateRows("covered", question.covered ?? [])}
            </div>
            <button class="editor-add-coord" type="button" data-list="covered">+ 添加覆盖</button>
          </div>
        </div>

        ${errors.length ? `
          <ul class="editor-errors" role="alert">
            ${errors.map(error => `<li>${escapeHtml(error)}</li>`).join("")}
          </ul>
        ` : `<p class="editor-ok">✓ 这道题通过校验</p>`}
      </div>
    `;
  }

  normalizeForValidation(question) {
    // 表单里坐标可能是字符串，校验前统一成数字对
    const fix = list => (list ?? [])
      .map(item => Array.isArray(item) ? item : parseCoordinate(item))
      .filter(Boolean);
    return {
      ...question,
      covered: fix(question.covered),
      highlighted: fix(question.highlighted)
    };
  }

  renderTypeFields(question) {
    const info = question.otherInfo ?? {};
    const pinyinInfo = question.pinyinInfo ?? { show: false };

    if (question.type === "read") {
      return `
        <div class="editor-form-grid">
          <label class="editor-field">
            <span class="editor-field-label">朗读内容 line（纯汉字）</span>
            <input class="editor-input" type="text" data-field="otherInfo.line"
              value="${escapeHtml(info.line ?? "")}" />
          </label>
          <div class="editor-field">
            <label class="editor-checkbox">
              <input type="checkbox" data-field="pinyinInfo.show"
                ${pinyinInfo.show ? "checked" : ""} />
              <span>显示拼音</span>
            </label>
            <input class="editor-input" type="text" data-field="pinyinInfo.pinyin"
              data-pinyin="tone" autocomplete="off" spellcheck="false"
              placeholder="chuang2 qian2 → chuáng qián"
              value="${escapeHtml(pinyinInfo.pinyin ?? "")}"
              ${pinyinInfo.show ? "" : "disabled"} />
            <p class="editor-field-hint">用数字标声调：<code>ma1</code>→mā、<code>ma2</code>→má、
              <code>ma3</code>→mǎ、<code>ma4</code>→mà，轻声不加数字；<code>v</code> 可当 <code>ü</code>。</p>
          </div>
        </div>
      `;
    }

    if (question.type === "spell") {
      return `
        <div class="editor-form-grid">
          <label class="editor-field">
            <span class="editor-field-label">题干 content（用 __ 表示空位）</span>
            <input class="editor-input" type="text" data-field="otherInfo.content"
              value="${escapeHtml(info.content ?? "")}" />
          </label>
          <label class="editor-field">
            <span class="editor-field-label">答案 answer</span>
            <input class="editor-input" type="text" data-field="otherInfo.answer"
              value="${escapeHtml(info.answer ?? "")}" />
          </label>
        </div>
        <div class="editor-form-grid">
          <div class="editor-field">
            <label class="editor-checkbox">
              <input type="checkbox" data-field="pinyinInfo.show"
                ${pinyinInfo.show ? "checked" : ""} />
              <span>显示拼音</span>
            </label>
          </div>
          <label class="editor-field">
            <span class="editor-field-label">拼音</span>
            <input class="editor-input" type="text" data-field="pinyinInfo.pinyin"
              data-pinyin="tone" autocomplete="off" spellcheck="false"
              placeholder="lv4 → lǜ"
              value="${escapeHtml(pinyinInfo.pinyin ?? "")}"
              ${pinyinInfo.show ? "" : "disabled"} />
            <p class="editor-field-hint">用数字标声调：<code>lv4</code>→lǜ、<code>nv3</code>→nǚ，
              <code>v</code> 等同于 <code>ü</code>。</p>
          </label>
        </div>
      `;
    }

    if (question.type === "option") {
      const options = Array.isArray(info.options) && info.options.length
        ? info.options
        : ["", ""];
      return `
        <label class="editor-field">
          <span class="editor-field-label">题干 content</span>
          <input class="editor-input" type="text" data-field="otherInfo.content"
            value="${escapeHtml(info.content ?? "")}" />
        </label>
        <div class="editor-field">
          <span class="editor-field-label">选项（第一项为正确答案）</span>
          <div class="editor-option-list" data-list="options">
            ${options.map((option, index) => `
              <div class="editor-option-row">
                <span class="editor-option-index${index === 0 ? " is-correct" : ""}">
                  ${index === 0 ? "✓" : String.fromCharCode(65 + index)}
                </span>
                <input class="editor-input" type="text" data-option="${index}"
                  value="${escapeHtml(option)}" />
                <button class="editor-icon-button editor-option-up" type="button"
                  data-option="${index}" aria-label="上移" ${index === 0 ? "disabled" : ""}>↑</button>
                <button class="editor-icon-button editor-option-remove" type="button"
                  data-option="${index}" aria-label="删除选项"
                  ${options.length <= 2 ? "disabled" : ""}>×</button>
              </div>
            `).join("")}
          </div>
          <button class="editor-add-coord" type="button" data-list="options">+ 添加选项</button>
        </div>
      `;
    }

    if (question.type === "order") {
      const lines = Array.isArray(info.lines) ? info.lines : [];
      return `
        <div class="editor-field">
          <span class="editor-field-label">待排序句子 lines（顺序即正确答案）</span>
          <div class="editor-option-list" data-list="lines">
            ${lines.map((line, index) => `
              <div class="editor-option-row">
                <span class="editor-option-index is-correct">${index + 1}</span>
                <input class="editor-input" type="text" data-line="${index}"
                  value="${escapeHtml(line)}" />
                <button class="editor-icon-button editor-line-up" type="button"
                  data-line="${index}" aria-label="上移" ${index === 0 ? "disabled" : ""}>↑</button>
                <button class="editor-icon-button editor-line-remove" type="button"
                  data-line="${index}" aria-label="删除句子"
                  ${lines.length <= 2 ? "disabled" : ""}>×</button>
              </div>
            `).join("")}
          </div>
          <button class="editor-add-coord" type="button" data-list="lines">+ 添加句子</button>
        </div>
      `;
    }

    return "";
  }

  renderCoordinateRows(listName, coordinates) {
    const options = coordinateOptions(this.draft.poem);
    if (!coordinates.length) {
      return `<p class="editor-field-hint">暂无</p>`;
    }
    return coordinates.map((coordinate, index) => `
      <div class="editor-coord-row">
        <select class="editor-input" data-coord="${listName}" data-index="${index}">
          <option value="">选择诗句…</option>
          ${options.map(option => `
            <option value="${escapeHtml(option.value)}"
              ${Array.isArray(coordinate) && option.value === `${coordinate[0]},${coordinate[1]}`
                ? "selected" : ""}>${escapeHtml(option.label)}</option>
          `).join("")}
        </select>
        <button class="editor-icon-button editor-coord-remove" type="button"
          data-coord-remove="${listName}" data-index="${index}" aria-label="删除">×</button>
      </div>
    `).join("");
  }

  /* ---------------------------------------------------------------- */
  /* 数据：加载 / 提交                                                  */
  /* ---------------------------------------------------------------- */

  async loadSelected() {
    if (!this.selected) return;
    this.loading = true;
    this.loadError = "";
    this.draft = null;
    this.selectedSectionId = null;
    this.selectedLessonIndex = 0;
    this.selectedQuestionIndex = null;
    this.paint();

    const entry = this.selected;
    try {
      const [poem, file] = await Promise.all([
        loadPoem(entry),
        loadJsonFile(this.session?.token, entry, "exercise.json")
      ]);
      // 防止用户在等待期间又点了别的诗
      if (this.selected !== entry) return;

      const sections = renumberQuestions(cloneData(file.data.sections ?? {}));
      this.draft = {
        entry,
        poem,
        sha: file.sha,
        sections,
        dirty: false,
        path: file.path
      };
      const firstSection = Object.keys(sections)[0] ?? null;
      this.selectedSectionId = firstSection;
      const firstLesson = firstSection ? sections[firstSection].lessons?.[0] : null;
      this.selectedQuestionIndex = firstLesson?.questions?.length ? 0 : null;
    } catch (error) {
      if (this.selected !== entry) return;
      if (error instanceof GitHubError && error.code === "unauthorized") {
        this.onSessionLost?.(error.message);
        return;
      }
      this.loadError = error?.message || "读取题库失败。";
    } finally {
      this.loading = false;
      this.paint();
    }
  }

  markDirty() {
    if (this.draft) this.draft.dirty = true;
    this.paint();
  }

  async save() {
    if (!this.draft || this.saving) return;
    const { entry, sections } = this.draft;

    // 提交前全量校验，避免把会崩掉页面的题目推上线
    const problems = [];
    renumberQuestions(sections);
    Object.entries(sections).forEach(([sectionId, section]) => {
      (section.lessons ?? []).forEach((lesson, lessonIndex) => {
        (lesson.questions ?? []).forEach((question, questionIndex) => {
          const errors = validateQuestion(this.normalizeForValidation(question), this.draft.poem);
          if (errors.length) {
            problems.push(
              `${section.name || sectionId} · ${lesson.name || lesson.id} · 第 ${questionIndex + 1} 题：` +
              errors.join("；")
            );
          }
        });
      });
    });
    if (problems.length) {
      this.toast = {
        tone: "error",
        text: `有 ${problems.length} 处需要修正，未提交：${problems.slice(0, 3).join(" ／ ")}` +
          (problems.length > 3 ? " …" : "")
      };
      this.paint();
      this.renderToast();
      return;
    }

    this.saving = true;
    this.paint();
    try {
      const result = await saveJsonFile(
        this.session?.token,
        entry,
        "exercise.json",
        { sections },
        this.draft.sha,
        `chore(题库): 手动编辑《${entry.name}》题目`
      );
      this.draft.sha = result.sha ?? this.draft.sha;
      this.draft.dirty = false;
      this.toast = {
        tone: "success",
        text: result.mode === "local"
          ? `已写入本地 ${result.path}${result.staged ? "，并已 git add（可在 Git 面板检查后提交）" : ""}。`
          : `已提交到 ${REPO.branch}，GitHub Pages 约 1 分钟后生效。`
      };
    } catch (error) {
      if (error instanceof GitHubError && error.code === "unauthorized") {
        this.saving = false;
        this.onSessionLost?.(error.message);
        return;
      }
      this.toast = { tone: "error", text: error?.message || "提交失败，请重试。" };
    } finally {
      this.saving = false;
      this.paint();
      if (this.toast) this.renderToast();
    }
  }

  /* ---------------------------------------------------------------- */
  /* 交互：事件委托                                                    */
  /* ---------------------------------------------------------------- */

  paint() {
    // 视图已被卸载（登出 / 返回首页）时，晚到的异步回调不要再往别处写字
    if (this.destroyed) return;
    const main = this.root.querySelector(".editor-main");
    if (!main) return this.render();

    // innerHTML 重建会销毁滚动容器，滚动位置随之归零 —— 接回去
    const scroll = this.captureScroll();
    main.innerHTML = this.renderMain();
    this.restoreScroll(scroll);
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.toastTimer);
    this.unbindKeyboard?.();
    this.unbindKeyboard = null;
  }

  renderToast() {
    const toast = this.root.querySelector(".editor-toast");
    if (!toast) return;
    clearTimeout(this.toastTimer);
    if (!this.toast) {
      toast.hidden = true;
      toast.textContent = "";
      return;
    }
    toast.hidden = false;
    toast.className = `editor-toast is-${this.toast.tone}`;
    toast.textContent = this.toast.text;
    this.toastTimer = window.setTimeout(() => {
      this.toast = null;
      this.renderToast();
    }, 6000);
  }

  bindShellEvents() {
    this.root.querySelector(".editor-back")?.addEventListener("click", () => this.exit());
    // 快捷键说明面板
    this.root.querySelector(".editor-shortcuts-toggle")
      ?.addEventListener("click", () => this.toggleShortcutPanel());
    this.root.querySelector(".editor-shortcuts-close")
      ?.addEventListener("click", () => this.toggleShortcutPanel(false));
    this.root.querySelector(".editor-shortcuts")
      ?.addEventListener("click", event => {
        // 点遮罩空白处关闭
        if (event.target.classList.contains("editor-shortcuts")) this.toggleShortcutPanel(false);
      });
    this.root.querySelector(".editor-logout")?.addEventListener("click", () => {
      if (this.draft?.dirty && !confirm("还有未提交的修改，确定退出登录？")) return;
      this.session = null;
      this.onSessionLost?.("已退出登录。");
    });

    this.root.querySelectorAll(".editor-poem-item").forEach(button => {
      button.addEventListener("click", () => {
        const entry = {
          level: button.dataset.level,
          name: button.dataset.poem
        };
        if (this.selected && this.selected.level === entry.level &&
            this.selected.name === entry.name) return;
        if (this.draft?.dirty && !confirm("当前诗篇还有未提交的修改，确定切换？")) return;
        this.selected = entry;
        this.root.querySelectorAll(".editor-poem-item").forEach(item => {
          const active = item.dataset.level === entry.level && item.dataset.poem === entry.name;
          item.classList.toggle("is-active", active);
          item.setAttribute("aria-current", String(active));
        });
        this.loadSelected();
      });
    });

    const main = this.root.querySelector(".editor-main");
    main.addEventListener("click", event => this.handleMainClick(event));
    main.addEventListener("change", event => this.handleMainChange(event));
    main.addEventListener("input", event => this.handleMainInput(event));
    // 粘贴整串拼音时也自动转声调（粘贴不一定先触发 input 的完整内容）
    main.addEventListener("paste", event => this.handleMainPaste(event));

    this.bindKeyboard();
  }

  /** 挂快捷键。render() 会被反复调用，所以先解绑旧的，避免叠加。 */
  bindKeyboard() {
    this.unbindKeyboard?.();
    this.unbindKeyboard = bindShortcuts({
      save: () => this.save(),
      nextQuestion: () => this.stepQuestion(1),
      prevQuestion: () => this.stepQuestion(-1),
      nextLesson: () => this.stepLesson(1),
      prevLesson: () => this.stepLesson(-1),
      duplicateQuestion: () => this.duplicateQuestion(),
      addQuestion: () => this.addQuestion(),
      deleteQuestion: () => this.deleteQuestion(),
      moveOptionUp: () => this.nudgeSelectedOption(-1),
      moveOptionDown: () => this.nudgeSelectedOption(1),
      exitQuestion: () => this.exitQuestion()
    });
  }

  /* ---------------------------------------------------------------- */
  /* 快捷键动作                                                        */
  /* ---------------------------------------------------------------- */

  /** 在题目列表里前后移动一题，跨小节时自动跳转 */
  stepQuestion(delta) {
    const lesson = this.currentLesson();
    if (!lesson?.questions?.length) return;
    const next = (this.selectedQuestionIndex ?? 0) + delta;
    if (next >= 0 && next < lesson.questions.length) {
      this.selectedQuestionIndex = next;
      this.render();
      this.focusQuestionItem();
      return;
    }
    // 越界了就去相邻小节
    this.stepLesson(delta, delta > 0 ? 0 : -1);
  }

  /** 切换小节；atEnd 指定落到第几题 */
  stepLesson(delta, atEnd) {
    if (!this.draft) return;
    const ids = Object.keys(this.draft.sections ?? {});
    const index = ids.indexOf(this.selectedSectionId);
    const target = ids[index + delta];
    if (!target) return;
    this.selectedSectionId = target;
    const lessons = this.draft.sections[target]?.lessons ?? [];
    this.selectedLessonIndex = 0;
    const count = lessons[0]?.questions?.length ?? 0;
    this.selectedQuestionIndex = count
      ? (atEnd === -1 ? count - 1 : 0)
      : null;
    this.render();
    this.focusQuestionItem();
  }

  /** 把键盘焦点放到当前题目上，方便连续操作 */
  focusQuestionItem() {
    const item = this.root.querySelector(".editor-question-item.is-active")
      ?? this.root.querySelector(".editor-question-item");
    item?.focus?.();
  }

  /** Delete：删除当前题目后把焦点挪到新选中的题 */
  deleteQuestion() {
    const lesson = this.currentLesson();
    const question = this.currentQuestion();
    if (!lesson || !question) return;
    if (!confirm("确定删除这道题？")) return;
    lesson.questions.splice(this.selectedQuestionIndex, 1);
    renumberQuestions(this.draft.sections);
    this.selectedQuestionIndex = lesson.questions.length
      ? Math.min(this.selectedQuestionIndex, lesson.questions.length - 1)
      : null;
    this.markDirty();
    this.focusQuestionItem();
  }

  /** Alt/Ctrl + 上下：移动当前选项 */
  nudgeSelectedOption(delta) {
    const options = this.currentQuestion()?.otherInfo?.options;
    if (!Array.isArray(options) || options.length < 2) return;
    // 用当前获得焦点的选项输入框定位；没焦点就动第一个
    const active = document.activeElement;
    const index = Number(active?.dataset?.option);
    const from = Number.isInteger(index) ? index : 0;
    const to = from + delta;
    if (to < 0 || to >= options.length) return;
    this.moveOption(from, delta);
  }

  /** Esc：先关快捷键面板；面板没开时收起到题目列表（同时把焦点从输入框里放出来） */
  exitQuestion() {
    const panel = this.root.querySelector(".editor-shortcuts");
    if (panel && !panel.hidden) {
      this.toggleShortcutPanel(false);
      return;
    }
    // 正在输入时，Esc 先只「离开输入框」——浏览器默认行为就是失焦，
    // 不拦着，用户可以接着按第二下 Esc 退回题目列表。
    if (isEditingField(document.activeElement)) return;
    if (this.selectedQuestionIndex === null) return;
    this.selectedQuestionIndex = null;
    this.render();
    this.root.querySelector(".editor-detail")?.focus?.();
  }

  handleMainPaste(event) {
    const target = event.target;
    if (target?.dataset?.pinyin !== "tone") return;
    const text = event.clipboardData?.getData("text");
    if (!text) return;
    const converted = numbersToTone(text);
    if (converted === text) return; // 没有数字声调，走浏览器默认粘贴
    event.preventDefault();
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? start;
    target.value = target.value.slice(0, start) + converted + target.value.slice(end);
    const pos = start + converted.length;
    target.setSelectionRange(pos, pos);
    // 复用 input 处理，把值同步进数据模型
    this.handleMainInput({ target });
  }

  handleMainClick(event) {
    const target = event.target;

    if (target.closest(".editor-retry")) return this.loadSelected();
    if (target.closest(".editor-save")) return this.save();
    if (target.closest(".editor-reload")) {
      if (this.draft?.dirty) return;
      return this.loadSelected();
    }

    const sectionTab = target.closest(".editor-section-tab");
    if (sectionTab) {
      this.selectedSectionId = sectionTab.dataset.section;
      this.selectedLessonIndex = 0;
      // 切阶段后直接落到第一节第一题，避免详情区只剩占位提示
      this.selectedQuestionIndex =
        this.draft?.sections[this.selectedSectionId]?.lessons?.[0]?.questions?.length ? 0 : null;
      this.render();
      return;
    }

    const lessonHead = target.closest(".editor-lesson-head");
    if (lessonHead) {
      const index = Number(lessonHead.dataset.lesson);
      if (index === this.selectedLessonIndex) {
        this.selectedLessonIndex = -1;
      } else {
        this.selectedLessonIndex = index;
        this.selectedQuestionIndex = 0;
      }
      this.render();
      return;
    }

    const questionItem = target.closest(".editor-question-item");
    if (questionItem) {
      this.selectedQuestionIndex = Number(questionItem.dataset.question);
      this.render();
      return;
    }

    if (target.closest(".editor-add-lesson")) return this.addLesson();
    if (target.closest(".editor-remove-lesson")) return this.removeLesson();
    if (target.closest(".editor-add-question")) return this.addQuestion();
    if (target.closest(".editor-duplicate")) return this.duplicateQuestion();
    if (target.closest(".editor-delete")) return this.deleteQuestion();

    const addCoord = target.closest(".editor-add-coord");
    if (addCoord) return this.addListItem(addCoord.dataset.list);

    const removeCoord = target.closest(".editor-coord-remove");
    if (removeCoord) {
      return this.removeCoordinate(removeCoord.dataset.coordRemove,
        Number(removeCoord.dataset.index));
    }

    if (target.closest(".editor-option-remove")) {
      return this.removeOption(Number(target.closest(".editor-option-remove").dataset.option));
    }
    if (target.closest(".editor-option-up")) {
      return this.moveOption(Number(target.closest(".editor-option-up").dataset.option));
    }
    if (target.closest(".editor-line-remove")) {
      return this.removeOrderLine(Number(target.closest(".editor-line-remove").dataset.line));
    }
    if (target.closest(".editor-line-up")) {
      return this.moveOrderLine(Number(target.closest(".editor-line-up").dataset.line));
    }
  }

  handleMainInput(event) {
    const field = event.target.dataset.field;
    if (!field) return;
    const question = this.currentQuestion();
    if (!question) return;

    // 拼音框：边打边把 "chuang2" 变成 "chuáng"，省得用户自己找声调字符
    if (event.target.dataset.pinyin === "tone") {
      convertInputInPlace(event.target);
    }

    if (field === "prompt") {
      question.prompt = event.target.value;
    } else if (field === "otherInfo.line") {
      question.otherInfo.line = event.target.value;
    } else if (field === "otherInfo.content") {
      question.otherInfo.content = event.target.value;
    } else if (field === "otherInfo.answer") {
      question.otherInfo.answer = event.target.value;
    } else if (field === "pinyinInfo.pinyin") {
      question.pinyinInfo.pinyin = event.target.value;
    } else {
      return;
    }
    // 输入过程中不整页重绘（会丢焦点），只更新校验提示
    this.draft.dirty = true;
    this.refreshValidation();
  }

  handleMainChange(event) {
    const target = event.target;
    const question = this.currentQuestion();
    if (!question) return;

    // 拼音框兜底：粘贴、输入法提交等路径不一定触发 input，
    // 失焦时再转一次，同时把结果写回数据模型。
    if (target.dataset.pinyin === "tone") {
      const converted = numbersToTone(target.value);
      if (converted !== target.value) target.value = converted;
      question.pinyinInfo.pinyin = converted;
      this.draft.dirty = true;
      this.refreshValidation();
    }

    if (target.dataset.field === "type") {
      const next = createQuestion(target.value, this.draft.poem);
      Object.assign(question, {
        type: next.type,
        prompt: next.prompt,
        otherInfo: next.otherInfo,
        pinyinInfo: next.pinyinInfo,
        highlighted: next.highlighted,
        covered: next.covered
      });
      return this.markDirty();
    }

    if (target.dataset.field === "pinyinInfo.show") {
      question.pinyinInfo.show = target.checked;
      question.pinyinInfo.pinyin ||= "";
      return this.markDirty();
    }

    if (target.dataset.coord) {
      const listName = target.dataset.coord;
      const index = Number(target.dataset.index);
      const parsed = parseCoordinate(target.value);
      question[listName][index] = parsed ?? [1, 1];
      return this.markDirty();
    }

    if (target.dataset.option !== undefined) {
      const index = Number(target.dataset.option);
      question.otherInfo.options[index] = target.value;
      return this.markDirty();
    }

    if (target.dataset.line !== undefined) {
      const index = Number(target.dataset.line);
      question.otherInfo.lines[index] = target.value;
      // 排序题的 covered 与 lines 一一对应，句子变了同步覆盖坐标
      return this.markDirty();
    }
  }

  /** 只重绘校验区，保持输入焦点 */
  refreshValidation() {
    const form = this.root.querySelector("[data-question-form]");
    const question = this.currentQuestion();
    if (!form || !question || !this.draft) return;
    const errors = validateQuestion(this.normalizeForValidation(question), this.draft.poem);
    const existing = form.querySelector(".editor-errors, .editor-ok");
    const markup = errors.length
      ? `<ul class="editor-errors" role="alert">
          ${errors.map(error => `<li>${escapeHtml(error)}</li>`).join("")}
        </ul>`
      : `<p class="editor-ok">✓ 这道题通过校验</p>`;
    if (existing) {
      existing.outerHTML = markup;
    } else {
      form.insertAdjacentHTML("beforeend", markup);
    }
    // 左侧列表的摘要同步更新
    const item = this.root.querySelector(
      `.editor-question-item[data-question="${this.selectedQuestionIndex}"] .editor-question-text`
    );
    if (item) item.textContent = this.questionSummary(question);
    const dirtyFlag = this.root.querySelector(".editor-dirty");
    if (!dirtyFlag && this.draft.dirty) {
      this.root.querySelector(".editor-toolbar-meta")?.insertAdjacentHTML(
        "beforeend", `<span class="editor-dirty">● 未保存</span>`
      );
    }
  }

  /* ---------------------------------------------------------------- */
  /* 增删改                                                            */
  /* ---------------------------------------------------------------- */

  addLesson() {
    const section = this.draft?.sections[this.selectedSectionId];
    if (!section) return;
    section.lessons ??= [];
    section.lessons.push({
      name: `新课程 ${section.lessons.length + 1}`,
      id: `${this.selectedSectionId}l${section.lessons.length + 1}`,
      shuffle: true,
      questions: []
    });
    renumberQuestions(this.draft.sections);
    this.selectedLessonIndex = section.lessons.length - 1;
    this.selectedQuestionIndex = null;
    this.markDirty();
  }

  removeLesson() {
    const section = this.draft?.sections[this.selectedSectionId];
    const lesson = section?.lessons?.[this.selectedLessonIndex];
    if (!lesson) return;
    if (!confirm(`删除「${lesson.name || lesson.id}」及其中全部题目？`)) return;
    section.lessons.splice(this.selectedLessonIndex, 1);
    renumberQuestions(this.draft.sections);
    this.selectedLessonIndex = Math.max(0, this.selectedLessonIndex - 1);
    this.selectedQuestionIndex = null;
    this.markDirty();
  }

  addQuestion() {
    const lesson = this.currentLesson();
    if (!lesson) return;
    lesson.questions ??= [];
    const question = createQuestion("option", this.draft.poem);
    lesson.questions.push(question);
    renumberQuestions(this.draft.sections);
    this.selectedQuestionIndex = lesson.questions.length - 1;
    this.markDirty();
  }

  duplicateQuestion() {
    const lesson = this.currentLesson();
    const question = this.currentQuestion();
    if (!lesson || !question) return;
    const copy = cloneData(question);
    lesson.questions.splice(this.selectedQuestionIndex + 1, 0, copy);
    renumberQuestions(this.draft.sections);
    this.selectedQuestionIndex += 1;
    this.markDirty();
  }

  addListItem(listName) {
    const question = this.currentQuestion();
    if (!question) return;
    if (listName === "options") {
      question.otherInfo.options ??= [];
      question.otherInfo.options.push("");
    } else if (listName === "lines") {
      question.otherInfo.lines ??= [];
      question.otherInfo.lines.push("");
      // 新句子需要对应一个覆盖坐标，否则校验会报数量不一致
      question.covered ??= [];
      const options = coordinateOptions(this.draft.poem);
      const used = new Set(question.covered.map(([c, l]) => `${c},${l}`));
      const free = options.find(option => !used.has(option.value));
      question.covered.push(free ? parseCoordinate(free.value) : null);
      question.covered = question.covered.filter(Boolean);
    } else if (listName === "highlighted" || listName === "covered") {
      question[listName] ??= [];
      const parsed = parseCoordinate(coordinateOptions(this.draft.poem)[0]?.value ?? "1,1");
      question[listName].push(parsed ?? [1, 1]);
    }
    this.markDirty();
  }

  removeCoordinate(listName, index) {
    const question = this.currentQuestion();
    if (!question || !Array.isArray(question[listName])) return;
    question[listName].splice(index, 1);
    // 排序题删句子时同步删坐标，保持一一对应
    if (listName === "covered" && question.type === "order" &&
        question.otherInfo.lines?.length > index) {
      question.otherInfo.lines.splice(index, 1);
    }
    this.markDirty();
  }

  removeOption(index) {
    const question = this.currentQuestion();
    const options = question?.otherInfo?.options;
    if (!Array.isArray(options) || options.length <= 2) return;
    options.splice(index, 1);
    this.markDirty();
  }

  /** 把第 index 个选项上移或下移一位。direction < 0 上移，> 0 下移 */
  moveOption(index, direction = -1) {
    const question = this.currentQuestion();
    const options = question?.otherInfo?.options;
    if (!Array.isArray(options)) return;
    const target = index + (direction < 0 ? -1 : 1);
    if (target < 0 || target >= options.length) return;
    [options[index], options[target]] = [options[target], options[index]];
    this.markDirty();
  }

  removeOrderLine(index) {
    const question = this.currentQuestion();
    const lines = question?.otherInfo?.lines;
    if (!Array.isArray(lines) || lines.length <= 2) return;
    lines.splice(index, 1);
    question.covered.splice(index, 1);
    this.markDirty();
  }

  moveOrderLine(index) {
    const question = this.currentQuestion();
    const lines = question?.otherInfo?.lines;
    if (!Array.isArray(lines) || index <= 0) return;
    [lines[index - 1], lines[index]] = [lines[index], lines[index - 1]];
    [question.covered[index - 1], question.covered[index]] =
      [question.covered[index], question.covered[index - 1]];
    this.markDirty();
  }

  /* ---------------------------------------------------------------- */
  /* 离开                                                              */
  /* ---------------------------------------------------------------- */

  exit() {
    if (this.draft?.dirty && !confirm("还有未提交的修改，确定返回？")) return;
    this.destroy();
    this.onExit?.();
  }
}


