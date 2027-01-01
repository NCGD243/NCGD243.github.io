/**
 * 兼容层：XP 与等级统一由站点根 shared/core.js 提供。
 * 与 textbookreader 共用同一份 XP（poem_app_state_xp_v1）与等级规则。
 */
export {
  getXP, getLevel, awardXP, resetXP, xpFromSnapshot,
  XP_REWARDS, SENTENCE_XP, WORD_XP, ARTICLE_XP, XP_LEVELS, XP_STORAGE_KEY
} from "../../../shared/core.js";
