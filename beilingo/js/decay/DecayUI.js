/**
 * 记忆衰减 UI：实时更新已完成诗篇的横向彩条，并在跌破阈值时弹出警告小人。
 *
 * 纯增量挂在 body 上（#decay-warning-layer），不改动原有视图的按钮层级；
 * 彩条与「了无痕」标签由 HomeView / mobile screens 输出，这里按时间戳刷新。
 */
import { POEMS } from "../data/poem.js";
import { escapeHtml } from "../utils/html.js";
import {
  DECAY_CHANGE_EVENT, decayKey, decayTnDays, ensureDecayRecords,
  getDecayRecord, getStrength, isVanished, consumeDueWarnings, getActiveWarnings, getDecayConfig
} from "./DecayStore.js";

const LAYER_ID = "decay-warning-layer";
const TICK_MS = 1000;

class DecayUIController {
  constructor() {
    this.layer = null;
    this.onReview = null;
    this.timer = null;
    this.freshWarnings = new Set();
    this.mascotSignature = "";
    this.entriesByKey = new Map(POEMS.map(entry => [decayKey(entry), entry]));
  }

  mount({ onReview } = {}) {
    this.onReview = onReview ?? this.onReview;
    if (this.layer) {
      this.refresh();
      return;
    }
    const layer = document.createElement("div");
    layer.id = LAYER_ID;
    layer.className = "decay-warning-layer";
    document.body.append(layer);
    this.layer = layer;

    this.refresh();
    this.timer = window.setInterval(() => this.refresh(), TICK_MS);

    window.addEventListener(DECAY_CHANGE_EVENT, () => this.refresh());
    window.addEventListener("storage", event => {
      if (event.key === null || event.key?.startsWith("poem_app_state")) this.refresh();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.refresh();
    });
    window.addEventListener("resize", () => this.positionMascots());
    window.addEventListener("scroll", () => this.positionMascots(), true);
  }

  /** 当前所有已背完的诗；顺带给旧存档补上 lastReviewAt。 */
  completedPoems(now) {
    return ensureDecayRecords(POEMS, now);
  }

  refresh() {
    if (!this.layer) return;
    const now = Date.now();
    const completed = this.completedPoems(now);
    const strengths = new Map(completed.map(entry => {
      const record = getDecayRecord(entry);
      return [decayKey(entry), getStrength(record, now)];
    }));

    // 1. 渐变色带从右侧削短：现长度 / 原长度 = f(x) = 1/(1+x/tn)^p
    document.querySelectorAll("[data-decay-strip]").forEach(strip => {
      const strength = strengths.get(strip.dataset.decayStrip);
      if (strength === undefined) return;
      const cut = ((1 - strength) * 100).toFixed(2);
      strip.style.clipPath = `inset(0 ${cut}% 0 0 round 999px)`;
      const record = getDecayRecord(this.entriesByKey.get(strip.dataset.decayStrip));
      const tn = decayTnDays(record?.reviewCount);
      const title = isVanished(strength)
        ? getDecayConfig().vanishedLabel
        : `记忆强度 ${Math.round(strength * 100)}% · 第 ${record?.reviewCount ?? 1} 轮（tn=${tn.toFixed(1)} 天）`;
      strip.title = title;
      const track = strip.closest(".decay-strip-track");
      if (track) track.title = title;
    });
    document.querySelectorAll("[data-decay-vanished]").forEach(label => {
      const strength = strengths.get(label.dataset.decayVanished);
      label.hidden = !isVanished(strength);
    });

    // 2. 跌破警告阈值时，每个衰减周期只弹一次小人
    const due = consumeDueWarnings(completed, now);
    this.freshWarnings = new Set(due.map(({ poemEntry }) => decayKey(poemEntry)));
    const active = getActiveWarnings(completed, now);

    // 3. 渲染并定位警告小人（复习完成或强度归零后自动移除）
    this.renderMascots(active);
    this.positionMascots();
  }

  renderMascots(active) {
    const signature = active.map(({ poemEntry }) => decayKey(poemEntry)).sort().join("\u0001");
    if (signature === this.mascotSignature) return;
    this.mascotSignature = signature;

    const cfg = getDecayConfig();
    this.layer.replaceChildren();
    for (const { poemEntry } of active) {
      const key = decayKey(poemEntry);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "decay-mascot";
      if (this.freshWarnings.has(key)) button.classList.add("is-pop");
      button.dataset.mascotKey = key;
      button.setAttribute("aria-label", `《${poemEntry.name}》${cfg.warningMessage}，点击复习`);
      button.innerHTML = `
        <span class="decay-mascot-sprite" aria-hidden="true">
          <svg viewBox="0 0 52 52" width="46" height="46">
            <path d="M14 17c2-8 22-8 24 0" fill="#f3d59b" stroke="#8a5a18" stroke-width="2" stroke-linejoin="round"/>
            <circle cx="26" cy="29" r="16" fill="#f8e3b8" stroke="#8a5a18" stroke-width="2"/>
            <path d="M18 25.5c1.2-1.6 3.4-1.6 4.6 0M30.4 25.5c1.2-1.6 3.4-1.6 4.6 0"
              fill="none" stroke="#302f2b" stroke-width="2" stroke-linecap="round"/>
            <path d="M21 36q5-3.5 10 0" fill="none" stroke="#302f2b" stroke-width="2" stroke-linecap="round"/>
            <path d="M41 16c3 4.5 3 8.5 0 9.5-3-1-3-5 0-9.5z" fill="#7fb3d5" stroke="#4d86ad" stroke-width="1"/>
            <circle cx="42" cy="10" r="6.5" fill="#a64235"/>
            <text x="42" y="14" text-anchor="middle" fill="#fffdf8" font-size="10" font-weight="700">!</text>
          </svg>
        </span>
        <span class="decay-mascot-bubble">
          <strong>${escapeHtml(cfg.warningMessage)}</strong>
          <span class="decay-mascot-poem">《${escapeHtml(poemEntry.name)}》· 点我复习</span>
        </span>
      `;
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        const entry = this.entriesByKey.get(key);
        if (entry) this.onReview?.(entry);
      });
      this.layer.append(button);
    }
    this.freshWarnings.clear();
  }

  /** 优先贴在对应诗篇卡片右上角；卡片不可见时收拢到右下角，保证随时可点。 */
  positionMascots() {
    if (!this.layer) return;
    const mascots = [...this.layer.querySelectorAll(".decay-mascot")];
    let dockIndex = 0;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (const mascot of mascots) {
      const key = mascot.dataset.mascotKey;
      const escaped = globalThis.CSS?.escape ? CSS.escape(key) : key.replace(/["\\]/g, "\\$&");
      const anchor = document.querySelector(`[data-decay-key="${escaped}"]`);
      const rect = anchor?.getClientRects().length ? anchor.getBoundingClientRect() : null;
      if (rect && rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw) {
        mascot.classList.remove("is-docked");
        const width = mascot.offsetWidth || 220;
        const height = mascot.offsetHeight || 72;
        const left = Math.max(8, Math.min(vw - width - 8, rect.right - 40));
        const top = Math.max(8, Math.min(vh - height - 8, rect.top - height + 18));
        mascot.style.left = `${Math.round(left)}px`;
        mascot.style.top = `${Math.round(top)}px`;
        mascot.style.right = "auto";
        mascot.style.bottom = "auto";
      } else {
        mascot.classList.add("is-docked");
        mascot.style.left = "auto";
        mascot.style.top = "auto";
        mascot.style.right = "18px";
        mascot.style.bottom = `${18 + dockIndex * 82}px`;
        dockIndex += 1;
      }
    }
  }
}

const controller = new DecayUIController();

export function startDecayUI(options = {}) {
  controller.mount(options);
  return controller;
}
