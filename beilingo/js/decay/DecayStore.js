/**
 * 记忆衰减数据层。
 *
 * 每首背完的诗按最后复习时间戳 lastReviewAt 做幂律衰减：
 *   n    = reviewCount（首次背完为 1，每复习一次 +1）
 *   tn   = t1 * k^(n - 1)                    （天，t1=1.5, k=1.5）
 *   x    = (now - lastReviewAt) / 一天        （天）
 *   f(x) = 1 / (1 + x / tn)^p                （p=0.6，即色条长度比）
 *
 * - warningThreshold（y1=0.5）：跌破时每个周期弹一次警告小人。
 * - vanishedThreshold（y2=0.3）：跌破时标记为「忘了」，不再弹警告。
 * - warnedCycle 记录已弹过警告小人的轮次，保证同一衰减周期只弹一次。
 * - 存储键 poem_app_state_decay_v1 以 poem_app_state 开头，因此账号系统会把它
 *   随进度快照一起换出/换入，无需改动 AccountStore.js。
 */
import { DECAY_CONFIG, DECAY_STORAGE_KEY } from "../config.js";
import { Storage } from "../storage/Storage.js";

export const DECAY_CHANGE_EVENT = "beilingo:decay-change";
export const DAY_MS = 24 * 60 * 60 * 1000;

let config = {
  ...DECAY_CONFIG,
  ...(globalThis.BEILINGO_DECAY_CONFIG && typeof globalThis.BEILINGO_DECAY_CONFIG === "object"
    ? globalThis.BEILINGO_DECAY_CONFIG
    : {})
};

/** 运行时覆盖配置项（t1 / k / p / warningThreshold / vanishedThreshold / 文案）。 */
export function setDecayConfig(partial = {}) {
  if (partial && typeof partial === "object") config = { ...config, ...partial };
  emitChange();
  return getDecayConfig();
}

export function getDecayConfig() {
  return { ...config };
}

/** 稳定的诗篇标识，与 Storage 的完成标记使用同一组 level + name。 */
export function decayKey({ level, name }) {
  return `${encodeURIComponent(level ?? "")}/${encodeURIComponent(name ?? "")}`;
}

function safeGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function safeSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* 存储不可用时仅本次会话有效 */ }
}

function readMap() {
  try {
    const parsed = JSON.parse(safeGet(DECAY_STORAGE_KEY) ?? "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const clean = {};
    for (const [key, record] of Object.entries(parsed)) {
      if (!record || typeof record !== "object") continue;
      if (!Number.isFinite(record.lastReviewAt)) continue;
      const reviewCount = Number.isInteger(record.reviewCount) && record.reviewCount >= 1
        ? record.reviewCount
        : 1;
      clean[key] = {
        lastReviewAt: record.lastReviewAt,
        reviewCount,
        warnedCycle: Number.isInteger(record.warnedCycle) ? record.warnedCycle : null
      };
    }
    return clean;
  } catch {
    return {};
  }
}

function emitChange() {
  try {
    window.dispatchEvent(new CustomEvent(DECAY_CHANGE_EVENT));
  } catch { /* 非浏览器测试环境 */ }
}

function writeMap(map) {
  safeSet(DECAY_STORAGE_KEY, JSON.stringify(map));
  emitChange();
}

/** 第 n 轮的时间尺度 tn（天）：t1 * k^(n - 1)。 */
export function decayTnDays(reviewCount = 1) {
  const n = Math.max(1, Number(reviewCount) || 1);
  const t1 = Math.max(0.001, Number(config.t1) || DECAY_CONFIG.t1);
  return t1 * Math.pow(config.k, n - 1);
}

/** 第 n 轮的时间尺度 tn（毫秒），兼容旧调用名。 */
export function decayDuration(reviewCount = 1) {
  return decayTnDays(reviewCount) * DAY_MS;
}

/** 根据记录与当前时间计算记忆强度 f(x) = 1/(1+x/tn)^p（0 ~ 1）；无记录返回 null。 */
export function getStrength(record, now = Date.now()) {
  if (!record || !Number.isFinite(record.lastReviewAt)) return null;
  const x = Math.max(0, now - record.lastReviewAt) / DAY_MS;
  const tn = decayTnDays(record.reviewCount);
  const p = Math.max(0.001, Number(config.p) || DECAY_CONFIG.p);
  return Math.max(0, Math.min(1, Math.pow(1 + x / tn, -p)));
}

/** 记忆强度跌破「了无痕」线（y2）即视为彻底遗忘。 */
export function isVanished(strength) {
  if (strength === null || strength === undefined) return false;
  return strength <= config.vanishedThreshold;
}

export function getDecayRecord(poemEntry) {
  if (!poemEntry) return null;
  return readMap()[decayKey(poemEntry)] ?? null;
}

export function getPoemStrength(poemEntry, now = Date.now()) {
  return getStrength(getDecayRecord(poemEntry), now);
}

/**
 * 兼容旧存档：已完成但没有 lastReviewAt 的诗，从当前时刻开始首轮衰减，
 * 避免把以前背完的诗直接判成「了无痕」。
 */
export function ensureDecayRecord(poemEntry, now = Date.now()) {
  if (!poemEntry || !Storage.isPoemMarkedComplete(poemEntry)) return null;
  const map = readMap();
  const key = decayKey(poemEntry);
  if (map[key]) return map[key];
  map[key] = { lastReviewAt: now, reviewCount: 1, warnedCycle: null };
  writeMap(map);
  return map[key];
}

/** 批量补齐旧存档（一次读写完成全部已完成诗篇的初始化）。 */
export function ensureDecayRecords(poemEntries, now = Date.now()) {
  const map = readMap();
  let changed = false;
  const completed = [];
  for (const entry of poemEntries ?? []) {
    if (!entry || !Storage.isPoemMarkedComplete(entry)) continue;
    const key = decayKey(entry);
    if (!map[key]) {
      map[key] = { lastReviewAt: now, reviewCount: 1, warnedCycle: null };
      changed = true;
    }
    completed.push(entry);
  }
  if (changed) writeMap(map);
  return completed;
}

/**
 * 课程结束时调用：首次背完初始化第 1 轮；已完成诗篇再次完成课程则视为复习，
 * 时间重置、reviewCount + 1、清除警告标记。
 * 返回 { type: "complete" | "review" | "none", record, strength }。
 */
export function recordPoemFinish(poemEntry, poemComplete, now = Date.now()) {
  if (!poemEntry || !poemComplete) return { type: "none", record: null, strength: null };
  const map = readMap();
  const key = decayKey(poemEntry);
  const prev = map[key];
  const record = {
    lastReviewAt: now,
    reviewCount: prev ? (prev.reviewCount || 1) + 1 : 1,
    warnedCycle: null
  };
  map[key] = record;
  writeMap(map);
  return { type: prev ? "review" : "complete", record, strength: 1 };
}

/**
 * 找出本轮刚跌破警告阈值、且尚未弹过警告小人的诗，并标记本轮已弹。
 * 同一衰减周期（reviewCount 不变、lastReviewAt 不变）只会返回一次。
 */
export function consumeDueWarnings(poemEntries, now = Date.now()) {
  const map = readMap();
  const due = [];
  for (const poemEntry of poemEntries ?? []) {
    if (!poemEntry) continue;
    const record = map[decayKey(poemEntry)];
    if (!record) continue;
    const strength = getStrength(record, now);
    if (strength === null || isVanished(strength) || strength > config.warningThreshold) continue;
    if (record.warnedCycle === record.reviewCount) continue;
    record.warnedCycle = record.reviewCount;
    due.push({ poemEntry, record, strength });
  }
  if (due.length) writeMap(map);
  return due;
}

/** 当前仍处于警告区、小人应当保持显示的诗（复习完成或归零后自动消失）。 */
export function getActiveWarnings(poemEntries, now = Date.now()) {
  const map = readMap();
  const active = [];
  for (const poemEntry of poemEntries ?? []) {
    if (!poemEntry) continue;
    const record = map[decayKey(poemEntry)];
    if (!record || record.warnedCycle !== record.reviewCount) continue;
    const strength = getStrength(record, now);
    if (strength === null || isVanished(strength) || strength > config.warningThreshold) continue;
    active.push({ poemEntry, record, strength });
  }
  return active;
}

/** 仅供测试/调试：清空衰减记录，不影响学习进度。 */
export function resetDecay() {
  try { localStorage.removeItem(DECAY_STORAGE_KEY); } catch { /* ignore */ }
  emitChange();
}
