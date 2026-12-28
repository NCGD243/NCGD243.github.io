import { Storage } from "../storage/Storage.js";
import { POEMS, loadPoem } from "../data/poem.js";
import { escapeHtml } from "../utils/html.js";
import { getXP } from "../xp/XPStore.js";
import {
  decayKey, ensureDecayRecord, getStrength, getDecayConfig, isVanished
} from "../decay/DecayStore.js";

export class HomeView {
  constructor(root, onSelectPoem, { onEdit, session = null } = {}) {
    this.root = root;
    this.onSelectPoem = onSelectPoem;
    this.onEdit = onEdit;
    this.session = session;
    this.poemInfoRequests = new Map();
    this.selectedLevel = "all";
    this.completionFilter = "all";
    this.authorIndexPromise = null;
    this.authorIndexLoaded = false;
    this.searchInput = null;
    this.authorLoadFailures = 0;
  }

  render() {
    const xp = getXP();
    this.root.innerHTML = `
      <div class="home-catalog">
        <nav class="grade-sidebar" aria-label="按年级筛选诗篇">
          <h2 class="grade-sidebar-title">年级分类</h2>
          <div class="grade-filter-list">
            ${this.renderGradeFilters()}
          </div>
        </nav>
        <div class="home-content">
          <header class="site-header">
            <div class="home-topbar">
              <p class="eyebrow">古诗背诵练习</p>
              <div class="home-topbar-actions">
                <div class="xp-badge" title="累计经验值；完成课程、阶段或整首诗可获得 XP">
                  <span class="xp-badge-label">XP</span>
                  <strong class="xp-badge-total">${xp.total}</strong>
                  <span class="xp-badge-level">Lv.${xp.level} ${escapeHtml(xp.name)}</span>
                  <span class="xp-badge-bar" aria-hidden="true"><span style="width:${Math.round(xp.progress * 100)}%"></span></span>
                </div>
                <button class="home-edit-button" type="button">
                  <span class="home-edit-icon" aria-hidden="true">✎</span>
                  <span class="home-edit-label">${this.session
                    ? `编辑题库 · @${escapeHtml(this.session.login)}`
                    : "编辑题库"}</span>
                </button>
              </div>
            </div>
            <h1>选择一首诗</h1>
            <p class="home-intro">选一首诗，开始分阶段学习与练习。</p>
          </header>
          <div class="poem-search-controls">
            <label class="poem-search-field">
              <span>搜索诗名、作者、年级或类型</span>
              <input class="poem-search-input" type="search" placeholder="例如：赤壁、杜牧、八年级、诗词"
                autocomplete="off">
            </label>
            <label class="poem-completion-field">
              <span>学习状态</span>
              <select class="poem-completion-filter">
                <option value="all">全部状态</option>
                <option value="completed">已完成</option>
                <option value="incomplete">未完成</option>
              </select>
            </label>
          </div>
          <section class="poem-grid" aria-label="可学习的诗篇">
            ${POEMS.length ? POEMS.map(({ level, name, type }) => {
              const poemEntry = { level, name };
              const complete = Storage.isPoemMarkedComplete(poemEntry);
              return `
                <button class="poem-card" type="button" data-level="${escapeHtml(level)}"
                  data-poem="${escapeHtml(name)}" data-type="${escapeHtml(type ?? "")}"
                  data-completed="${complete}" data-decay-key="${escapeHtml(decayKey(poemEntry))}"
                  data-author="" aria-label="${escapeHtml(name)}">
                  <span class="poem-card-level">${escapeHtml(level)}</span>
                  <span class="poem-card-title">《${escapeHtml(name)}》</span>
                  ${complete
                    ? `<div class="poem-card-status-row"><span class="poem-card-complete">已完成</span>${renderDecayStrip(poemEntry)}</div>`
                    : ""}
                  ${!complete && Storage.isPoemMarkedInProgress(poemEntry)
                    ? `<span class="poem-card-in-progress">正在学习</span>`
                    : ""}
                  <span class="poem-card-action">${complete ? "复习或重学 →" : "开始学习 →"}</span>
                  <span class="poem-card-info" aria-live="polite">悬停查看诗歌信息</span>
                </button>
              `;
            }).join("") : `<p class="home-empty">还没有可学习的诗篇。</p>`}
          </section>
          <p class="home-filter-status" role="status" aria-live="polite"></p>
          <p class="home-load-status" role="status" aria-live="polite"></p>
        </div>
      </div>
    `;
    this.root.querySelectorAll(".grade-filter-button").forEach(button => {
      button.addEventListener("click", () => this.filterByLevel(button.dataset.level));
    });
    this.searchInput = this.root.querySelector(".poem-search-input");
    this.searchInput.addEventListener("input", () => {
      this.filterPoems();
      if (this.searchInput.value.trim()) this.loadAuthorIndex();
    });
    this.root.querySelector(".poem-completion-filter").addEventListener("change", event => {
      this.completionFilter = event.currentTarget.value;
      this.filterPoems();
    });
    this.root.querySelectorAll(".poem-card").forEach(button => {
      const poemEntry = { level: button.dataset.level, name: button.dataset.poem };
      button.addEventListener("pointerenter", () => this.loadPoemInfo(button, poemEntry));
      button.addEventListener("focus", () => this.loadPoemInfo(button, poemEntry));
      button.addEventListener("click", () => this.selectPoem(button, poemEntry));
    });
    this.root.querySelector(".home-edit-button")?.addEventListener("click", () => {
      this.onEdit?.();
    });
    this.filterPoems();
  }

  renderGradeFilters() {
    const levels = [...new Set(POEMS.map(({ level }) => level))];
    const filters = [{ level: "all", label: "全部年级", count: POEMS.length }];
    levels.forEach(level => {
      filters.push({
        level,
        label: level,
        count: POEMS.filter(poem => poem.level === level).length
      });
    });
    return filters.map(({ level, label, count }) => `
      <button class="grade-filter-button${level === this.selectedLevel ? " is-active" : ""}"
        type="button" data-level="${escapeHtml(level)}" aria-pressed="${level === this.selectedLevel}">
        <span>${escapeHtml(label)}</span>
        <span class="grade-filter-count">${count}</span>
      </button>
    `).join("");
  }

  filterByLevel(level) {
    this.selectedLevel = level;
    this.root.querySelectorAll(".grade-filter-button").forEach(button => {
      const isActive = button.dataset.level === level;
      button.classList.toggle("is-active", isActive);
      button.setAttribute("aria-pressed", String(isActive));
    });
    this.filterPoems();
  }

  matchesCard(card, includeLevel = true) {
    if (includeLevel && this.selectedLevel !== "all" && card.dataset.level !== this.selectedLevel) {
      return false;
    }
    if (this.completionFilter === "completed" && card.dataset.completed !== "true") return false;
    if (this.completionFilter === "incomplete" && card.dataset.completed === "true") return false;

    const query = this.searchInput?.value.trim().toLocaleLowerCase();
    if (!query) return true;
    return [
      card.dataset.poem,
      card.dataset.level,
      card.dataset.type,
      card.dataset.author
    ].some(value => value.toLocaleLowerCase().includes(query));
  }

  filterPoems() {
    const cards = [...this.root.querySelectorAll(".poem-card")];
    let visibleCount = 0;
    cards.forEach(card => {
      card.hidden = !this.matchesCard(card);
      if (!card.hidden) visibleCount += 1;
    });

    this.root.querySelectorAll(".grade-filter-button").forEach(button => {
      const count = cards.filter(card =>
        (button.dataset.level === "all" || card.dataset.level === button.dataset.level) &&
        this.matchesCard(card, false)
      ).length;
      button.querySelector(".grade-filter-count").textContent = String(count);
    });

    const status = this.root.querySelector(".home-filter-status");
    const searchingAuthors = Boolean(this.searchInput?.value.trim() &&
      this.authorIndexPromise && !this.authorIndexLoaded);
    status.textContent = searchingAuthors
      ? `正在检索作者信息… 当前显示 ${visibleCount} 首`
      : `找到 ${visibleCount} 首诗篇${this.authorLoadFailures
        ? `（${this.authorLoadFailures} 首作者信息暂不可用）`
        : ""}`;
    this.root.querySelector(".home-empty")?.remove();
    if (visibleCount === 0) {
      const empty = document.createElement("p");
      empty.className = "home-empty";
      empty.textContent = "没有找到符合条件的诗篇，请调整搜索或筛选条件。";
      this.root.querySelector(".poem-grid").append(empty);
    }
  }

  loadAuthorIndex() {
    if (this.authorIndexPromise) return this.authorIndexPromise;
    const cardsByPoem = new Map([...this.root.querySelectorAll(".poem-card")].map(card => [
      JSON.stringify([card.dataset.level, card.dataset.poem]),
      card
    ]));
    this.authorIndexPromise = Promise.allSettled(POEMS.map(async poemEntry => {
      const poem = await loadPoem(poemEntry);
      const author = poem.author.join(" ");
      const card = cardsByPoem.get(JSON.stringify([poemEntry.level, poemEntry.name]));
      if (card?.isConnected) card.dataset.author = author;
    })).then(results => {
      this.authorLoadFailures = results.filter(result => result.status === "rejected").length;
      results.forEach((result, index) => {
        if (result.status === "rejected") {
          console.error(`搜索《${POEMS[index].name}》作者信息失败。`, result.reason);
        }
      });
      this.authorIndexLoaded = true;
      if (this.searchInput?.isConnected) this.filterPoems();
    });
    this.filterPoems();
    return this.authorIndexPromise;
  }

  loadPoemInfo(card, poemEntry) {
    const cacheKey = JSON.stringify([poemEntry.level, poemEntry.name]);
    if (this.poemInfoRequests.has(cacheKey)) return;
    const info = card.querySelector(".poem-card-info");
    info.textContent = "正在读取诗歌信息…";
    const request = loadPoem(poemEntry).then(poem => {
      info.replaceChildren();
      const author = document.createElement("span");
      author.className = "poem-card-author";
      author.textContent = poem.author.join(" · ");
      const lines = document.createElement("span");
      lines.className = "poem-card-lines";
      // poem.json 里每句已带标点（"床前明月光，"），直接拼接即可
      lines.textContent = poem.couplets.map(couplet => couplet.join("")).join("");
      info.append(author, lines);
    }).catch(error => {
      console.error(`读取《${poemEntry.name}》信息失败。`, error);
      info.textContent = "诗歌信息读取失败";
      this.poemInfoRequests.delete(cacheKey);
    });
    this.poemInfoRequests.set(cacheKey, request);
  }

  selectPoem(card, poemEntry) {
    this.root.querySelectorAll(".poem-card").forEach(item => {
      item.disabled = true;
    });
    const status = this.root.querySelector(".home-load-status");
    status.textContent = `正在加载《${poemEntry.name}》…`;
    Promise.resolve(this.onSelectPoem(poemEntry)).catch(error => {
      console.error(`加载《${poemEntry.name}》失败。`, error);
      status.textContent = `加载《${poemEntry.name}》失败，请检查文件后重试。`;
      this.root.querySelectorAll(".poem-card").forEach(item => {
        item.disabled = false;
      });
      card.focus();
    });
  }
}

/** 已完成标签右侧的渐变色带：长度比 = f(x)；跌破「了无痕」线显示「了无痕」。 */
function renderDecayStrip(poemEntry) {
  if (!Storage.isPoemMarkedComplete(poemEntry)) return "";
  const strength = getStrength(ensureDecayRecord(poemEntry));
  const key = escapeHtml(decayKey(poemEntry));
  const cut = ((1 - strength) * 100).toFixed(2);
  return `
    <span class="decay-strip-track" title="记忆强度 ${Math.round(strength * 100)}%">
      <span class="decay-strip" data-decay-strip="${key}"
        style="clip-path:inset(0 ${cut}% 0 0 round 999px)"></span>
    </span>
    <span class="poem-card-vanished" data-decay-vanished="${key}"
      ${isVanished(strength) ? "" : "hidden"}>${escapeHtml(getDecayConfig().vanishedLabel)}</span>
  `;
}
