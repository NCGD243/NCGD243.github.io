// ============ 自动播放与动画时序 ============
export const AUTO_PLAY_DELAY_MS = 300;
export const POEM_BLOCK_MOVE_DURATION_MS = 700;

// ============ 答题与错题策略 ============
export const MAX_RETRY_PER_LESSON = 3;
export const WRONG_FLAG_CLEAR_CORRECT_COUNT = 3;

// ============ 间隔重复（复习间隔） ============
export const INTERVAL = [3, 6, 12, 25, 50, 100];

// ============ 持久化 ============
export const STORAGE_KEY = "poem_app_state";

// ============ 记忆衰减（背完后彩条随时间变淡） ============
// 键名以 poem_app_state 开头，会被账号系统的进度快照自动搬运（切换账号即隔离）。
export const DECAY_STORAGE_KEY = "poem_app_state_decay_v1";

// 全部可调项集中在此；也可在页面加载前用 window.BEILINGO_DECAY_CONFIG 覆盖，
// 或运行时调用 setDecayConfig({ ... }) 调整（便于测试）。
export const DECAY_CONFIG = {
  // D1：首次背完后的衰减时长，24 小时（毫秒）
  D1: 24 * 60 * 60 * 1000,
  // k：每完成一次复习，衰减时长放大 k 倍；duration = min(maxDuration, D1 * k^(reviewCount - 1))
  k: 1.5,
  // 强度降到该比例（25%）时弹出一次警告小人
  warningThreshold: 0.25,
  // 单轮衰减时长封顶，30 天（毫秒）
  maxDuration: 30 * 24 * 60 * 60 * 1000,
  // 文案
  warningMessage: "再不复习这首就要了无痕了",
  vanishedLabel: "了无痕"
};

// ============ XP 系统 ============
// 键名以 poem_app_state 开头，会被账号系统的进度快照自动搬运（切换账号即隔离）。
export const XP_STORAGE_KEY = "poem_app_state_xp_v1";

// 首次完成奖励；重复复习不再发放。
export const XP_REWARDS = {
  lesson: 10,
  section: 40,
  poem: 100
};

// 等级阈值：总 XP 达到 min 即进入该级，取满足条件的最高一级。
export const XP_LEVELS = [
  { level: 1, min: 0, name: "启蒙" },
  { level: 2, min: 60, name: "入门" },
  { level: 3, min: 180, name: "熟读" },
  { level: 4, min: 400, name: "成诵" },
  { level: 5, min: 800, name: "精通" }
];