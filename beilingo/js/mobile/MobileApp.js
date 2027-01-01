/**
 * 移动端应用主控制器（≤600px 自动启用）。
 * 使用真实题库与 Storage / XPStore / 账号系统数据，与桌面端学习进度完全互通。
 */
import { POEMS, loadPoem } from "../data/poem.js";
import { loadExercises } from "../data/exercises.js";
import { Storage } from "../storage/Storage.js";
import { UserState } from "../models/UserState.js";
import { getXP } from "../xp/XPStore.js";
import { getProgressSummary } from "../account/AccountStore.js";
import { speak, stopSpeaking } from "../utils/speech.js";
import { escapeHtml } from "../utils/html.js";
import { MobileQuiz } from "./Quiz.js";
import { getSettings, setSettings, applySettings, requestReminderPermission } from "./settings.js";
import { startDecayUI } from "../decay/DecayUI.js";
import {
  ICONS_SPRITE, icon, poemKey, poemStatus, navBar, tabBar, renderHome, renderLibrary,
  renderStages, renderLessons, renderAchievements, renderProfile, renderMistakes,
  renderHistory, renderPoemRow, renderAbout, renderThemeSheet, STAGE_INFO, THEME_LABELS
} from "./screens.js";

const LEVELS = [...new Set(POEMS.map(({ level }) => level))];
const TYPE_LABELS = { read: "跟读", option: "选词义", order: "排序", spell: "默写" };

export function startMobileApp() {
  const appRoot = document.getElementById("app");
  if (!appRoot) throw new Error("Missing #app application root");
  document.documentElement.dataset.mobile = "true";
  document.body.classList.add("is-mobile-app");
  applySettings();
  appRoot.innerHTML = `${ICONS_SPRITE}
    <div class="learning-layout m-app" data-mobile-app>
      <div class="m-navbar-slot"></div>
      <div class="m-body"></div>
      <div class="m-cta" hidden></div>
      <div class="m-tabbar-slot"></div>
      <aside class="poem-panel m-poem-drawer" aria-label="原诗对照"></aside>
    </div>`;
  const app = new MobileApp(appRoot.querySelector("[data-mobile-app]"));
  const lastPoem = Storage.getLastPoemEntry();
  const lastEntry = lastPoem &&
      POEMS.find(entry => entry.level === lastPoem.level && entry.name === lastPoem.name);
  if (lastEntry) {
    app.poemEntry = lastEntry;
    app.stack.push({ name: "stages" });
  }
  app.mount();
  if (new URLSearchParams(window.location.search).get("edit") === "1") {
    app.showSheet(`<div class="m-sheet-card"><h3>题库编辑</h3>
      <p>题库编辑器为桌面布局，请在电脑上打开本站后使用「编辑题库」。</p>
      <button class="m-btn m-btn-primary m-btn-block" type="button" data-close-sheet>知道了</button></div>`);
  }
  startDecayUI({ onReview: poemEntry => app.reviewPoem(poemEntry) });
  window.__beilingoMobile = app;
  return app;
}

class MobileApp {
  constructor(root) {
    this.root = root;
    this.nav = root.querySelector(".m-navbar-slot");
    this.body = root.querySelector(".m-body");
    this.cta = root.querySelector(".m-cta");
    this.tabSlot = root.querySelector(".m-tabbar-slot");
    this.drawer = root.querySelector(".m-poem-drawer");
    this.stack = [{ name: "tab", tab: "study" }];
    this.catalog = {
      study: { grade: "all", status: "all", query: "" },
      library: { grade: "all", status: "all", query: "" }
    };
    this.authorCache = new Map();
    this.progressCache = new Map();
    this.poemCache = new Map();
    this.idEntryCache = new Map();
    this.authorIndexPromise = null;
    this.activePoemKey = null;
    this.poemEntry = null;
    this.poem = null;
    this.curriculum = null;
    this.userState = null;
    this.quiz = null;
    this.renderSeq = 0;
    this.sheet = null;
    this.toastTimer = null;
    this.observer = null;
  }

  mount() {
    this.render();
  }

  get settings() {
    return getSettings();
  }

  get route() {
    return this.stack[this.stack.length - 1];
  }

  /* ---------------------------------------------------------------- */
  /* 导航                                                              */
  /* ---------------------------------------------------------------- */

  push(name, params = {}) {
    this.stack.push({ name, ...params });
    this.render();
  }

  back(fallback = null) {
    if (this.stack.length > 1) {
      this.stack.pop();
    } else if (fallback) {
      this.stack = [fallback];
    }
    this.render();
  }

  switchTab(tab, patch = {}) {
    Object.assign(this.catalog[tab] ?? {}, patch);
    this.stack = [{ name: "tab", tab }];
    this.render();
  }

  async render() {
    const seq = ++this.renderSeq;
    const route = this.route;
    this.quiz = null;
    this.closeSheet();
    this.root.classList.remove("is-lesson", "is-poem-open", "is-poem-manual");
    document.body.classList.remove("is-lesson", "is-fixed-view");
    this.cta.hidden = true;
    this.cta.innerHTML = "";
    this.tabSlot.innerHTML = "";
    this.disconnectObserver();
    this.body.innerHTML = `<div class="m-loading">加载中…</div>`;

    try {
      await this.renderRoute(route, seq);
    } catch (error) {
      console.error("渲染移动端页面失败。", error);
      if (seq !== this.renderSeq) return;
      this.body.innerHTML = `<div class="m-state-empty m-state-padded">${icon("alert")}
        <p>加载失败，请重试</p></div>`;
    }
  }

  async renderRoute(route, seq) {
    switch (route.name) {
      case "tab":
        Storage.setLastPoemEntry(null);
        await this.renderTab(route.tab, seq);
        break;
      case "stages":
        await this.renderStagesScreen(seq);
        break;
      case "lessons":
        await this.renderLessonsScreen(seq);
        break;
      case "quiz":
        await this.renderQuizScreen(seq);
        break;
      case "finish":
        this.nav.innerHTML = navBar({
          title: "完成", isSub: true,
          left: `<button class="m-icon-btn" type="button" data-back>${icon("back")}</button>`
        });
        this.body.innerHTML = route.html;
        this.body.querySelector("[data-finish-return]")?.addEventListener("click", route.onReturn);
        break;
      case "mistakes":
        await this.renderCollection("错题本", renderMistakes(await this.collectMistakes()));
        break;
      case "history":
        await this.renderCollection("学习记录", renderHistory(await this.collectHistory()));
        break;
      default:
        this.switchTab("study");
    }
    if (seq !== this.renderSeq) return;
    this.bindCommon();
  }

  async renderTab(tab, seq) {
    const titles = { study: "背邻国", library: "诗库", achievements: "成就", profile: "我的" };
    const right = {
      study: `<button class="m-icon-btn is-circle" type="button" data-edit-bank aria-label="编辑题库">${icon("pencil", "m-icon-sm")}</button>`,
      library: `<button class="m-icon-btn is-circle" type="button" data-tab-jump="study" aria-label="去学习">${icon("home", "m-icon-sm")}</button>`,
      achievements: `<button class="m-icon-btn is-circle" type="button" data-tab-jump="profile" aria-label="我的">${icon("user", "m-icon-sm")}</button>`,
      profile: `<button class="m-icon-btn is-circle" type="button" data-open-theme aria-label="主题配色">${icon("gear", "m-icon-sm")}</button>`
    }[tab];
    this.nav.innerHTML = navBar({ title: titles[tab], right });
    this.tabSlot.innerHTML = tabBar(tab);

    if (tab === "study" || tab === "library") {
      const state = this.catalog[tab];
      let poems = this.filterPoems(state);
      let featured = null;
      let featuredProgress = null;
      if (tab === "study" && poems.length) {
        featured = poems.find(entry => poemStatus(entry) === "inprogress") ?? poems[0];
        featuredProgress = await this.getPoemProgress(featured);
        if (seq !== this.renderSeq) return;
      }
      this.body.innerHTML = tab === "study"
        ? renderHome({ levels: LEVELS, ...state, poems, featured, featuredProgress })
        : renderLibrary({ levels: LEVELS, ...state, poems });
      this.bindCatalog(tab);
      this.observeAuthors();
    } else if (tab === "achievements") {
      const stats = this.computeStats();
      this.body.innerHTML = renderAchievements({ xp: getXP(), ...stats });
    } else if (tab === "profile") {
      const stats = this.computeStats();
      this.body.innerHTML = renderProfile({ xp: getXP(), ...stats, settings: this.settings });
      this.bindProfile();
    }
  }

  async renderStagesScreen(seq) {
    await this.loadPoemData(this.poemEntry);
    if (seq !== this.renderSeq) return;
    this.nav.innerHTML = navBar({
      title: this.poem.title, isSub: true,
      left: `<button class="m-icon-btn" type="button" data-back aria-label="返回">${icon("back")}</button>`,
      right: `<button class="m-icon-btn is-circle" type="button" data-toggle-drawer aria-label="原诗对照">${icon("book", "m-icon-sm")}</button>`
    });
    this.body.innerHTML = renderStages({ poem: this.poem, userState: this.userState });
    const ctaTarget = this.body.querySelector("[data-stage-cta]");
    this.cta.innerHTML = `<button class="m-btn m-btn-primary m-btn-block" type="button" data-open-stage
      data-stage-id="${ctaTarget?.dataset.stageId || "s1"}"
      data-lesson-index="${ctaTarget?.dataset.lessonIndex || 0}">
      ${escapeHtml(ctaTarget ? ctaLabel(ctaTarget) : "开始学习")}
    </button>`;
    this.cta.hidden = false;
    this.body.querySelectorAll("[data-stage]").forEach(button => {
      button.addEventListener("click", () => {
        const id = button.dataset.stage;
        const sectionIndex = this.userState.curriculum.sections.findIndex(s => s.id === id);
        if (sectionIndex < 0) return;
        const lessons = this.userState.sections[id].lessons;
        const firstUndone = lessons.findIndex(item => !item.completed);
        this.push("lessons", { sectionId: id, sectionIndex, lessonIndex: Math.max(0, firstUndone) });
      });
    });
    this.cta.querySelector("[data-open-stage]").addEventListener("click", event => {
      const id = event.currentTarget.dataset.stageId;
      const sectionIndex = this.userState.curriculum.sections.findIndex(s => s.id === id);
      const lessons = this.userState.sections[id]?.lessons ?? [];
      const firstUndone = lessons.findIndex(item => !item.completed);
      this.push("lessons", { sectionId: id, sectionIndex, lessonIndex: Math.max(0, firstUndone) });
    });
  }

  async renderLessonsScreen(seq) {
    await this.loadPoemData(this.poemEntry);
    if (seq !== this.renderSeq) return;
    const { sectionId, sectionIndex } = this.route;
    const section = this.userState.curriculum.sections[sectionIndex];
    this.nav.innerHTML = navBar({
      title: section.name, isSub: true,
      left: `<button class="m-icon-btn" type="button" data-back aria-label="返回">${icon("back")}</button>`,
      right: `<button class="m-icon-btn is-circle" type="button" data-stage-info aria-label="阶段说明">${icon("info", "m-icon-sm")}</button>`
    });
    this.body.innerHTML = renderLessons({ section, sectionIndex, userState: this.userState });
    const ctaTarget = this.body.querySelector("[data-lesson-cta]");
    const index = Number(ctaTarget.dataset.lessonIndex);
    const isDone = ctaTarget.dataset.completed === "true";
    this.cta.innerHTML = `<button class="m-btn m-btn-primary m-btn-block" type="button" data-start-lesson
      data-lesson-index="${index}">${isDone ? `复习第 ${index + 1} 课` : `开始第 ${index + 1} 课`}</button>`;
    this.cta.hidden = false;
    this.body.querySelectorAll("[data-lesson]").forEach(button => {
      button.addEventListener("click", () => this.startQuiz(Number(button.dataset.lesson)));
    });
    this.cta.querySelector("[data-start-lesson]").addEventListener("click", event => {
      this.startQuiz(Number(event.currentTarget.dataset.lessonIndex));
    });
  }

  async renderQuizScreen(seq) {
    await this.loadPoemData(this.poemEntry);
    if (seq !== this.renderSeq) return;
    const { sectionId, lessonIndex } = this.route;
    this.nav.innerHTML = `<header class="m-navbar is-sub">
      <div class="m-nav-left"><button class="m-icon-btn" type="button" data-quiz-close aria-label="退出练习">${icon("close")}</button></div>
      <div class="m-quiz-top"><div class="m-progress-track" data-quiz-track><span style="width:0%"></span></div>
        <span class="m-quiz-count" data-quiz-count>0 / 0</span></div>
      <div class="m-nav-right"><button class="m-icon-btn is-circle" type="button" data-quiz-poem aria-label="查看原诗">${icon("book", "m-icon-sm")}</button></div>
    </header>`;
    this.body.innerHTML = `<div class="m-quiz-meta" data-quiz-meta></div>
      <div data-quiz-verse></div>
      <div data-quiz-area></div>`;
    this.quiz = new MobileQuiz(this, this.userState, sectionId, lessonIndex, () => {
      this.backToLessons();
    });
    this.quiz.render();
  }

  renderFinish(html, onReturn) {
    this.push("finish", { html, onReturn });
  }

  async renderCollection(title, html) {
    this.nav.innerHTML = navBar({
      title, isSub: true,
      left: `<button class="m-icon-btn" type="button" data-back aria-label="返回">${icon("back")}</button>`
    });
    this.body.innerHTML = html;
    this.body.querySelectorAll("[data-review-poem]").forEach(button => {
      button.addEventListener("click", () => this.openPoemByKey(button.dataset.reviewPoem));
    });
  }

  backToLessons() {
    const route = this.route;
    if (route.name === "quiz" || route.name === "finish") {
      const sectionId = route.sectionId ?? this.activeQuizSectionId;
      const sectionIndex = this.userState.curriculum.sections.findIndex(s => s.id === sectionId);
      this.stack = [
        { name: "tab", tab: "study" },
        { name: "stages" },
        { name: "lessons", sectionId, sectionIndex: Math.max(0, sectionIndex) }
      ];
      this.render();
    } else {
      this.back();
    }
  }

  /* ---------------------------------------------------------------- */
  /* 业务动作                                                          */
  /* ---------------------------------------------------------------- */

  async openPoem(entry) {
    this.poemEntry = entry;
    Storage.setLastPoemEntry(entry);
    this.push("stages");
  }

  async openPoemByKey(key) {
    const entry = POEMS.find(item => poemKey(item) === key);
    if (entry) await this.openPoem(entry);
  }

  /** 从警告小人直接进入复习：载入诗篇后直接开始第一课。 */
  async reviewPoem(entry) {
    await this.loadPoemData(entry);
    Storage.setLastPoemEntry(entry);
    const sectionId = this.curriculum.sections[0]?.id ?? "s1";
    this.stack = [
      { name: "tab", tab: "study" },
      { name: "stages" },
      { name: "lessons", sectionId, sectionIndex: 0, lessonIndex: 0 }
    ];
    this.startQuiz(0);
  }

  async loadPoemData(entry) {
    const key = poemKey(entry);
    if (this.activePoemKey === key && this.userState) return;
    const cached = this.poemCache.get(key);
    const poem = cached?.poem ?? await loadPoem(entry);
    const curriculum = cached?.curriculum ?? await loadExercises(entry, poem.couplets);
    const userState = Storage.load(poem, curriculum, entry);
    this.poemCache.set(key, { poem, curriculum });
    this.poemEntry = entry;
    this.poem = poem;
    this.curriculum = curriculum;
    this.userState = userState;
    this.activePoemKey = key;
    this.idEntryCache.set(poem.id, entry);
    this.renderPoemPanel(poem);
    this.progressCache.delete(key);
  }

  renderPoemPanel(poem) {
    let index = 0;
    const lines = poem.couplets.map(couplet => `<li>${couplet.map(line => this.renderPoemLine(line, index++)).join("")}</li>`).join("");
    this.drawer.innerHTML = `
      <button class="text-button poem-home-button" type="button" data-drawer-close>← 返回题目</button>
      <button class="poem-panel-close" type="button" data-drawer-close aria-label="关闭诗歌面板">×</button>
      <div class="poem-panel-content">
        <p class="eyebrow">本课诗篇</p>
        <h2>${escapeHtml(poem.title)}</h2>
        <p class="poem-panel-author">${poem.author.map(escapeHtml).join(" · ")}</p>
        <ol class="poem-lines">${lines}</ol>
      </div>`;
    const linesEl = this.drawer.querySelector(".poem-lines");
    linesEl.dataset.originalMarkup = linesEl.innerHTML;
    this.drawer.querySelectorAll("[data-drawer-close]").forEach(button => {
      button.addEventListener("click", () => {
        this.root.classList.remove("is-poem-open", "is-poem-manual");
      });
    });
  }

  renderPoemLine(line, lineIndex) {
    const [, text, punct] = /^(.*?)([。！？；!?;，,、：:…—]*)$/s.exec(String(line));
    return `<span class="poem-panel-line" data-line-index="${lineIndex}">${escapeHtml(text)}${
      punct ? `<span class="poem-panel-punct">${escapeHtml(punct)}</span>` : ""
    }</span>`;
  }

  startQuiz(lessonIndex) {
    const { sectionId, sectionIndex } = this.route;
    this.activeQuizSectionId = sectionId;
    this.push("quiz", { sectionId, sectionIndex, lessonIndex });
  }

  setQuizMode(isLesson) {
    this.root.classList.toggle("is-lesson", isLesson);
    document.body.classList.toggle("is-lesson", isLesson);
  }

  setQuizChrome(show) {
    this.cta.hidden = true;
  }

  setQuizProgress(done, total) {
    const bar = this.nav.querySelector("[data-quiz-track] span");
    if (bar) bar.style.width = `${Math.round((done / total) * 100)}%`;
    const count = this.nav.querySelector("[data-quiz-count]");
    if (count) count.textContent = `${done + 1} / ${total}`;
  }

  /* ---------------------------------------------------------------- */
  /* 筛选与数据汇总                                                    */
  /* ---------------------------------------------------------------- */

  filterPoems(state) {
    const q = state.query.trim().toLocaleLowerCase();
    return POEMS.filter(entry => {
      if (state.grade !== "all" && entry.level !== state.grade) return false;
      const s = poemStatus(entry);
      if (state.status === "done" && s !== "done") return false;
      if (state.status === "inprogress" && s !== "inprogress") return false;
      if (!q) return true;
      const author = this.authorCache.get(poemKey(entry)) || "";
      return `${entry.name} ${entry.level} ${entry.type || ""} ${author}`.toLocaleLowerCase().includes(q);
    });
  }

  ensureAuthorIndex() {
    if (this.authorIndexPromise) return this.authorIndexPromise;
    this.authorIndexPromise = Promise.allSettled(POEMS.map(async entry => {
      const poem = await loadPoem(entry);
      this.authorCache.set(poemKey(entry), poem.author.join(" "));
      this.idEntryCache.set(poem.id, entry);
    })).finally(() => {
      if (this.route.name === "tab" && (this.route.tab === "study" || this.route.tab === "library")) {
        this.applyCatalogFilter(this.route.tab);
      }
    });
    return this.authorIndexPromise;
  }

  bindCatalog(tab) {
    const state = this.catalog[tab];
    const grades = this.body.querySelector(`#${tab === "study" ? "m-home-grades" : "m-lib-grades"}`);
    grades?.addEventListener("click", event => {
      const chip = event.target.closest("[data-grade]");
      if (!chip) return;
      state.grade = chip.dataset.grade;
      grades.querySelectorAll("[data-grade]").forEach(c => c.classList.toggle("is-active", c === chip));
      this.applyCatalogFilter(tab);
    });
    this.body.querySelectorAll("[data-status-group] [data-status]").forEach(chip => {
      chip.addEventListener("click", () => {
        state.status = chip.dataset.status;
        this.body.querySelectorAll("[data-status-group] [data-status]").forEach(c =>
          c.classList.toggle("is-active", c === chip));
        this.applyCatalogFilter(tab);
      });
    });
    const input = this.body.querySelector("[data-search-input]");
    input?.addEventListener("input", () => {
      state.query = input.value;
      this.applyCatalogFilter(tab);
      if (state.query.trim()) this.ensureAuthorIndex();
    });
    const field = this.body.querySelector("[data-search-field]");
    field?.addEventListener("focusin", () => field.classList.add("is-focus"));
    field?.addEventListener("focusout", () => field.classList.remove("is-focus"));
  }

  applyCatalogFilter(tab) {
    const state = this.catalog[tab];
    const poems = this.filterPoems(state);
    const featured = tab === "study" ? (poems.find(entry => poemStatus(entry) === "inprogress") ?? poems[0]) : null;
    const template = document.createElement("div");
    template.innerHTML = tab === "study"
      ? renderHome({ levels: LEVELS, ...state, poems, featured, featuredProgress: null })
      : renderLibrary({ levels: LEVELS, ...state, poems });
    const fresh = template.querySelector("[data-catalog-results]");
    const current = this.body.querySelector("[data-catalog-results]");
    if (fresh && current) current.replaceWith(fresh);
    if (featured) {
      this.getPoemProgress(featured).then(progress => {
        if (this.route.name !== "tab" || this.route.tab !== tab) return;
        const card = this.body.querySelector(".m-featured");
        if (!card || card.dataset.poemKey !== poemKey(featured)) return;
        const label = card.querySelector(".m-featured-progress-label span");
        const pct = card.querySelector(".m-featured-progress-label span:last-child");
        const bar = card.querySelector(".m-featured-progress .m-progress-track span");
        if (label) label.textContent = `学习进度 · 阶段 ${progress.currentStageIndex + 1} / ${progress.stageTotal}`;
        if (pct) pct.textContent = `${progress.percent}%`;
        if (bar) bar.style.width = `${progress.percent}%`;
      }).catch(() => {});
    }
    this.bindPoemRows();
    this.observeAuthors();
  }

  /** 不产生 Storage 副作用的进度预览（Storage.load 会标记「学习中」）。 */
  async getPoemProgress(entry) {
    const key = poemKey(entry);
    if (this.progressCache.has(key)) return this.progressCache.get(key);
    const poem = await loadPoem(entry);
    const curriculum = await loadExercises(entry, poem.couplets);
    let state = null;
    try {
      const raw = localStorage.getItem(Storage.keyFor(poem.id));
      if (raw) state = UserState.fromJSON(JSON.parse(raw), poem, curriculum);
    } catch { /* 存档损坏时按新学处理 */ }
    const sections = curriculum.sections;
    const allDone = state ? sections.every(({ id }) => state.sections[id]?.allCompleted) : false;
    const currentIndex = state ? sections.findIndex(({ id }) => !state.sections[id]?.allCompleted) : 0;
    const lessonsDone = state
      ? sections.reduce((sum, { id }) => sum + state.sections[id].lessons.filter(item => item.completed).length, 0)
      : 0;
    const lessonsTotal = sections.reduce((sum, { id }) => sum + curriculum.sectionLessons[id].length, 0);
    const result = {
      poem,
      author: poem.author.join(" · "),
      currentStageIndex: allDone ? sections.length - 1 : Math.max(0, currentIndex),
      stageTotal: sections.length,
      lessonsDone,
      lessonsTotal,
      percent: lessonsTotal ? Math.round((lessonsDone / lessonsTotal) * 100) : 0
    };
    this.progressCache.set(key, result);
    this.idEntryCache.set(poem.id, entry);
    return result;
  }

  /** 用 IntersectionObserver 按需填充作者信息，避免一次请求全部诗歌数据。 */
  observeAuthors() {
    this.disconnectObserver();
    const targets = [...this.body.querySelectorAll("[data-poem-author]")];
    if (!targets.length) return;
    if (!("IntersectionObserver" in window)) {
      targets.forEach(el => this.fillAuthor(el));
      return;
    }
    this.observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        this.observer.unobserve(entry.target);
        this.fillAuthor(entry.target);
      });
    }, { root: this.body, rootMargin: "120px" });
    targets.forEach(el => this.observer.observe(el));
  }

  async fillAuthor(el) {
    const key = el.dataset.poemAuthor;
    if (!key || el.dataset.loaded) return;
    el.dataset.loaded = "1";
    let author = this.authorCache.get(key);
    if (!author) {
      const entry = POEMS.find(item => poemKey(item) === key);
      if (!entry) return;
      try {
        const poem = await loadPoem(entry);
        author = poem.author.join(" · ");
        this.authorCache.set(key, author);
        this.idEntryCache.set(poem.id, entry);
      } catch { return; }
    }
    if (!el.isConnected) return;
    if (el.closest(".m-featured")) {
      el.textContent = author;
    } else {
      const entry = POEMS.find(item => poemKey(item) === key);
      el.textContent = `${author} · ${entry?.level ?? ""}`;
    }
  }

  disconnectObserver() {
    this.observer?.disconnect();
    this.observer = null;
  }

  /** 扫描本机存档，统计完成课程数与错题（与桌面端共用同一份存储）。 */
  scanSavedStates() {
    const states = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key?.startsWith("poem_app_state_poem_")) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && parsed.sections) states.push(parsed);
      }
    } catch { /* ignore */ }
    return states;
  }

  computeStats() {
    const saved = this.scanSavedStates();
    let completedLessons = 0;
    for (const state of saved) {
      for (const section of Object.values(state.sections ?? {})) {
        completedLessons += (section.lessons ?? []).filter(lesson => lesson.completed).length;
      }
    }
    return {
      completedPoems: getProgressSummary().completedPoems,
      completedLessons
    };
  }

  async resolveEntryById(poemId) {
    if (this.idEntryCache.has(poemId)) return this.idEntryCache.get(poemId);
    for (const entry of POEMS) {
      try {
        const poem = await loadPoem(entry);
        this.idEntryCache.set(poem.id, entry);
        if (poem.id === poemId) return entry;
      } catch { /* 跳过损坏的诗篇 */ }
    }
    return null;
  }

  async collectMistakes() {
    const items = [];
    for (const state of this.scanSavedStates()) {
      const wrong = Object.values(state.exerciseStats ?? {}).filter(stat => stat?.wrongFlag);
      if (!wrong.length) continue;
      const entry = await this.resolveEntryById(state.poemId ?? state.id);
      if (!entry) continue;
      for (const stat of wrong) {
        items.push({
          poemEntry: entry,
          poemName: entry.name,
          typeLabel: TYPE_LABELS[stat.type] ?? "练习",
          prompt: stat.content || stat.prompt || stat.exerciseId
        });
      }
    }
    return items.slice(0, 100);
  }

  async collectHistory() {
    const items = [];
    for (const state of this.scanSavedStates()) {
      const entry = await this.resolveEntryById(state.poemId ?? state.id);
      if (!entry) continue;
      const sections = Object.values(state.sections ?? {});
      const totalLessons = sections.reduce((sum, s) => sum + (s.lessons?.length ?? 0), 0);
      const doneLessons = sections.reduce((sum, s) =>
        sum + (s.lessons ?? []).filter(lesson => lesson.completed).length, 0);
      if (!doneLessons) continue;
      items.push({ poemEntry: entry, poemName: entry.name, level: entry.level, doneLessons, totalLessons,
        complete: totalLessons > 0 && doneLessons === totalLessons });
    }
    return items.sort((a, b) => b.doneLessons - a.doneLessons).slice(0, 60);
  }

  /* ---------------------------------------------------------------- */
  /* 事件绑定                                                          */
  /* ---------------------------------------------------------------- */

  bindCommon() {
    this.tabSlot.querySelectorAll("[data-tab]").forEach(button => {
      button.addEventListener("click", () => this.switchTab(button.dataset.tab));
    });
    this.body.querySelectorAll("[data-speak-poem]").forEach(button => {
      button.addEventListener("click", event => {
        event.stopPropagation();
        const key = button.dataset.speakPoem;
        const entry = key === "current" ? this.poemEntry : POEMS.find(item => poemKey(item) === key);
        if (!entry) return;
        loadPoem(entry).then(poem => {
          stopSpeaking();
          speak(`${poem.title}，${poem.author.join(" ")}。${poem.couplets.flat().join("")}`);
          this.toast("正在朗读…");
        }).catch(() => this.toast("朗读失败，请重试"));
      });
    });
    this.body.querySelectorAll("[data-tab-jump]").forEach(button => {
      button.addEventListener("click", () => this.switchTab(button.dataset.tabJump));
    });
    this.body.querySelectorAll("[data-account-open]").forEach(el => {
      el.addEventListener("click", event => {
        event.stopPropagation();
        document.getElementById("account-chip")?.click();
      });
      if (el.getAttribute("role") === "button") {
        el.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            document.getElementById("account-chip")?.click();
          }
        });
      }
    });
    this.nav.querySelector("[data-back]")?.addEventListener("click", () => this.back());
    this.nav.querySelector("[data-toggle-drawer]")?.addEventListener("click", () => {
      this.root.classList.add("is-poem-open", "is-poem-manual");
    });
    this.nav.querySelector("[data-stage-info]")?.addEventListener("click", () => {
      const section = this.userState.curriculum.sections[this.route.sectionIndex];
      this.showSheet(`<div class="m-sheet-card"><h3>${escapeHtml(section.name)}</h3>
        <p>${escapeHtml(STAGE_INFO.find(s => s.id === section.id)?.desc || "")}。完成本课全部练习后解锁下一课，首次完成可获得 10 XP，首次完成整个阶段额外 +20 XP，整首完成再 +100 XP。</p>
        <button class="m-btn m-btn-primary m-btn-block" type="button" data-close-sheet>知道了</button></div>`);
    });
    this.nav.querySelector("[data-quiz-close]")?.addEventListener("click", () => this.quiz?.askQuit());
    this.nav.querySelector("[data-quiz-poem]")?.addEventListener("click", () => this.quiz?.togglePoem());
    this.nav.querySelector("[data-edit-bank]")?.addEventListener("click", () => {
      this.showSheet(`<div class="m-sheet-card"><h3>题库编辑</h3>
        <p>题库编辑器为桌面布局，请在电脑上打开本站后点击「编辑题库」进行修改。</p>
        <button class="m-btn m-btn-primary m-btn-block" type="button" data-close-sheet>知道了</button></div>`);
    });
    document.querySelectorAll(".m-app [data-open-theme]").forEach(el => {
      el.addEventListener("click", () => this.openThemeSheet());
    });
    this.body.querySelector("[data-open-about]")?.addEventListener("click", () => {
      this.showSheet(renderAbout());
    });
    this.bindPoemRows();
  }

  bindPoemRows() {
    this.body.querySelectorAll("[data-poem-key]").forEach(el => {
      if (el.dataset.bound) return;
      el.dataset.bound = "1";
      el.addEventListener("click", () => this.openPoemByKey(el.dataset.poemKey));
      if (el.getAttribute("role") === "button") {
        el.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            this.openPoemByKey(el.dataset.poemKey);
          }
        });
      }
    });
  }

  bindProfile() {
    this.body.querySelectorAll("[data-setting]").forEach(sw => {
      sw.addEventListener("click", () => {
        const key = sw.dataset.setting;
        const next = !this.settings[key];
        setSettings({ [key]: next });
        sw.classList.toggle("is-on", next);
        sw.setAttribute("aria-checked", String(next));
        if (key === "reminder" && next) requestReminderPermission();
        if (key === "sound") this.toast(next ? "答题音效已开启" : "答题音效已关闭");
      });
    });
    this.body.querySelector("[data-quick=list]")?.addEventListener("click", () =>
      this.switchTab("library", { status: "inprogress" }));
    this.body.querySelector("[data-quick=mistakes]")?.addEventListener("click", () => this.push("mistakes"));
    this.body.querySelector("[data-quick=history]")?.addEventListener("click", () => this.push("history"));
    this.body.querySelector("[data-quick=achievements]")?.addEventListener("click", () =>
      this.switchTab("achievements"));
  }

  openThemeSheet() {
    const sheet = this.showSheet(renderThemeSheet(this.settings.theme), element => {
      element.querySelectorAll("[data-theme-pick]").forEach(button => {
        button.addEventListener("click", () => {
          setSettings({ theme: button.dataset.themePick });
          element.querySelectorAll("[data-theme-pick]").forEach(b => {
            b.classList.toggle("is-active", b === button);
            const check = b.querySelector(".m-icon");
            if (check) check.hidden = b !== button;
          });
          this.body.querySelectorAll("[data-open-theme] .m-badge").forEach(badge => {
            badge.textContent = THEME_LABELS[button.dataset.themePick];
          });
        });
      });
    });
    return sheet;
  }

  showSheet(html, bind) {
    this.closeSheet();
    const sheet = document.createElement("div");
    sheet.className = "m-sheet";
    sheet.innerHTML = `<div class="m-sheet-mask" data-close-sheet></div>${html}`;
    document.body.append(sheet);
    sheet.querySelectorAll("[data-close-sheet]").forEach(el => {
      el.addEventListener("click", () => this.closeSheet());
    });
    bind?.(sheet);
    this.sheet = sheet;
    return sheet;
  }

  closeSheet() {
    this.sheet?.remove();
    this.sheet = null;
  }

  toast(message) {
    let el = document.getElementById("m-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "m-toast";
      el.className = "m-toast";
      document.body.append(el);
    }
    el.textContent = message;
    el.classList.add("is-visible");
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.remove("is-visible"), 1800);
  }
}

function ctaLabel(target) {
  if (target?.dataset.allDone === "true") return "复习全诗";
  return target?.dataset.stageName ? `继续学习 · ${target.dataset.stageName}` : "开始学习";
}
