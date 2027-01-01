/** 根首页：展示当前身份、等级与 XP、个人资料入口、全站排行榜。 */
import { getProfile, getXP, getLevel, getLeaderboard, onDataChange } from "./core.js";

function esc(text) {
  return String(text ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
}

function renderIdentity() {
  const host = document.getElementById("hubIdentityBody");
  if (!host) return;
  const p = getProfile();
  const xp = getXP();
  const { nextMin, progress } = xp;
  const nextText = nextMin === null
    ? "已达最高等级"
    : `距 Lv.${xp.level + 1} 还差 ${Math.max(0, nextMin - xp.total)} XP`;
  const created = p.createdAt ? new Date(p.createdAt).toLocaleDateString("zh-CN") : "";

  host.innerHTML = `
    <div class="nc-identity">
      <div class="nc-identity-avatar">${esc(p.avatar || "游")}</div>
      <div class="nc-identity-info">
        <strong>${esc(p.displayName)}</strong>
        <span>${p.isGuest
          ? "游客模式 · 同一浏览器内共享进度"
          : `编号 ${esc(p.code)} · @${esc(p.username)} · 注册于 ${created}`}</span>
      </div>
    </div>
    <p class="nc-identity-bio">${esc(p.bio || (p.isGuest
      ? "游客模式也能浏览排行榜与账号名册；登录或注册后即可获得编号并计入排名。"
      : "还没有填写个性签名，点「编辑资料」写一句吧。"))}</p>
    <div class="nc-level-box">
      <div class="nc-level-top">
        <span class="nc-level-badge">Lv.${xp.level} ${esc(getLevel(xp.total).name)}</span>
        <span class="nc-level-xp"><b>${xp.total}</b> XP</span>
      </div>
      <span class="nc-level-bar"><i style="width:${Math.round(progress * 100)}%"></i></span>
      <span class="nc-level-next">${esc(nextText)}</span>
    </div>
    <div class="nc-identity-actions">
      <button class="nc-quiet-btn" type="button" data-hub="primary">
        ${p.isGuest ? "查看排行榜" : "编辑资料"}
      </button>
      <button class="nc-primary-btn" type="button" data-hub="auth">
        ${p.isGuest ? "登录 / 注册" : "切换账号"}
      </button>
    </div>
  `;
  const primaryBtn = host.querySelector('[data-hub="primary"]');
  primaryBtn.addEventListener("click", () => {
    if (p.isGuest) window.NCGD?.ui?.openLeaderboard("ranking");
    else window.NCGD?.ui?.openProfile();
  });
  host.querySelector('[data-hub="auth"]').addEventListener("click", () => window.NCGD?.ui?.openAuth(true));
}

function renderLeaderboard() {
  const host = document.getElementById("hubLeaderboardBody");
  if (!host) return;
  const { totalAccounts } = getLeaderboard();
  const title = document.getElementById("hubLbCount");
  if (title) title.textContent = `共 ${totalAccounts} 个账号`;
  host.innerHTML = window.NCGD?.ui?.renderLeaderboardHTML?.()
    || '<div class="nc-lb-empty">正在加载排行榜…</div>';
}

function renderAll() {
  renderIdentity();
  renderLeaderboard();
}

renderAll();
onDataChange(renderAll);
window.addEventListener("nc-auth-change", renderAll);
window.addEventListener("nc-profile-change", renderAll);
window.addEventListener("focus", renderAll);
window.addEventListener("storage", renderAll);
