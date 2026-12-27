/**
 * XP 数据层。
 *
 * 全部数值来自 config.js；存储键以 poem_app_state 开头，因此账号系统在
 * 切换账号时会把 XP 一起换出/换入，做到「一个账号一套 XP」。
 *
 * 发放是幂等的：同一课/阶段/诗用唯一标识记录，重复完成不会重复加 XP。
 */
import { XP_STORAGE_KEY, XP_REWARDS, XP_LEVELS } from "../config.js";

function blank() {
  return { total: 0, awarded: [] };
}

function read() {
  try {
    const parsed = JSON.parse(localStorage.getItem(XP_STORAGE_KEY) ?? "null");
    if (!parsed || typeof parsed !== "object") return blank();
    return {
      total: Number.isFinite(parsed.total) && parsed.total >= 0 ? parsed.total : 0,
      awarded: Array.isArray(parsed.awarded)
        ? parsed.awarded.filter(key => typeof key === "string")
        : []
    };
  } catch {
    return blank();
  }
}

function write(data) {
  try {
    localStorage.setItem(XP_STORAGE_KEY, JSON.stringify(data));
  } catch { /* 存储不可用时退化为本次会话有效 */ }
}

export function getLevel(total) {
  let current = XP_LEVELS[0];
  for (const level of XP_LEVELS) {
    if (total >= level.min) current = level;
  }
  return current;
}

/** 返回 { total, level, name, nextMin, progress }。 */
export function getXP() {
  const { total, awarded } = read();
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
      : 1
  };
}

/**
 * 发放一次奖励。
 * @param {"lesson"|"section"|"poem"} kind 奖励类型
 * @param {string} identity 该类型下的唯一标识（如 poemId:s1:2）
 * @returns {number} 实际发放的 XP；已领过或类型无效返回 0
 */
export function awardXP(kind, identity) {
  const amount = XP_REWARDS[kind];
  if (!amount || !identity) return 0;
  const key = `${kind}:${identity}`;
  const data = read();
  if (data.awarded.includes(key)) return 0;
  data.awarded.push(key);
  data.total += amount;
  write(data);
  return amount;
}

/** 仅供测试/调试：清空 XP 记录，不影响学习进度。 */
export function resetXP() {
  write(blank());
}
