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
  // t1（τ）：首次背完后的时间尺度，1.5 天；x 与 t1 同单位（天）
  t1: 1.5,
  // k：每复习一次，tn 放大 k 倍；tn = t1 * k^(n - 1)
  k: 1.5,
  // p：幂律指数；f(x) = 1 / (1 + x/tn)^p，即色条长度比
  p: 0.6,
  // y1：记忆强度跌破该比例（50%）时弹出一次警告小人
  warningThreshold: 0.5,
  // y2：记忆强度跌破该比例（30%）时标记为「忘了」
  vanishedThreshold: 0.3,
  // 文案
  warningMessage: "再不复习这首就要忘了",
  vanishedLabel: "忘了"
};

// ============ XP 系统 ============
// 键名以 poem_app_state 开头，会被账号系统的进度快照自动搬运（切换账号即隔离）。
export const XP_STORAGE_KEY = "poem_app_state_xp_v1";

// 首次完成奖励；重复复习不再发放。
// 古诗：每课 10、每阶段 20、整首 100；课文听写：每字 1、整篇 50（见 shared/core.js）。
export const XP_REWARDS = {
  lesson: 10,
  section: 20,
  poem: 100,
  sentence: 1,
  article: 50
};

// 等级阈值：总 XP 达到 min 即进入该级，取满足条件的最高一级。
export const XP_LEVELS = [
  { level: 1, min: 0, name: "启蒙" },
  { level: 2, min: 60, name: "入门" },
  { level: 3, min: 180, name: "熟读" },
  { level: 4, min: 400, name: "成诵" },
  { level: 5, min: 800, name: "精通" }
];