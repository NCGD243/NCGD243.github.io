/**
 * 应用入口：按视口自动切换移动端 / 桌面端。
 * ≤600px 时加载独立移动版系统（js/mobile/），桌面端仍加载原 main.js，互不干扰。
 */
const MOBILE_QUERY = "(max-width: 600px)";

function isMobile() {
  return window.matchMedia(MOBILE_QUERY).matches;
}

async function start() {
  if (isMobile()) {
    const { startMobileApp } = await import("./mobile/MobileApp.js");
    startMobileApp();
  } else {
    await import("./main.js");
  }
}

const media = window.matchMedia(MOBILE_QUERY);
media.addEventListener?.("change", () => window.location.reload());

start().catch(error => {
  console.error("应用启动失败。", error);
  const root = document.getElementById("app");
  if (root) {
    root.innerHTML = `<p style="padding:24px;text-align:center;color:#8A93A6">加载失败，请刷新页面重试。</p>`;
  }
});
