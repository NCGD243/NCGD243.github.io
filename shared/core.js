/**
 * beilingo 背邻国 · 统一账号 / XP / 等级 / 个人资料 / 排行榜核心（服务端版）
 *
 * 数据源是服务端 PostgreSQL（通过 @tencent-ai/workbuddy-cloud-sdk 的 RPC 访问）：
 *   beilingo_accounts  账号、9 位注册编号、资料、XP、幂等奖励记录、学习进度快照
 *   beilingo_sessions  服务端会话令牌（仅令牌缓存在浏览器，不存账号/进度数据）
 *   beilingo_xp_events 结构化 XP 明细
 *
 * beilingo 原有 Storage.js 和 textbookreader 仍以 localStorage 键名读写，
 * 因此登录后把云端进度水合到这些键作为「本地缓存镜像」，并把变更实时回写云端；
 * 切换账号或换设备登录时，以云端数据为准重新水合，实现真正跨设备同步。
 */

import { rpc } from "./cloud.js";

const TOKEN_KEY = "beilingo_cloud_token_v1";
const GUEST_PROFILE_KEY = "beilingo_guest_profile_v1";
const GUEST_SNAPSHOT_KEY = "beilingo_guest_snapshot_v1";
const LEGACY_ACCOUNTS_KEY = "beilingo_accounts_v1";
export const XP_STORAGE_KEY = "poem_app_state_xp_v1";
const PROGRESS_PREFIXES = ["poem_app_state", "dictation."];

const ROOT_URL = new URL("../", import.meta.url);

export const XP_REWARDS = {
  lesson: 10,   // 古诗：每课首次背完
  section: 20,  // 古诗：每个阶段全部完成
  poem: 100,    // 古诗：整首全部阶段完成
  sentence: 1,  // 课文听写：每字 1 XP（按句结算，见 WORD_XP）
  article: 50,  // 课文听写：整篇完成
};
export const SENTENCE_XP = 1;
export const WORD_XP = 1;
export const ARTICLE_XP = 50;
export const XP_LEVELS = [
  { level: 1, min: 0, name: "启蒙" },
  { level: 2, min: 60, name: "入门" },
  { level: 3, min: 180, name: "熟读" },
  { level: 4, min: 400, name: "成诵" },
  { level: 5, min: 800, name: "精通" },
];
export const CODE_DIGITS = 9;
export const CODE_START = 0;

/* ------------------------------------------------------------------ */
/* localStorage：仅用于会话令牌与子模块进度缓存镜像                     */
/* ------------------------------------------------------------------ */

function safeGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* 隐私模式退化为会话内有效 */ }
}
function safeRemove(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}
function readJSON(key, fallback) {
  try {
    const parsed = JSON.parse(safeGet(key) ?? "");
    return parsed ?? fallback;
  } catch { return fallback; }
}
function writeJSON(key, value) {
  safeSet(key, JSON.stringify(value));
}

export function rootUrl() { return ROOT_URL.href; }
export function appUrl(path = "") { return new URL(path, ROOT_URL).href; }
export function formatCode(num) {
  return String(Math.max(0, Math.floor(Number(num) || 0))).padStart(CODE_DIGITS, "0");
}

function isProgressKey(key) {
  return PROGRESS_PREFIXES.some(prefix => key?.startsWith(prefix));
}
function progressKeys() {
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (isProgressKey(key)) keys.push(key);
    }
  } catch { /* ignore */ }
  return keys;
}
function captureProgress() {
  return Object.fromEntries(progressKeys().sort().map(key => [key, safeGet(key)]));
}
function hydrateLocalMirror(progress) {
  progressKeys().forEach(safeRemove);
  if (!progress || typeof progress !== "object") return;
  for (const [key, value] of Object.entries(progress)) {
    if (isProgressKey(key) && value != null) safeSet(key, String(value));
  }
}
function progressSignature() {
  return JSON.stringify(captureProgress());
}

/* ------------------------------------------------------------------ */
/* 服务端状态缓存                                                      */
/* ------------------------------------------------------------------ */

let sessionToken = safeGet(TOKEN_KEY) || "";
let currentAccount = null;
let accountsCache = [];
let importEnabled = false;
let initialized = false;
let lastPushedSignature = "";
let syncInFlight = null;
let localEditAt = 0;

function normalizeAccount(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    code: row.code !== undefined && row.code !== null ? formatCode(row.code) : "",
    username: row.username || "",
    displayName: row.display_name || row.displayName || row.username || "",
    avatar: row.avatar || "学",
    bio: row.bio || "",
    xpTotal: Number(row.xp_total) || 0,
    isAdmin: Boolean(row.is_admin ?? row.isAdmin),
    awarded: Array.isArray(row.awarded) ? row.awarded.filter(k => typeof k === "string") : [],
    progress: row.progress && typeof row.progress === "object" ? row.progress : {},
    createdAt: Date.parse(row.created_at) || Number(row.createdAt) || 0,
    updatedAt: Date.parse(row.updated_at) || Number(row.updatedAt) || 0,
    xpUpdatedAt: Date.parse(row.xp_updated_at) || Number(row.xpUpdatedAt) || 0,
  };
}

function setToken(token) {
  sessionToken = token || "";
  if (sessionToken) safeSet(TOKEN_KEY, sessionToken);
  else safeRemove(TOKEN_KEY);
}

const CHANGE_EVENT = "nc-data-change";
function emitChange() {
  try { window.dispatchEvent(new CustomEvent(CHANGE_EVENT)); } catch { /* ignore */ }
}
export function onDataChange(fn) {
  window.addEventListener(CHANGE_EVENT, fn);
  return () => window.removeEventListener(CHANGE_EVENT, fn);
}

/* ------------------------------------------------------------------ */
/* 云端读写                                                            */
/* ------------------------------------------------------------------ */

async function pushProgress(force = false) {
  if (!sessionToken || !currentAccount) return false;
  if (syncInFlight) {
    await syncInFlight.catch(() => {});
    return pushProgress(force);
  }
  const signature = progressSignature();
  if (!force && signature === lastPushedSignature) return false;
  const task = rpc("beilingo_sync_progress", {
    p_token: sessionToken,
    p_progress: captureProgress(),
  }).then(() => {
    lastPushedSignature = signature;
    return true;
  }).catch(error => {
    console.warn("同步进度到云端失败。", error);
    return false;
  });
  syncInFlight = task;
  let ok;
  try { ok = await task; } finally { syncInFlight = null; }
  if (ok && progressSignature() !== lastPushedSignature) return pushProgress();
  return ok;
}

/** 立即把当前本地缓存镜像中的进度写回云端账号。 */
export function syncProgressNow() {
  localEditAt = Date.now();
  return pushProgress();
}

/**
 * 公开榜单：游客与登录用户都能读取服务端全部账号的非敏感信息。
 * 账号表 RLS 只允许读非敏感列，密码摘要与会话表始终不可通过此接口获取。
 */
export async function loadPublicLeaderboard() {
  try {
    const rows = await rpc("beilingo_public_leaderboard");
    if (Array.isArray(rows)) {
      accountsCache = rows.map(normalizeAccount);
      emitChange();
    }
  } catch (error) {
    console.warn("读取云端排行榜失败。", error);
  }
  return accountsCache;
}

export async function loadCloudState({ hydrate = false } = {}) {
  if (!sessionToken) {
    currentAccount = null;
    await loadPublicLeaderboard();
    return;
  }
  if (!hydrate && !syncInFlight && Date.now() - localEditAt <= 2500 &&
      progressSignature() !== lastPushedSignature) {
    await pushProgress();
  }
  const state = await rpc("beilingo_get_state", { p_token: sessionToken });
  currentAccount = normalizeAccount(state.account);
  accountsCache = (Array.isArray(state.leaderboard) ? state.leaderboard : []).map(normalizeAccount);
  importEnabled = Boolean(state.importEnabled);
  const remoteSignature = JSON.stringify(currentAccount.progress || {});
  const localSignature = progressSignature();
  if (hydrate) {
    hydrateLocalMirror(currentAccount.progress);
    lastPushedSignature = remoteSignature;
  } else if (remoteSignature !== localSignature && !syncInFlight && Date.now() - localEditAt > 2500) {
    // 其它设备更新了进度，且本机近期没有编辑：以云端为准刷新镜像
    hydrateLocalMirror(currentAccount.progress);
    lastPushedSignature = remoteSignature;
  }
  emitChange();
}

async function activateSession(token, account) {
  await pushProgress(); // 切换前先把当前身份（或游客）的进度保存
  setToken(token);
  currentAccount = normalizeAccount(account);
  hydrateLocalMirror(currentAccount?.progress || {});
  lastPushedSignature = JSON.stringify(currentAccount?.progress || {});
  await loadCloudState({ hydrate: true });
  initialized = true;
}

/* ------------------------------------------------------------------ */
/* 账号、会话与注册编号                                                */
/* ------------------------------------------------------------------ */

export function getSession() {
  if (!currentAccount) return null;
  return {
    type: "user",
    id: currentAccount.id,
    username: currentAccount.username,
    displayName: currentAccount.displayName,
    code: currentAccount.code,
    isAdmin: Boolean(currentAccount.isAdmin),
    loginAt: Date.now(),
  };
}

export function needsGate() { return getSession() === null; }
export function getImportEnabled() { return importEnabled; }
export function isAdmin() { return Boolean(currentAccount?.isAdmin); }

export function listAccounts() {
  return accountsCache.map(({ id, code, username, displayName, createdAt }) => ({
    id, code, username, displayName, createdAt,
  }));
}

export async function register({ username, password, displayName, avatar, bio } = {}) {
  const res = await rpc("beilingo_register", {
    p_username: String(username ?? "").trim(),
    p_password: String(password ?? ""),
    p_display_name: String(displayName ?? "").trim(),
    p_avatar: String(avatar ?? "").trim(),
    p_bio: String(bio ?? "").trim(),
  });
  await activateSession(res.token, res.account);
  return currentAccount;
}

export async function login({ username, password } = {}) {
  const res = await rpc("beilingo_login", {
    p_username: String(username ?? "").trim(),
    p_password: String(password ?? ""),
  });
  await activateSession(res.token, res.account);
  return currentAccount;
}

/** 兼容旧调用：已登录时切换到同一账号；切换其它账号需要用户名与密码。 */
export async function switchToAccount(account) {
  if (currentAccount && (account?.code === currentAccount.code || account?.id === currentAccount.id)) {
    return currentAccount;
  }
  throw new Error("请使用用户名和密码登录以切换账号。");
}

/** 退出到游客：保存进度、注销服务端会话，仅保留本机游客缓存。 */
export async function switchToGuest() {
  await pushProgress();
  if (sessionToken) {
    try { await rpc("beilingo_logout", { p_token: sessionToken }); } catch { /* ignore */ }
  }
  setToken("");
  currentAccount = null;
  hydrateLocalMirror(readJSON(GUEST_SNAPSHOT_KEY, {}));
  lastPushedSignature = "";
  emitChange();
}

/** 把旧版 localStorage 账号批量导入云数据库，保留原编号、密码摘要与进度。 */
export async function importLocalAccounts() {
  const legacy = readJSON(LEGACY_ACCOUNTS_KEY, []);
  if (!Array.isArray(legacy)) return { imported: 0, skipped: 0, total: 0 };
  let imported = 0;
  let skipped = 0;
  for (const account of legacy) {
    if (!account?.username || !account?.hash || !account?.salt) continue;
    const snapshot = account.snapshot && typeof account.snapshot === "object" ? account.snapshot : {};
    let xpData = {};
    try { xpData = JSON.parse(snapshot[XP_STORAGE_KEY] ?? "{}") || {}; } catch { /* ignore */ }
    const res = await rpc("beilingo_import_local", {
      p_code: account.code ? String(Number(account.code)) : "",
      p_username: account.username,
      p_display_name: account.displayName || account.profile?.displayName || account.username,
      p_salt: account.salt,
      p_hash: account.hash,
      p_avatar: account.profile?.avatar || [...String(account.displayName || account.username)][0] || "学",
      p_bio: account.profile?.bio || "",
      p_xp_total: Number(xpData.total) || 0,
      p_awarded: Array.isArray(xpData.awarded) ? xpData.awarded : [],
      p_progress: snapshot,
      p_created_at: account.createdAt ? new Date(account.createdAt).toISOString() : null,
    });
    if (res.imported) {
      imported += 1;
      setToken(res.token);
      currentAccount = normalizeAccount(res.account);
    } else skipped += 1;
  }
  if (currentAccount) await loadCloudState({ hydrate: true });
  await pushProgress();
  return { imported, skipped, total: legacy.length };
}

/* ------------------------------------------------------------------ */
/* 管理员：全站账号管理与删除                                          */
/* ------------------------------------------------------------------ */

/** 服务端会再次校验会话令牌与 is_admin，前端判断仅用于展示入口。 */
export async function adminListAccounts() {
  if (!sessionToken || !currentAccount?.isAdmin) throw new Error("没有管理员权限。");
  const res = await rpc("beilingo_admin_list", { p_token: sessionToken });
  return (Array.isArray(res?.accounts) ? res.accounts : []).map(normalizeAccount);
}

export async function adminUpdateAccount(targetId, patch = {}) {
  if (!sessionToken || !currentAccount?.isAdmin) throw new Error("没有管理员权限。");
  const params = { p_token: sessionToken, p_target_id: String(targetId) };
  if (patch.displayName !== undefined) params.p_display_name = String(patch.displayName);
  if (patch.avatar !== undefined) params.p_avatar = String(patch.avatar);
  if (patch.bio !== undefined) params.p_bio = String(patch.bio);
  if (patch.xpTotal !== undefined) params.p_xp_total = Math.max(0, Math.floor(Number(patch.xpTotal) || 0));
  if (patch.isAdmin !== undefined) params.p_is_admin = Boolean(patch.isAdmin);
  const res = await rpc("beilingo_admin_update", params);
  const updated = normalizeAccount(res.account);
  const idx = accountsCache.findIndex(item => item.id === updated.id);
  if (idx >= 0) accountsCache[idx] = updated;
  if (currentAccount?.id === updated.id) currentAccount = updated;
  emitChange();
  return updated;
}

export async function adminDeleteAccount(targetId) {
  if (!sessionToken || !currentAccount?.isAdmin) throw new Error("没有管理员权限。");
  const res = await rpc("beilingo_admin_delete", {
    p_token: sessionToken,
    p_target_id: String(targetId),
  });
  accountsCache = accountsCache.filter(item => item.id !== String(targetId));
  emitChange();
  return res;
}

export async function adminResetPassword(targetId, password) {
  if (!sessionToken || !currentAccount?.isAdmin) throw new Error("没有管理员权限。");
  return rpc("beilingo_admin_set_password", {
    p_token: sessionToken,
    p_target_id: String(targetId),
    p_password: String(password),
  });
}

/* ------------------------------------------------------------------ */
/* 个人资料                                                            */
/* ------------------------------------------------------------------ */

export function getProfile() {
  const xp = getXP();
  if (currentAccount) {
    return {
      isGuest: false,
      id: currentAccount.id,
      code: currentAccount.code,
      username: currentAccount.username,
      displayName: currentAccount.displayName,
      avatar: currentAccount.avatar || [...currentAccount.displayName][0] || "学",
      bio: currentAccount.bio || "",
      createdAt: currentAccount.createdAt,
      isAdmin: Boolean(currentAccount.isAdmin),
      xp,
    };
  }
  const guest = readJSON(GUEST_PROFILE_KEY, {});
  const displayName = String(guest.displayName ?? "游客").trim() || "游客";
  return {
    isGuest: true,
    id: null,
    code: "",
    username: "",
    displayName,
    avatar: guest.avatar || [...displayName][0] || "游",
    bio: guest.bio || "",
    createdAt: 0,
    isAdmin: false,
    xp,
  };
}

export async function updateProfile({ displayName, avatar, bio } = {}) {
  if (!currentAccount || !sessionToken) {
    const guest = readJSON(GUEST_PROFILE_KEY, {});
    const cleanName = displayName === undefined ? undefined : String(displayName).trim().slice(0, 24);
    if (cleanName !== undefined && !cleanName) throw new Error("昵称不能为空。");
    const cleanAvatar = avatar === undefined ? undefined : String(avatar).trim().slice(0, 2);
    if (cleanAvatar !== undefined && !cleanAvatar) throw new Error("头像字不能为空。");
    const cleanBio = bio === undefined ? undefined : String(bio).trim().slice(0, 80);
    const nextName = cleanName ?? guest.displayName ?? "游客";
    writeJSON(GUEST_PROFILE_KEY, {
      displayName: nextName,
      avatar: cleanAvatar ?? guest.avatar ?? ([...nextName][0] || "游"),
      bio: cleanBio ?? guest.bio ?? "",
      updatedAt: Date.now(),
    });
    emitChange();
    return getProfile();
  }
  const p = getProfile();
  const res = await rpc("beilingo_update_profile", {
    p_token: sessionToken,
    p_display_name: String(displayName ?? p.displayName).trim().slice(0, 24),
    p_avatar: String(avatar ?? p.avatar).trim().slice(0, 2),
    p_bio: String(bio ?? p.bio).trim().slice(0, 80),
  });
  currentAccount = normalizeAccount(res.account);
  const idx = accountsCache.findIndex(item => item.id === currentAccount.id);
  if (idx >= 0) accountsCache[idx] = currentAccount;
  emitChange();
  return getProfile();
}

/* ------------------------------------------------------------------ */
/* XP 与等级                                                           */
/* ------------------------------------------------------------------ */

function blankXP() { return { total: 0, awarded: [] }; }
function readXP() {
  try {
    const parsed = JSON.parse(safeGet(XP_STORAGE_KEY) ?? "null");
    if (!parsed || typeof parsed !== "object") return blankXP();
    return {
      total: Number.isFinite(parsed.total) && parsed.total >= 0 ? parsed.total : 0,
      awarded: Array.isArray(parsed.awarded)
        ? parsed.awarded.filter(key => typeof key === "string")
        : [],
    };
  } catch { return blankXP(); }
}
function writeXP(data) {
  safeSet(XP_STORAGE_KEY, JSON.stringify(data));
  localEditAt = Date.now();
}

export function xpFromSnapshot(snapshot) {
  try {
    const parsed = typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot;
    const data = typeof parsed?.[XP_STORAGE_KEY] === "string"
      ? JSON.parse(parsed[XP_STORAGE_KEY])
      : parsed?.[XP_STORAGE_KEY] || parsed;
    return Number.isFinite(data?.total) && data.total >= 0 ? data.total : 0;
  } catch { return 0; }
}

export function getLevel(total) {
  let current = XP_LEVELS[0];
  for (const level of XP_LEVELS) if (total >= level.min) current = level;
  return current;
}

export function getXP() {
  const { total } = readXP();
  const level = getLevel(total);
  const index = XP_LEVELS.indexOf(level);
  const next = XP_LEVELS[index + 1];
  return {
    total,
    level: level.level,
    name: level.name,
    nextMin: next?.min ?? null,
    progress: next
      ? Math.max(0, Math.min(1, (total - level.min) / (next.min - level.min)))
      : 1,
  };
}

/** 幂等发放 XP：先更新本地缓存镜像让界面即时响应，再异步写入服务端。 */
export function awardXP(kind, identity, amount) {
  const reward = amount ?? XP_REWARDS[kind];
  if (!reward || !identity) return 0;
  const key = `${kind}:${identity}`;
  const data = readXP();
  if (data.awarded.includes(key)) return 0;
  data.awarded.push(key);
  data.total += reward;
  writeXP(data);
  pushProgress();
  emitChange();
  return reward;
}

export function resetXP() {
  writeXP(blankXP());
  pushProgress();
  emitChange();
}

export function getProgressSummary() {
  let completedPoems = 0;
  let progressKeysCount = 0;
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!isProgressKey(key)) continue;
      progressKeysCount += 1;
      if (key.startsWith("poem_app_state_complete_") && safeGet(key) === "true") completedPoems += 1;
    }
  } catch { /* ignore */ }
  return { completedPoems, progressKeysCount, savedAt: currentAccount?.updatedAt || null };
}

/* ------------------------------------------------------------------ */
/* 排行榜与账号名册（服务端全量账号）                                   */
/* ------------------------------------------------------------------ */

export function getLeaderboard() {
  const rows = accountsCache.map(account => {
    const xp = account.xpTotal;
    const level = getLevel(xp);
    const stats = snapshotStats(account.progress, account.awarded);
    return {
      id: account.id,
      code: account.code,
      username: account.username,
      displayName: account.displayName,
      avatar: account.avatar || [...account.displayName][0] || "学",
      bio: account.bio || "",
      xp,
      level: level.level,
      levelName: level.name,
      isCurrent: Boolean(currentAccount && currentAccount.id === account.id),
      isAdmin: Boolean(account.isAdmin),
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
      ...stats,
    };
  });
  rows.sort((a, b) => b.xp - a.xp || a.updatedAt - b.updatedAt || a.createdAt - b.createdAt);
  rows.forEach((row, index) => { row.rank = index + 1; });

  let guest = null;
  if (!currentAccount) {
    const profile = getProfile();
    guest = {
      displayName: profile.displayName,
      avatar: profile.avatar,
      xp: profile.xp.total,
      level: profile.xp.level,
      levelName: profile.xp.name,
      isCurrent: true,
    };
  }
  return { rows, guest, totalAccounts: rows.length };
}

function snapshotStats(progress = {}, awarded = []) {
  let completedPoems = 0;
  for (const [key, value] of Object.entries(progress || {})) {
    if (key.startsWith("poem_app_state_complete_") && String(value) === "true") completedPoems += 1;
  }
  const sentenceCount = (awarded || []).filter(key => typeof key === "string" && key.startsWith("sentence:")).length;
  return { completedPoems, sentenceCount };
}

export function getAccountDirectory() {
  const { rows, totalAccounts } = getLeaderboard();
  return {
    rows: rows.slice().sort((a, b) => (a.code || "").localeCompare(b.code || "") || a.createdAt - b.createdAt),
    totalAccounts,
  };
}

export function getAccountByCode(codeOrId) {
  const key = String(codeOrId ?? "").trim();
  if (!key) return null;
  return getLeaderboard().rows.find(row => row.code === key || row.id === key) || null;
}

/* ------------------------------------------------------------------ */
/* 实时同步：本地镜像 -> 云端，云端 -> 跨设备镜像                       */
/* ------------------------------------------------------------------ */

let syncTimer = null;
let pullTimer = null;

function tick() {
  if (!sessionToken || !currentAccount || syncInFlight) return;
  if (progressSignature() !== lastPushedSignature) pushProgress();
}

export async function startProgressSync() {
  if (syncTimer !== null) return;
  syncTimer = window.setInterval(tick, 700);
  rpc("beilingo_config").then(cfg => {
    importEnabled = Boolean(cfg?.importEnabled);
    emitChange();
  }).catch(() => {});
  try {
    await loadCloudState({ hydrate: true });
  } catch (error) {
    console.warn("读取云端账号状态失败。", error);
  }
  pullTimer = window.setInterval(() => {
    if (sessionToken) loadCloudState().catch(() => {});
    else loadPublicLeaderboard();
  }, 12000);
  window.addEventListener("storage", event => {
    if (event.key === null || isProgressKey(event.key)) tick();
  });
  window.addEventListener("focus", () => {
    if (sessionToken) loadCloudState().catch(() => {});
    else loadPublicLeaderboard();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") pushProgress();
    else if (sessionToken) loadCloudState().catch(() => {});
    else loadPublicLeaderboard();
  });
  window.addEventListener("nc-auth-change", () => { loadPublicLeaderboard(); });
  window.addEventListener("pagehide", () => { pushProgress(); });
}

/* ------------------------------------------------------------------ */
/* 暴露给非模块化脚本（textbookreader 的 session.js 等）               */
/* ------------------------------------------------------------------ */

export const api = {
  ACCOUNTS_KEY: LEGACY_ACCOUNTS_KEY, SESSION_KEY: TOKEN_KEY,
  GUEST_SNAPSHOT_KEY, GUEST_PROFILE_KEY, XP_STORAGE_KEY,
  XP_REWARDS, SENTENCE_XP, WORD_XP, ARTICLE_XP, XP_LEVELS, CODE_DIGITS, CODE_START, formatCode,
  rootUrl, appUrl,
  getSession, listAccounts, register, login, switchToAccount, switchToGuest, needsGate,
  loadCloudState, loadPublicLeaderboard, importLocalAccounts, getImportEnabled, syncProgressNow, getProgressSummary,
  getProfile, updateProfile,
  isAdmin, adminListAccounts, adminUpdateAccount, adminDeleteAccount, adminResetPassword,
  getLevel, getXP, awardXP, resetXP, xpFromSnapshot,
  getLeaderboard, getAccountDirectory, getAccountByCode,
  onDataChange, startProgressSync,
};
if (typeof window !== "undefined") window.NCGD = api;
