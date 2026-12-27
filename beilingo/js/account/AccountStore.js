/**
 * 账号系统数据层（纯浏览器本地，无后端）。
 *
 * 设计约束：不改动任何原有模块（Storage.js / main.js / 各 View）。
 * 学习进度仍然由原 Storage 用固定键名 poem_app_state_* 读写；本模块在切换账号时
 * 把这些键整组换出/换入，从而实现「一个账号一套进度」。
 *
 * 注意：这是设备本地账号，不是服务器账号。密码做了加盐摘要，但数据都在浏览器里，
 * 不能用于真正需要保密的场景。
 */

const ACCOUNTS_KEY = "beilingo_accounts_v1";
const SESSION_KEY = "beilingo_account_session_v1";
const GUEST_SNAPSHOT_KEY = "beilingo_guest_snapshot_v1";
// 与 config.js 的 STORAGE_KEY 保持一致；前缀同时覆盖 poem_app_state_complete_* 完成标记。
const PROGRESS_PREFIX = "poem_app_state";

/* ------------------------------------------------------------------ */
/* localStorage 安全包装（隐私模式下不抛错）                          */
/* ------------------------------------------------------------------ */

function safeGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function safeSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* 存储不可用时退化为本会话有效 */ }
}

function safeRemove(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

function readJSON(key, fallback) {
  try {
    const parsed = JSON.parse(safeGet(key) ?? "");
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  safeSet(key, JSON.stringify(value));
}

/* ------------------------------------------------------------------ */
/* 密码摘要：优先 Web Crypto SHA-256，非安全上下文退回 FNV-1a          */
/* ------------------------------------------------------------------ */

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

async function hashPassword(password, salt) {
  const input = `${salt}::${password}`;
  if (globalThis.crypto?.subtle) {
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
      const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
      return `sha256:${hex}`;
    } catch { /* 某些环境 subtle 存在但不可用，走下面的兜底 */ }
  }
  return `fnv1a:${fnv1a(input)}`;
}

function makeSalt() {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function makeId() {
  return `u_${Date.now().toString(36)}_${makeSalt().slice(0, 8)}`;
}

/* ------------------------------------------------------------------ */
/* 账号表与会话                                                        */
/* ------------------------------------------------------------------ */

function readAccounts() {
  const accounts = readJSON(ACCOUNTS_KEY, []);
  return Array.isArray(accounts) ? accounts : [];
}

function writeAccounts(accounts) {
  writeJSON(ACCOUNTS_KEY, accounts);
}

/** 返回 null（游客）或 { type: 'user', id, username, displayName, loginAt }。 */
export function getSession() {
  const session = readJSON(SESSION_KEY, null);
  if (!session || typeof session !== "object") return null;
  if (session.type === "guest") return { type: "guest", loginAt: session.loginAt };
  if (session.type === "user" && session.id) {
    const exists = readAccounts().some(account => account.id === session.id);
    if (exists) return { ...session, type: "user" };
  }
  safeRemove(SESSION_KEY);
  return null;
}

function setSession(session) {
  writeJSON(SESSION_KEY, session);
}

export function listAccounts() {
  return readAccounts().map(({ id, username, displayName, createdAt }) => ({
    id, username, displayName, createdAt
  }));
}

/* ------------------------------------------------------------------ */
/* 进度快照：只搬运 poem_app_state*，不触碰编辑器 token 等其它键       */
/* ------------------------------------------------------------------ */

function progressKeys() {
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(PROGRESS_PREFIX)) keys.push(key);
    }
  } catch { /* ignore */ }
  return keys;
}

function captureProgress() {
  // 排序保证键顺序稳定，比较快照时不会因枚举顺序不同误判为「有变化」。
  return Object.fromEntries(progressKeys().sort().map(key => [key, safeGet(key)]));
}

function restoreProgress(snapshot) {
  progressKeys().forEach(safeRemove);
  if (!snapshot || typeof snapshot !== "object") return;
  for (const [key, value] of Object.entries(snapshot)) {
    if (key.startsWith(PROGRESS_PREFIX) && value != null) safeSet(key, value);
  }
}

/** 把当前浏览器里正在使用的进度存回「当前身份」的名下。 */
function stashCurrent(accounts) {
  const session = getSession() ?? { type: "guest" };
  const snapshot = captureProgress();
  if (session.type === "user") {
    const current = accounts.find(account => account.id === session.id);
    if (current) current.snapshot = snapshot;
  } else {
    writeJSON(GUEST_SNAPSHOT_KEY, snapshot);
  }
  writeAccounts(accounts);
}

/* ------------------------------------------------------------------ */
/* 对外操作                                                            */
/* ------------------------------------------------------------------ */

export async function register({ username, password, displayName } = {}) {
  const name = String(username ?? "").trim();
  const pass = String(password ?? "");
  if (name.length < 2) throw new Error("用户名至少 2 个字符。");
  if (name.length > 24) throw new Error("用户名最多 24 个字符。");
  if (!/^[\w\u4e00-\u9fa5.·-]+$/.test(name)) {
    throw new Error("用户名只能包含中英文、数字、下划线、点、短横线或「·」。");
  }
  if (pass.length < 6) throw new Error("密码至少 6 位。");

  const accounts = readAccounts();
  if (accounts.some(account => account.username.toLowerCase() === name.toLowerCase())) {
    throw new Error("这个用户名已经注册过了。");
  }

  const salt = makeSalt();
  const account = {
    id: makeId(),
    username: name,
    displayName: String(displayName ?? "").trim() || name,
    salt,
    hash: await hashPassword(pass, salt),
    createdAt: Date.now(),
    snapshot: {}
  };
  accounts.push(account);
  writeAccounts(accounts);
  return account;
}

export async function login({ username, password } = {}) {
  const name = String(username ?? "").trim();
  const accounts = readAccounts();
  const account = accounts.find(item => item.username.toLowerCase() === name.toLowerCase());
  // 按需求把「用户不存在」与「密码错误」分开提示（注意：这会泄露用户名是否已注册）。
  if (!account) throw new Error("用户错误：不存在此用户");
  const hash = await hashPassword(String(password ?? ""), account.salt);
  if (hash !== account.hash) throw new Error("密码错误：密码不正确");
  return account;
}

/** 切换到指定账号：先保存当前身份进度，再载入目标账号进度。 */
export function switchToAccount(account) {
  const accounts = readAccounts();
  if (!accounts.some(item => item.id === account.id)) throw new Error("账号不存在，可能已在别处删除。");
  stashCurrent(accounts);
  const target = accounts.find(item => item.id === account.id);
  restoreProgress(target.snapshot);
  setSession({
    type: "user",
    id: target.id,
    username: target.username,
    displayName: target.displayName,
    loginAt: Date.now()
  });
}

/** 退出到游客：保存当前账号进度，恢复游客进度。 */
export function switchToGuest() {
  const accounts = readAccounts();
  stashCurrent(accounts);
  const snapshot = readJSON(GUEST_SNAPSHOT_KEY, {});
  restoreProgress(snapshot);
  setSession({ type: "guest", loginAt: Date.now() });
}

/** 首次进入时判断要不要弹账号引导层。 */
export function needsGate() {
  return getSession() === null;
}

/* ------------------------------------------------------------------ */
/* 实时进度记录                                                        */
/* ------------------------------------------------------------------ */

function sameSnapshot(a, b) {
  const normalize = value => (value && typeof value === "object" ? value : {});
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

/**
 * 把当前 poem_app_state* 立即写入当前身份的进度记录。
 * 答题过程中由 ProgressSync 调用；也可在页面卸载时兜底调用。
 * 返回是否真的写入了（内容没变则不写，避免无谓的 localStorage 抖动）。
 */
export function syncProgressNow() {
  const session = getSession() ?? { type: "guest" };
  const snapshot = captureProgress();
  const accounts = readAccounts();

  if (session.type === "user") {
    const current = accounts.find(account => account.id === session.id);
    if (!current || sameSnapshot(current.snapshot, snapshot)) return false;
    current.snapshot = snapshot;
    current.progressSavedAt = Date.now();
    writeAccounts(accounts);
    return true;
  }

  if (sameSnapshot(readJSON(GUEST_SNAPSHOT_KEY, {}), snapshot)) return false;
  writeJSON(GUEST_SNAPSHOT_KEY, snapshot);
  return true;
}

/** 当前身份的进度概览，供账号菜单显示。 */
export function getProgressSummary() {
  let completedPoems = 0;
  let progressKeysCount = 0;
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PROGRESS_PREFIX)) continue;
      progressKeysCount += 1;
      if (key.startsWith(`${PROGRESS_PREFIX}_complete_`) && safeGet(key) === "true") {
        completedPoems += 1;
      }
    }
  } catch { /* ignore */ }

  let savedAt = null;
  const session = getSession();
  if (session?.type === "user") {
    savedAt = readAccounts().find(account => account.id === session.id)?.progressSavedAt ?? null;
  }
  return { completedPoems, progressKeysCount, savedAt };
}
