/**
 * 移动端本地设置：主题、每日提醒、朗读自动播放、答题音效、题目诗句提示。
 * 独立存储键，不参与账号进度快照搬运（属于设备偏好而不是学习进度）。
 */
const SETTINGS_KEY = "beilingo_mobile_settings_v1";
const DEFAULTS = {
  theme: "brand",
  reminder: false,
  autoplay: true,
  sound: true,
  showVerse: true
};

const THEMES = ["brand", "orange", "green", "blue", "purple", "finance"];

export function getSettings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null");
    if (!parsed || typeof parsed !== "object") return { ...DEFAULTS };
    return {
      theme: THEMES.includes(parsed.theme) ? parsed.theme : DEFAULTS.theme,
      reminder: typeof parsed.reminder === "boolean" ? parsed.reminder : DEFAULTS.reminder,
      autoplay: typeof parsed.autoplay === "boolean" ? parsed.autoplay : DEFAULTS.autoplay,
      sound: typeof parsed.sound === "boolean" ? parsed.sound : DEFAULTS.sound,
      showVerse: typeof parsed.showVerse === "boolean" ? parsed.showVerse : DEFAULTS.showVerse
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function setSettings(patch) {
  const next = { ...getSettings(), ...patch };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch { /* 存储不可用时退化为本次会话有效 */ }
  applySettings();
  return next;
}

let audioGuardInstalled = false;
let reminderTimer = null;

/** 仅拦截题库音效（不改动 QuestionRenderer）：关闭答题音效时静音。 */
function installAudioGuard() {
  if (audioGuardInstalled) return;
  audioGuardInstalled = true;
  const originalPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function patchedPlay(...args) {
    if (!getSettings().sound && /soundeffects/i.test(this.src || "")) {
      return Promise.resolve();
    }
    return originalPlay.apply(this, args);
  };
}

function syncReminder() {
  if (reminderTimer !== null) {
    window.clearInterval(reminderTimer);
    reminderTimer = null;
  }
  if (!getSettings().reminder) return;
  let lastFiredDay = "";
  const check = () => {
    if (document.visibilityState !== "visible") return;
    const now = new Date();
    const day = now.toDateString();
    if (now.getHours() === 20 && lastFiredDay !== day) {
      lastFiredDay = day;
      if ("Notification" in window && Notification.permission === "granted") {
        try {
          new Notification("背邻国", { body: "今天的背诗时间到了，来练一课吧～" });
        } catch { /* 部分浏览器不允许后台通知 */ }
      }
    }
  };
  check();
  reminderTimer = window.setInterval(check, 60_000);
}

export function applySettings() {
  const settings = getSettings();
  document.documentElement.dataset.theme = settings.theme;
  installAudioGuard();
  syncReminder();
}

/** 开启提醒时主动申请浏览器通知权限（不支持时静默降级为页面内提醒）。 */
export function requestReminderPermission() {
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }
}
