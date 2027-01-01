/**
 * 移动端各屏 HTML 模板。
 * 只负责渲染，不触碰业务状态；所有数据来自真实题库与 Storage / XPStore。
 */
import { escapeHtml } from "../utils/html.js";
import { getXP } from "../xp/XPStore.js";
import { getSession } from "../account/AccountStore.js";
import { Storage } from "../storage/Storage.js";
import { decayKey, ensureDecayRecord, getStrength, getDecayConfig, isVanished } from "../decay/DecayStore.js";

export const ICONS_SPRITE = `
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <symbol id="i-home" viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-6h5v6"/></symbol>
  <symbol id="i-book" viewBox="0 0 24 24"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z"/><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/></symbol>
  <symbol id="i-award" viewBox="0 0 24 24"><circle cx="12" cy="8" r="5"/><path d="m8.5 12.5-1.5 8L12 18l5 2.5-1.5-8"/></symbol>
  <symbol id="i-user" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/></symbol>
  <symbol id="i-search" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></symbol>
  <symbol id="i-sliders" viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></symbol>
  <symbol id="i-chevron" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></symbol>
  <symbol id="i-back" viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></symbol>
  <symbol id="i-close" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></symbol>
  <symbol id="i-check" viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></symbol>
  <symbol id="i-lock" viewBox="0 0 24 24"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></symbol>
  <symbol id="i-play" viewBox="0 0 24 24"><path d="M8 5.5 18.5 12 8 18.5z"/></symbol>
  <symbol id="i-volume" viewBox="0 0 24 24"><path d="M4 9.5h4l5-4v13l-5-4H4z"/><path d="M16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/></symbol>
  <symbol id="i-pencil" viewBox="0 0 24 24"><path d="m4 20 1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5z"/><path d="M13.5 7 17 10.5"/></symbol>
  <symbol id="i-gear" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M4.2 7.2l1.7 1M18.1 15.8l1.7 1M3 12h2M19 12h2M4.2 16.8l1.7-1M18.1 8.2l1.7-1"/></symbol>
  <symbol id="i-bell" viewBox="0 0 24 24"><path d="M18 9a6 6 0 0 0-12 0c0 5-2 6-2 6h16s-2-1-2-6"/><path d="M10 19a2 2 0 0 0 4 0"/></symbol>
  <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></symbol>
  <symbol id="i-zap" viewBox="0 0 24 24"><path d="M13 2 5 13h6l-1 9 9-11h-6z"/></symbol>
  <symbol id="i-refresh" viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.2 6.3"/><path d="M20 4v7h-7"/></symbol>
  <symbol id="i-inbox" viewBox="0 0 24 24"><path d="M4 13 6 5h12l2 8v6H4z"/><path d="M4 13h5l1.5 2.5h3L15 13h5"/></symbol>
  <symbol id="i-alert" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5h.01"/></symbol>
  <symbol id="i-list" viewBox="0 0 24 24"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/></symbol>
  <symbol id="i-grid" viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></symbol>
  <symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></symbol>
  <symbol id="i-palette" viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 1.8-4.2A2 2 0 0 1 17 14h1a3 3 0 0 0 3-3 8 8 0 0 0-9-8z"/><circle cx="7.5" cy="11.5" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="15" cy="8" r="1"/></symbol>
</svg>`;

export function icon(name, extra = "") {
  return `<svg class="m-icon ${extra}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

export function poemKey(entry) {
  return `${entry.level}/${entry.name}`;
}

export function poemStatus(entry) {
  if (Storage.isPoemMarkedComplete(entry)) return "done";
  if (Storage.isPoemMarkedInProgress(entry)) return "inprogress";
  return "todo";
}

export function statusBadge(status) {
  if (status === "done") return `<span class="m-badge is-success">已完成</span>`;
  if (status === "inprogress") return `<span class="m-badge is-primary">学习中</span>`;
  return "";
}

export function navBar({ title = "", left = "", right = "", isSub = false }) {
  return `<header class="m-navbar${isSub ? " is-sub" : ""}">
    <div class="m-nav-left">${left}</div>
    <div class="m-nav-center"><h2 class="m-nav-title">${escapeHtml(title)}</h2></div>
    <div class="m-nav-right">${right}</div>
  </header>`;
}

export function tabBar(activeTab) {
  const tabs = [
    { id: "study", label: "学习", icon: "home" },
    { id: "library", label: "诗库", icon: "book" },
    { id: "achievements", label: "成就", icon: "award" },
    { id: "profile", label: "我的", icon: "user" }
  ];
  return `<nav class="m-tabbar" aria-label="主导航">${tabs.map(tab => `
    <button class="m-tab-item${tab.id === activeTab ? " is-active" : ""}" type="button"
      data-tab="${tab.id}" aria-current="${tab.id === activeTab ? "page" : "false"}">
      ${icon(tab.icon)}<span>${tab.label}</span>
    </button>`).join("")}</nav>`;
}

export function gradeChips(levels, selected, id) {
  return `<div class="m-chip-scroll" id="${id}" role="group" aria-label="按年级筛选">
    <button class="m-chip${selected === "all" ? " is-active" : ""}" type="button" data-grade="all">全部年级</button>
    ${levels.map(level => `<button class="m-chip${selected === level ? " is-active" : ""}"
      type="button" data-grade="${escapeHtml(level)}">${escapeHtml(level)}</button>`).join("")}
  </div>`;
}

export function statusChips(selected) {
  const items = [
    { id: "all", label: "全部" },
    { id: "inprogress", label: "学习中" },
    { id: "done", label: "已完成" }
  ];
  return `<div class="m-status-filter" data-status-group role="group" aria-label="按状态筛选">
    ${items.map(item => `<button class="m-chip m-chip-soft${selected === item.id ? " is-active" : ""}"
      type="button" data-status="${item.id}">${item.label}</button>`).join("")}
  </div>`;
}

export function xpHero(xp) {
  const next = xp.nextMin === null
    ? "已达最高等级"
    : `再得 ${Math.max(0, xp.nextMin - xp.total)} XP 升至 Lv.${xp.level + 1}`;
  return `<div class="m-hero-card">
    <div class="m-hero-top"><span class="m-hero-label">累计经验</span>
      <span class="m-hero-streak">${icon("zap", "m-icon-xs")}Lv.${xp.level} ${escapeHtml(xp.name)}</span></div>
    <div class="m-hero-number"><strong>${xp.total.toLocaleString("zh-CN")}</strong><span>XP</span></div>
    <div class="m-progress-track is-on-dark"><span style="width:${Math.round(xp.progress * 100)}%"></span></div>
    <div class="m-hero-foot"><span>${escapeHtml(next)}</span><span>${Math.round(xp.progress * 100)}%</span></div>
  </div>`;
}

export function renderHome({ levels, grade, status, query, poems, featured, featuredProgress }) {
  const xp = getXP();
  const featuredTitle = featured?.name ?? "";
  const progressLabel = featuredProgress
    ? `学习进度 · 阶段 ${featuredProgress.currentStageIndex + 1} / ${featuredProgress.stageTotal}`
    : "尚未开始";
  const progressPct = featuredProgress?.percent ?? 0;
  const rows = poems.filter(entry => entry !== featured);
  return `<div class="m-greeting-block">
      <p class="m-greeting">今天读哪一首？</p>
      <p class="m-greeting-sub">古诗背诵 · 分阶段练习</p>
    </div>
    ${xpHero(xp)}
    <div class="m-search-wrap m-field" data-search-field>
      ${icon("search", "m-icon-sm")}
      <input type="search" data-search-input placeholder="搜索诗名、作者或年级" aria-label="搜索诗篇"
        value="${escapeHtml(query)}" autocomplete="off">
    </div>
    ${gradeChips(levels, grade, "m-home-grades")}
    ${statusChips(status)}
    <div data-catalog-results>
    <div class="m-section-head"><h3>诗篇</h3><span class="m-section-meta">${poems.length} 首</span></div>
    ${featured ? `<article class="m-card m-featured" data-poem-key="${escapeHtml(poemKey(featured))}"
      data-decay-key="${escapeHtml(decayKey(featured))}" role="button" tabindex="0">
      <div class="m-featured-top"><span class="m-chip m-chip-soft">${escapeHtml(featured.level)} · ${escapeHtml(featured.type || "诗词")}</span>
        <span class="m-featured-status">${statusBadge(poemStatus(featured))}${renderDecayStrip(featured)}</span></div>
      <div class="m-featured-title"><h4>${escapeHtml(featuredTitle)}</h4>
        <span data-poem-author="${escapeHtml(poemKey(featured))}">${escapeHtml(featured.author || "")}</span></div>
      <div class="m-featured-progress">
        <div class="m-featured-progress-label"><span>${escapeHtml(progressLabel)}</span><span>${progressPct}%</span></div>
        <div class="m-progress-track"><span style="width:${progressPct}%"></span></div>
      </div>
      <div class="m-featured-foot">
        <span class="m-text-action">${poemStatus(featured) === "done" ? "复习课程" : "继续学习"} ${icon("chevron", "m-icon-xs")}</span>
        <button class="m-icon-btn is-soft" type="button" data-speak-poem="${escapeHtml(poemKey(featured))}"
          aria-label="朗读诗名">${icon("play", "m-icon-sm")}</button>
      </div>
    </article>` : ""}
    <div class="m-card m-list-group${featured ? " m-list-spaced" : ""}" data-poem-list>
      ${rows.map(entry => renderPoemRow(entry)).join("")}
    </div>
    ${poems.length === 0 ? `<div class="m-state-empty">${icon("inbox")}<p>没有找到符合条件的诗篇</p></div>` : ""}
    </div>`;
}

export function renderPoemRow(entry) {
  const s = poemStatus(entry);
  const tile = s === "done"
    ? `<span class="m-icon-tile is-success">${icon("check", "m-icon-sm")}</span>`
    : s === "inprogress"
      ? `<span class="m-icon-tile">${icon("book", "m-icon-sm")}</span>`
      : `<span class="m-icon-tile is-mute">${icon("book", "m-icon-sm")}</span>`;
  return `<button class="m-row" type="button" data-poem-key="${escapeHtml(poemKey(entry))}"
    data-decay-key="${escapeHtml(decayKey(entry))}">
    ${tile}
    <span class="m-row-main"><span class="m-row-title">${escapeHtml(entry.name)}</span>
      <span class="m-row-sub" data-poem-author="${escapeHtml(poemKey(entry))}">${escapeHtml(entry.level)} · ${escapeHtml(entry.type || "诗词")}</span></span>
    <span class="m-row-right">${statusBadge(s)}${renderDecayStrip(entry)}${icon("chevron", "m-icon-sm m-chevron")}</span>
  </button>`;
}

/** 状态标签右侧的渐变色带：长度比 = f(x)；跌破「了无痕」线显示「了无痕」。 */
function renderDecayStrip(entry) {
  if (poemStatus(entry) !== "done") return "";
  const strength = getStrength(ensureDecayRecord(entry));
  const key = escapeHtml(decayKey(entry));
  const cut = ((1 - strength) * 100).toFixed(2);
  return `
    <span class="decay-strip-track" title="记忆强度 ${Math.round(strength * 100)}%">
      <span class="decay-strip" data-decay-strip="${key}"
        style="clip-path:inset(0 ${cut}% 0 0 round 999px)"></span>
    </span>
    <span class="m-vanished" data-decay-vanished="${key}"
      ${isVanished(strength) ? "" : "hidden"}>${escapeHtml(getDecayConfig().vanishedLabel)}</span>
  `;
}

export function renderLibrary({ levels, grade, status, query, poems }) {
  return `<div class="m-greeting-block">
      <p class="m-greeting">诗库</p>
      <p class="m-greeting-sub">${poems.length} 首古诗 · 按年级浏览</p>
    </div>
    <div class="m-search-wrap m-field" data-search-field>
      ${icon("search", "m-icon-sm")}
      <input type="search" data-search-input placeholder="搜索诗名、作者或年级" aria-label="搜索诗篇"
        value="${escapeHtml(query)}" autocomplete="off">
    </div>
    ${gradeChips(levels, grade, "m-lib-grades")}
    ${statusChips(status)}
    <div data-catalog-results>
      <div class="m-card m-list-group m-lib-list" data-poem-list>
        ${poems.length ? poems.map(entry => renderPoemRow(entry)).join("")
          : `<div class="m-state-empty">${icon("inbox")}<p>没有找到符合条件的诗篇</p></div>`}
      </div>
    </div>`;
}

export const STAGE_INFO = [
  { id: "s1", name: "感知", desc: "听读诗句，熟悉全诗", icon: "volume" },
  { id: "s2", name: "理解", desc: "理解词语与诗意", icon: "book" },
  { id: "s3", name: "拼读", desc: "根据拼音辨认字形", icon: "pencil" },
  { id: "s4", name: "默写", desc: "根据提示默写诗句", icon: "pencil" }
];

export function renderStages({ poem, userState }) {
  const sections = userState.curriculum.sections;
  const doneStages = sections.filter(({ id }) => userState.sections[id]?.allCompleted).length;
  const verses = poem.couplets.map(couplet => `<p>${escapeHtml(couplet.join(""))}</p>`).join("");
  let current = null;
  const rows = sections.map((section, index) => {
    const meta = STAGE_INFO.find(item => item.id === section.id) ?? {
      id: section.id, name: section.name, desc: "", icon: "book"
    };
    const name = section.name || meta.name;
    const progress = userState.sections[section.id];
    const lessons = progress.lessons;
    const done = lessons.filter(item => item.completed).length;
    const complete = progress.allCompleted;
    // 解锁规则与原站 SectionUnlocker 一致：第一阶段默认开放，其余需上一阶段全部完成
    const unlocked = index === 0 || userState.sections[sections[index - 1].id].allCompleted;
    const active = unlocked && !complete;
    if (active && !current) current = { index, id: section.id, name, lessonIndex: lessons.findIndex(l => !l.completed) };
    const status = complete ? "已完成" : active ? "进行中" : "未解锁";
    const badgeClass = complete ? "is-success" : active ? "is-primary" : "is-mute";
    const tileClass = complete ? "is-success" : unlocked ? "" : "is-mute";
    const tileIcon = complete ? "check" : unlocked ? meta.icon : "lock";
    const sub = complete ? `${lessons.length} / ${lessons.length} 课 · 已完成`
      : unlocked ? `${meta.desc} · ${done} / ${lessons.length} 课` : meta.desc;
    return `<button class="m-row" type="button" data-stage="${section.id}" ${unlocked ? "" : "disabled"}
      ${active ? 'style="background:var(--primary-soft)"' : ""}>
      <span class="m-icon-tile ${tileClass}">${icon(tileIcon, "m-icon-sm")}</span>
      <span class="m-row-main"><span class="m-row-title">${escapeHtml(name)}
        <span class="m-badge ${badgeClass}">${status}</span></span>
        <span class="m-row-sub">${escapeHtml(sub)}</span></span>
      <span class="m-row-right">${unlocked ? icon("chevron", `m-icon-sm m-chevron${active ? " is-primary" : ""}`) : ""}</span>
    </button>`;
  }).join("");

  const cta = current
    ? `继续学习 · ${escapeHtml(current.name)}`
    : doneStages === sections.length ? "复习全诗" : "查看阶段";
  const targetStage = current?.id ?? sections[0].id;

  return `<div class="m-card m-poem-hero">
      <h2>${escapeHtml(poem.title)}</h2>
      <p class="m-poem-author">${icon("volume", "m-icon-xs")}${escapeHtml(poem.author.join(" · "))}</p>
      <div class="m-poem-verses">${verses}</div>
      <div class="m-poem-audio"><button class="m-icon-btn is-soft" type="button" data-speak-poem="current"
        aria-label="朗读全诗">${icon("play")}</button></div>
      <div class="m-stage-progress"><span>全诗进度 ${doneStages} / ${sections.length} 阶段</span>
        <div class="m-progress-track"><span style="width:${Math.round((doneStages / sections.length) * 100)}%"></span></div></div>
    </div>
    <div class="m-section-head"><h3>学习阶段</h3><span class="m-section-meta">按序解锁</span></div>
    <div class="m-card m-list-group">${rows}</div>
    <div data-stage-cta data-stage-id="${targetStage}" data-stage-name="${escapeHtml(current?.name || "")}"
      data-all-done="${doneStages === sections.length}" data-lesson-index="${current?.lessonIndex ?? 0}"></div>`;
}

export function renderLessons({ section, sectionIndex, userState }) {
  const progress = userState.sections[section.id];
  const lessons = userState.curriculum.sectionLessons[section.id];
  const done = progress.lessons.filter(item => item.completed).length;
  const pct = Math.round((done / lessons.length) * 100);
  let nextIndex = lessons.findIndex((_, index) => !progress.lessons[index].completed);
  if (nextIndex < 0) nextIndex = 0;

  const rows = lessons.map((lesson, index) => {
    const item = progress.lessons[index];
    const unlocked = item.completed || index === 0 || progress.lessons[index - 1].completed;
    const isCurrent = unlocked && !item.completed;
    const tile = item.completed
      ? `<span class="m-lesson-num is-done">${icon("check", "m-icon-sm")}</span>`
      : unlocked
        ? `<span class="m-lesson-num">${index + 1}</span>`
        : `<span class="m-lesson-num is-lock">${icon("lock", "m-icon-sm")}</span>`;
    const status = item.completed
      ? `<span class="m-badge is-success">已完成</span>`
      : isCurrent ? `<span class="m-badge is-primary">进行中</span>` : "";
    const count = Array.isArray(lesson) ? lesson.length : (lesson.questions?.length ?? 0);
    const sub = item.completed ? `${count} 道题 · 已完成`
      : isCurrent ? `${count} 道题 · 答错可即时重试` : "完成上一课解锁";
    return `<button class="m-row m-card m-lesson-row${isCurrent ? " is-current" : ""}" type="button"
      data-lesson="${index}" ${unlocked ? "" : "disabled"} ${isCurrent ? 'aria-current="step"' : ""}>
      ${tile}
      <span class="m-row-main"><span class="m-row-title">第 ${index + 1} 课 · ${escapeHtml(lessonTitle(lesson, index))}</span>
        <span class="m-row-sub">${escapeHtml(sub)}</span></span>
      <span class="m-row-right">${status}${!item.completed && unlocked ? icon("chevron", "m-icon-sm m-chevron") : ""}</span>
    </button>`;
  }).join("");

  return `<div class="m-card m-stage-banner">
      <h2>阶段 ${sectionIndex + 1} · ${escapeHtml(section.name)}</h2>
      <p>完成课程解锁下一课</p>
      <div class="m-featured-progress-label"><span>已完成 ${done} / ${lessons.length} 课</span><span>${pct}%</span></div>
      <div class="m-progress-track"><span style="width:${pct}%"></span></div>
    </div>
    <div class="m-section-head"><h3>课程</h3><span class="m-section-meta">约 3 分钟 / 课</span></div>
    <div class="m-lesson-list">${rows}</div>
    <div class="m-note-card"><strong>练习说明</strong>
      <p>选择题、填字与朗读按顺序进行；每完成一课可获得 10 XP，完成整个阶段额外 +20 XP。</p>
    </div>
    <div data-lesson-cta data-lesson-index="${nextIndex}" data-completed="${progress.lessons[nextIndex].completed}"></div>`;
}

function lessonTitle(lesson) {
  if (typeof lesson?.title === "string" && lesson.title) return lesson.title;
  if (Array.isArray(lesson?.questions) && lesson.questions.length) {
    return {
      read: "跟读诗句",
      option: "选词义",
      order: "诗句排序",
      spell: "默写填空"
    }[lesson.questions[0].type] ?? "综合练习";
  }
  return "练习";
}

export function renderQuizFrame({ typeLabel, index, total }) {
  return `<div class="m-quiz-meta"><span class="m-chip m-chip-soft">${escapeHtml(typeLabel)}</span>
      <span class="m-section-meta">第 ${index} 题</span></div>
    <div class="m-verse-slot"></div>
    <div class="m-question-area"></div>`;
}

export function achievementsBadges(xp, completedPoems, completedLessons) {
  return [
    { icon: "zap", title: "初入诗门", desc: "完成第一道练习", unlocked: completedLessons > 0 || xp.total > 0 },
    { icon: "award", title: "初露锋芒", desc: "累计获得 60 XP", unlocked: xp.total >= 60 },
    { icon: "book", title: "熟读成诵", desc: "累计获得 180 XP", unlocked: xp.total >= 180 },
    { icon: "check", title: "小有积累", desc: "完成 1 首古诗", unlocked: completedPoems >= 1 },
    { icon: "grid", title: "诗海泛舟", desc: "完成 3 首古诗", unlocked: completedPoems >= 3 },
    { icon: "award", title: "背诗达人", desc: "累计获得 800 XP", unlocked: xp.total >= 800 }
  ];
}

export function renderAchievements({ xp, completedPoems, completedLessons }) {
  const badges = achievementsBadges(xp, completedPoems, completedLessons);
  const unlocked = badges.filter(item => item.unlocked).length;
  return `<div class="m-greeting-block"><p class="m-greeting">成就</p>
      <p class="m-greeting-sub">学习足迹与徽章</p></div>
    ${xpHero(xp)}
    <div class="m-card m-stats-card">
      <div class="m-stat"><strong>${completedPoems}</strong><span>完成诗篇</span></div>
      <div class="m-stat"><strong>${xp.total}</strong><span>累计 XP</span></div>
      <div class="m-stat"><strong>${unlocked}</strong><span>解锁徽章</span></div>
    </div>
    <div class="m-section-head"><h3>成就徽章</h3><span class="m-section-meta">${unlocked} / ${badges.length}</span></div>
    <div class="m-badge-grid">${badges.map(item => `
      <div class="m-badge-card${item.unlocked ? " is-unlocked" : ""}">
        <span class="m-badge-icon${item.unlocked ? "" : " is-mute"}">${icon(item.unlocked ? item.icon : "lock")}</span>
        <strong>${escapeHtml(item.title)}</strong>
        <span class="m-row-sub">${escapeHtml(item.desc)}</span>
      </div>`).join("")}</div>`;
}

export function renderProfile({ xp, completedPoems, completedLessons, settings }) {
  const session = getSession();
  const isUser = session?.type === "user";
  const name = isUser ? (session.displayName || session.username) : "游客";
  const next = xp.nextMin === null
    ? "已达最高等级"
    : `距 Lv.${xp.level + 1} 还差 ${Math.max(0, xp.nextMin - xp.total)} XP`;
  return `<div class="m-profile-head" data-account-open role="button" tabindex="0">
      <span class="m-avatar">${escapeHtml([...name][0]?.toUpperCase() || "游")}</span>
      <div><div class="m-profile-name"><strong>${escapeHtml(name)}</strong>
        <span class="m-badge is-primary">Lv.${xp.level} ${escapeHtml(xp.name)}</span></div>
        <p class="m-profile-sub">已完成 ${completedPoems} 首诗 · ${escapeHtml(next)}</p></div>
    </div>
    <div class="m-card m-stats-card">
      <div class="m-stat"><strong>${completedPoems}</strong><span>完成诗篇</span></div>
      <div class="m-stat"><strong>${xp.total}</strong><span>累计 XP</span></div>
      <div class="m-stat"><strong>${completedLessons}</strong><span>完成课程</span></div>
    </div>
    <div class="m-quick-grid">
      <button class="m-quick-item" type="button" data-quick="list"><span class="m-quick-icon">${icon("book")}</span><span>我的诗单</span></button>
      <button class="m-quick-item" type="button" data-quick="mistakes"><span class="m-quick-icon is-warning">${icon("list")}</span><span>错题本</span></button>
      <button class="m-quick-item" type="button" data-quick="history"><span class="m-quick-icon is-success">${icon("clock")}</span><span>学习记录</span></button>
      <button class="m-quick-item" type="button" data-quick="achievements"><span class="m-quick-icon is-mute">${icon("award")}</span><span>成就徽章</span></button>
    </div>
    <div class="m-section-head"><h3>学习设置</h3></div>
    <div class="m-card m-list-group">
      <div class="m-row"><span class="m-menu-icon">${icon("bell", "m-icon-sm")}</span>
        <span class="m-row-main"><span class="m-row-title">每日提醒</span><span class="m-row-sub">20:00 提醒背诗</span></span>
        <button class="m-switch${settings.reminder ? " is-on" : ""}" type="button" role="switch"
          aria-checked="${settings.reminder}" data-setting="reminder" aria-label="每日提醒"></button></div>
      <div class="m-row"><span class="m-menu-icon">${icon("volume", "m-icon-sm")}</span>
        <span class="m-row-main"><span class="m-row-title">朗读自动播放</span></span>
        <button class="m-switch${settings.autoplay ? " is-on" : ""}" type="button" role="switch"
          aria-checked="${settings.autoplay}" data-setting="autoplay" aria-label="朗读自动播放"></button></div>
      <div class="m-row"><span class="m-menu-icon">${icon("zap", "m-icon-sm")}</span>
        <span class="m-row-main"><span class="m-row-title">答题音效</span></span>
        <button class="m-switch${settings.sound ? " is-on" : ""}" type="button" role="switch"
          aria-checked="${settings.sound}" data-setting="sound" aria-label="答题音效"></button></div>
      <button class="m-row" type="button" data-open-theme><span class="m-menu-icon">${icon("palette", "m-icon-sm")}</span>
        <span class="m-row-main"><span class="m-row-title">主题配色</span></span>
        <span class="m-row-right"><span class="m-badge is-mute">${THEME_LABELS[settings.theme] || "品牌朱砂"}</span>
          ${icon("chevron", "m-icon-sm m-chevron")}</span></button>
      <button class="m-row" type="button" data-account-open><span class="m-menu-icon is-mute">${icon("user", "m-icon-sm")}</span>
        <span class="m-row-main"><span class="m-row-title">${isUser ? "切换账号" : "登录 / 注册"}</span>
          <span class="m-row-sub">学习进度按账号分别保存</span></span>
        <span class="m-row-right">${icon("chevron", "m-icon-sm m-chevron")}</span></button>
      <button class="m-row" type="button" data-open-about><span class="m-menu-icon is-mute">${icon("info", "m-icon-sm")}</span>
        <span class="m-row-main"><span class="m-row-title">关于背邻国</span></span>
        <span class="m-row-right"><span class="m-badge is-mute">1.0.0</span>
          ${icon("chevron", "m-icon-sm m-chevron")}</span></button>
    </div>`;
}

export const THEME_LABELS = {
  brand: "品牌朱砂", orange: "活力橙", green: "健康绿",
  blue: "默认蓝", purple: "科技紫", finance: "金融蓝"
};

export function renderMistakes(items) {
  if (!items.length) {
    return `<div class="m-state-empty m-state-padded">${icon("inbox")}
      <p>暂无错题记录</p><button class="m-btn m-btn-secondary" type="button" data-tab-jump="study">去练习</button></div>`;
  }
  return `<div class="m-card m-list-group">${items.map(item => `
    <div class="m-row"><span class="m-icon-tile is-warning">${icon("alert", "m-icon-sm")}</span>
      <span class="m-row-main"><span class="m-row-title">${escapeHtml(item.poemName)} · ${escapeHtml(item.typeLabel)}</span>
        <span class="m-row-sub">${escapeHtml(item.prompt || item.content || "错题待复习")}</span></span>
      <span class="m-row-right"><button class="m-chip m-chip-soft" type="button" data-review-poem="${escapeHtml(poemKey(item.poemEntry))}">复习</button></span>
    </div>`).join("")}</div>`;
}

export function renderHistory(items) {
  if (!items.length) {
    return `<div class="m-state-empty m-state-padded">${icon("clock")}<p>还没有学习记录，先选一首诗开始吧</p>
      <button class="m-btn m-btn-secondary" type="button" data-tab-jump="study">去学习</button></div>`;
  }
  return `<div class="m-card m-list-group">${items.map(item => `
    <button class="m-row" type="button" data-poem-key="${escapeHtml(poemKey(item.poemEntry))}">
      <span class="m-icon-tile ${item.complete ? "is-success" : ""}">${icon(item.complete ? "check" : "book", "m-icon-sm")}</span>
      <span class="m-row-main"><span class="m-row-title">${escapeHtml(item.poemName)}</span>
        <span class="m-row-sub">${escapeHtml(item.level)} · 已完成 ${item.doneLessons} / ${item.totalLessons} 课</span></span>
      <span class="m-row-right">${item.complete ? `<span class="m-badge is-success">已完成</span>` : ""}
        ${icon("chevron", "m-icon-sm m-chevron")}</span>
    </button>`).join("")}</div>`;
}

export function renderFinish({ gains, stageComplete, poemComplete, lessonIndex, sectionName }) {
  return `<section class="m-finish-card">
    <div class="m-finish-mark">${stageComplete ? "✦" : "✓"}</div>
    <p class="m-eyebrow">${escapeHtml(sectionName)}</p>
    <h1>${poemComplete ? "全诗完成！" : stageComplete ? "阶段全部完成！" : `第 ${lessonIndex + 1} 课完成！`}</h1>
    <p>${stageComplete ? "太棒了！下一阶段现已开放。" : "做得很好，下一课已经解锁。"}</p>
    ${gains.length
      ? `<p class="m-finish-xp">获得 ${escapeHtml(gains.join(" · "))}</p>`
      : `<p class="m-finish-xp is-repeat">复习完成，本次无新增 XP</p>`}
    <button class="m-btn m-btn-primary m-btn-block" type="button" data-finish-return>返回课程</button>
  </section>`;
}

export function renderAbout() {
  return `<div class="m-sheet-card">
    <h3>关于背邻国</h3>
    <p>古诗背诵 · 分阶段练习。共收录 ${132} 首古诗，按感知、理解、拼读、默写四个阶段循序渐进。</p>
    <p>学习进度与 XP 保存在本机浏览器；登录账号后可按账号分别保存与切换。</p>
    <p class="m-sheet-version">版本 1.0.0</p>
    <button class="m-btn m-btn-primary m-btn-block" type="button" data-close-sheet>知道了</button>
  </div>`;
}

export function renderThemeSheet(current) {
  return `<div class="m-sheet-card">
    <h3>主题配色</h3>
    <div class="m-theme-list">${Object.entries(THEME_LABELS).map(([id, label]) => `
      <button class="m-theme-option${id === current ? " is-active" : ""}" type="button" data-theme-pick="${id}">
        <span class="m-theme-dot" data-dot-theme="${id}"></span><span>${label}</span>
        ${id === current ? icon("check", "m-icon-sm") : ""}
      </button>`).join("")}</div>
    <button class="m-btn m-btn-secondary m-btn-block" type="button" data-close-sheet>完成</button>
  </div>`;
}

export function renderQuitDialog() {
  return `<div class="m-sheet-card">
    <h3>退出本课？</h3>
    <p>当前答题进度不会保存为已完成，下次可重新开始这一课。</p>
    <div class="m-sheet-actions">
      <button class="m-btn m-btn-secondary" type="button" data-quit-cancel>继续答题</button>
      <button class="m-btn m-btn-primary" type="button" data-quit-confirm>退出</button>
    </div>
  </div>`;
}
