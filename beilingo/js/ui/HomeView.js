import { Storage } from "../storage/Storage.js";
import { POEMS, loadPoem } from "../data/poem.js";

export class HomeView {
  constructor(root, onSelectPoem, { onEdit, session = null } = {}) {
    this.root = root;
    this.onSelectPoem = onSelectPoem;
    this.onEdit = onEdit;
    this.session = session;
    this.poemInfoRequests = new Map();
    this.selectedLevel = "all";
  }

  render() {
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
              <button class="home-edit-button" type="button">
                <span class="home-edit-icon" aria-hidden="true">✎</span>
                <span class="home-edit-label">${this.session
                  ? `编辑题库 · @${escapeHtml(this.session.login)}`
                  : "编辑题库"}</span>
              </button>
            </div>
            <h1>选择一首诗</h1>
            <p class="home-intro">选一首诗，开始分阶段学习与练习。</p>
          </header>
          <section class="poem-grid" aria-label="可学习的诗篇">
            ${POEMS.length ? POEMS.map(({ level, name }) => `
              <button class="poem-card" type="button" data-level="${escapeHtml(level)}"
                data-poem="${escapeHtml(name)}" aria-label="${escapeHtml(name)}">
                <span class="poem-card-level">${escapeHtml(level)}</span>
                <span class="poem-card-title">《${escapeHtml(name)}》</span>
                ${Storage.isPoemMarkedComplete({ level, name })
                  ? `<span class="poem-card-complete">已完成</span>`
                  : ""}
                <span class="poem-card-action">开始学习 →</span>
                <span class="poem-card-info" aria-live="polite">悬停查看诗歌信息</span>
              </button>
            `).join("") : `<p class="home-empty">还没有可学习的诗篇。</p>`}
          </section>
          <p class="home-filter-status" role="status" aria-live="polite"></p>
          <p class="home-load-status" role="status" aria-live="polite"></p>
        </div>
      </div>
    `;
    this.root.querySelectorAll(".grade-filter-button").forEach(button => {
      button.addEventListener("click", () => this.filterByLevel(button.dataset.level));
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
    this.updateFilterStatus();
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
    this.root.querySelectorAll(".poem-card").forEach(card => {
      card.hidden = level !== "all" && card.dataset.level !== level;
    });
    this.updateFilterStatus();
  }

  updateFilterStatus() {
    const count = this.selectedLevel === "all"
      ? POEMS.length
      : POEMS.filter(poem => poem.level === this.selectedLevel).length;
    const label = this.selectedLevel === "all" ? "全部年级" : this.selectedLevel;
    this.root.querySelector(".home-filter-status").textContent =
      `当前显示${label}的 ${count} 首诗篇`;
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

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}
