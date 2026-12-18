/**
 * 账号进度实时同步器。
 *
 * 原 Storage 每次答题都会写 localStorage 的 poem_app_state* 键，但账号系统原先只在
 * 切换账号时才把这些键收进账号进度记录。本模块在进度键发生变化后立刻同步到当前
 * 身份名下，避免「答题完直接关页面 / 切换账号」导致进度记录落后。
 *
 * 不改动 Storage.js 或任何 View，靠观察 localStorage 的变化工作。
 */

import { syncProgressNow } from "./AccountStore.js";

const PROGRESS_PREFIX = "poem_app_state";
const POLL_INTERVAL_MS = 400;

let lastSignature = "";
let timer = null;
let syncing = false;

/** 当前进度键的指纹；同标签页的写入不会触发 storage 事件，所以要主动轮询。 */
function progressSignature() {
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(PROGRESS_PREFIX)) keys.push(key);
    }
  } catch {
    return "";
  }
  keys.sort();
  return keys.map(key => `${key}\u0000${localStorage.getItem(key) ?? ""}`).join("\u0001");
}

function tick() {
  if (syncing) return;
  const signature = progressSignature();
  if (signature === lastSignature) return;
  lastSignature = signature;

  syncing = true;
  try {
    syncProgressNow();
  } catch (error) {
    console.warn("同步账号进度失败。", error);
  } finally {
    syncing = false;
  }
}

function flush() {
  try {
    syncProgressNow();
  } catch (error) {
    console.warn("页面离开时同步账号进度失败。", error);
  }
}

/** 启动同步：首次立即对齐一次，之后轮询 + 跨标签页 storage 事件。 */
export function startProgressSync() {
  if (timer !== null) return;

  lastSignature = "";
  tick(); // 首次必定执行一次，把已有进度记到当前身份名下
  timer = window.setInterval(tick, POLL_INTERVAL_MS);

  window.addEventListener("storage", event => {
    if (event.key === null || event.key?.startsWith(PROGRESS_PREFIX)) tick();
  });

  // 页面被切到后台或关闭时补一次，覆盖轮询间隔内来不及同步的情况。
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}
