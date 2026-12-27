/**
 * 常驻上侧状态栏：账号入口 + XP 等级/进度 + 完成诗篇数。
 * 纯增量挂在 body 上，不改动任何原有视图 DOM。
 *
 * XP 与进度由 XPStore / AccountStore 读取，同标签页写入不触发 storage 事件，
 * 因此这里用轻量轮询 + storage/visibilitychange 保持实时更新。
 */
import { getXP } from "../xp/XPStore.js";
import { getProgressSummary } from "./AccountStore.js";
import { XP_STORAGE_KEY } from "../config.js";

const BAR_ID = "status-bar";
const CHIP_ID = "account-chip";
const REFRESH_INTERVAL_MS = 500;

export class StatusBar {
  constructor({ onAccountClick } = {}) {
    this.onAccountClick = onAccountClick;
    this.bar = null;
    this.signature = "";
    this.timer = null;
  }

  mount() {
    if (document.getElementById(BAR_ID)) return;
    const bar = document.createElement("header");
    bar.id = BAR_ID;
    bar.className = "status-bar";
    bar.setAttribute("role", "banner");
    bar.innerHTML = `
      <div class="status-bar-inner">
        <div class="status-brand">
          <img src="favicon.ico" alt="">
          <div class="status-brand-text">
            <strong>背邻国</strong>
            <span>古诗背诵练习</span>
          </div>
        </div>
        <div class="status-metrics">
          <div class="status-xp" title="累计经验值；完成课程、阶段或整首诗可获得 XP">
            <span class="status-xp-level"></span>
            <span class="status-xp-numbers"><strong class="status-xp-total"></strong> XP</span>
            <span class="status-xp-bar" aria-hidden="true"><span class="status-xp-fill"></span></span>
            <span class="status-xp-next"></span>
          </div>
          <span class="status-divider" aria-hidden="true"></span>
          <div class="status-progress" title="已标记完成的诗篇数">
            <span class="status-progress-label">已完成</span>
            <strong class="status-progress-value"></strong>
          </div>
        </div>
        <div class="status-account-slot">
          <button id="${CHIP_ID}" class="account-chip" type="button">
            <span class="account-chip-avatar" aria-hidden="true">游</span>
            <span class="account-chip-name">游客</span>
            <span class="account-chip-caret" aria-hidden="true">▾</span>
          </button>
        </div>
      </div>
    `;
    document.body.classList.add("has-status-bar");
    document.body.prepend(bar);
    this.bar = bar;

    bar.querySelector(`#${CHIP_ID}`).addEventListener("click", event => {
      event.stopPropagation();
      this.onAccountClick?.();
    });

    this.refresh();
    this.timer = window.setInterval(() => this.refresh(), REFRESH_INTERVAL_MS);
    window.addEventListener("storage", event => {
      if (event.key === null || event.key === XP_STORAGE_KEY ||
          event.key?.startsWith("poem_app_state")) this.refresh();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.refresh();
    });
    window.addEventListener("focus", () => this.refresh());
  }

  refresh() {
    if (!this.bar) return;
    const xp = getXP();
    const progress = getProgressSummary();
    const signature = JSON.stringify([xp, progress.completedPoems]);
    if (signature === this.signature) return;
    this.signature = signature;

    this.bar.querySelector(".status-xp-level").textContent = `Lv.${xp.level} ${xp.name}`;
    this.bar.querySelector(".status-xp-total").textContent = String(xp.total);
    this.bar.querySelector(".status-xp-fill").style.width = `${Math.round(xp.progress * 100)}%`;
    const next = this.bar.querySelector(".status-xp-next");
    next.textContent = xp.nextMin === null
      ? "已达最高等级"
      : `距 Lv.${xp.level + 1} 还差 ${Math.max(0, xp.nextMin - xp.total)} XP`;
    this.bar.querySelector(".status-progress-value").textContent = `${progress.completedPoems} 首`;
    this.bar.querySelector(".status-xp").setAttribute(
      "aria-label",
      `Lv.${xp.level} ${xp.name}，累计 ${xp.total} XP，${next.textContent}`
    );
  }
}
