import { Storage } from "./storage/Storage.js";
import { loadExercises } from "./data/exercises.js";
import { POEMS, loadPoem } from "./data/poem.js";
import { HomeView } from "./ui/HomeView.js";
import { SectionView } from "./ui/SectionView.js";
import { LessonSelectView } from "./ui/LessonSelectView.js";
import { LessonView } from "./ui/LessonView.js";
import { LoginDialog } from "./ui/LoginDialog.js";
import { EditorView } from "./ui/EditorView.js";
import { loadSession, clearSession, IS_LOCAL, checkLocalServer } from "./editor/github.js";
import { escapeHtml } from "./utils/html.js";
import { startDecayUI } from "./decay/DecayUI.js";

const root = document.getElementById("app");
if (!root) throw new Error("Missing #app application root");
const layout = document.querySelector(".learning-layout");
if (!layout) throw new Error("Missing .learning-layout");
window.addEventListener("resize", () => {
  if (layout.classList.contains("is-poem-open")) {
    setPoemTitleWidth(document.querySelector(".poem-panel"));
  }
});

let currentSectionId = "s1";
let userState = null;
let activeLessonView = null;
// 编辑器登录态：null 表示未登录；localStorage 里有可用 token 时启动即自动登录
let editorSession = loadSession();
let activeEditorView = null;

function renderHome() {
  activeLessonView = null;
  activeEditorView = null;
  Storage.setLastPoemEntry(null);
  document.body.classList.remove("is-fixed-view");
  document.body.classList.remove("is-lesson", "is-editor");
  layout.classList.add("is-home");
  layout.classList.remove("is-lesson", "is-poem-open");
  new HomeView(root, renderPoemSections, {
    onEdit: openEditor,
    session: editorSession
  }).render();
}

/* ------------------------------------------------------------------ */
/* 题库编辑器                                                          */
/* ------------------------------------------------------------------ */

async function openEditor() {
  // 本地模式：直接改磁盘，不需要 Token，但要先确认 dev_server.py 在跑
  if (IS_LOCAL) {
    const status = await checkLocalServer();
    if (status.ok) {
      editorSession = {
        token: null,
        login: "local",
        name: "本地编辑",
        avatarUrl: "",
        scopes: "",
        savedAt: new Date().toISOString(),
        expiresAt: null,
        local: true
      };
      renderEditor();
      return;
    }
    window.alert(status.reason);
    return;
  }

  if (!editorSession) {
    const dialog = new LoginDialog({
      onSuccess: session => {
        editorSession = session;
        renderEditor();
      }
    }).render();
    dialog.input.focus();
    return;
  }
  renderEditor();
}

function renderEditor() {
  activeLessonView = null;
  document.body.classList.add("is-editor");
  document.body.classList.remove("is-fixed-view", "is-lesson");
  layout.classList.add("is-home");
  layout.classList.remove("is-lesson", "is-poem-open");

  const handleSessionLost = message => {
    // 本地模式没有 Token 可失效，出问题只可能是文件读写失败，别弹登录框
    if (editorSession?.local) {
      window.alert(message || "本地文件读写失败，请检查 dev_server.py 是否还在运行。");
      return;
    }
    editorSession = null;
    clearSession();
    activeEditorView?.destroy?.();
    activeEditorView = null;
    // 先卸载编辑器再渲染首页：EditorView 里可能还有 in-flight 的请求，
    // 它们回来时会调用 paint()，如果此时 DOM 已被首页接管，paint 会找不到
    // .editor-main 而再走一次 render()，把首页又盖掉。
    root.replaceChildren();
    renderHome();
    // 回到首页后再弹登录框，说明为什么被踢出来
    const dialog = new LoginDialog({
      reason: message || "登录已失效，请重新登录。",
      // 404 一般是路径/权限问题，直接把仓库设置展开
      showRepoSettings: /读不到|路径|发现|404/.test(message || ""),
      onSuccess: session => {
        editorSession = session;
        renderEditor();
      }
    }).render();
    dialog.input.focus();
  };

  activeEditorView = new EditorView(root, {
    session: editorSession,
    onExit: renderHome,
    onSessionLost: handleSessionLost
  });
  activeEditorView.render();
}

async function renderPoemSections(poemEntry, { review = false } = {}) {
  const poem = await loadPoem(poemEntry);
  const curriculum = await loadExercises(poemEntry, poem.couplets);
  userState = Storage.load(poem, curriculum, poemEntry);
  Storage.setLastPoemEntry(poemEntry);
  currentSectionId = curriculum.sections[0]?.id ?? "s1";
  document.body.classList.add("is-fixed-view");
  layout.classList.remove("is-home");
  renderPoemPanel(poem);
  if (review) {
    startReviewLesson();
  } else {
    renderSectionDashboard();
  }
}

/** 从警告小人直接进入复习：跳过阶段总览与完成弹窗，直接开始一课练习。 */
function startReviewLesson() {
  activeLessonView = new LessonView(root, userState, currentSectionId, 0, () => {
    activeLessonView = null;
    renderLessons();
  });
  activeLessonView.render();
}

function renderSectionDashboard() {
  new SectionView(root, userState, sectionId => {
    currentSectionId = sectionId;
    renderLessons();
  }, renderHome).render();
}

function renderLessons() {
  new LessonSelectView(root, userState, currentSectionId, lessonIndex => {
    activeLessonView = new LessonView(root, userState, currentSectionId, lessonIndex, () => {
      activeLessonView = null;
      renderLessons();
    });
    activeLessonView.render();
  }, renderSectionDashboard, sectionId => {
    currentSectionId = sectionId;
    renderLessons();
  }).render();
}

function renderPoemPanel(poem) {
  const poemPanel = document.querySelector(".poem-panel");
  if (!poemPanel) throw new Error("Missing .poem-panel");
  let poemLineIndex = 0;
  poemPanel.innerHTML = `
    <button class="text-button poem-home-button" type="button">← 返回选诗</button>
    <button class="poem-panel-close" type="button" aria-label="关闭诗歌面板">×</button>
    <div class="poem-panel-content">
      <p class="eyebrow">本课诗篇</p>
      <h2 id="poem-panel-title">${escapeHtml(poem.title)}</h2>
      <p class="poem-panel-author">${poem.author.map(escapeHtml).join(" · ")}</p>
      <ol class="poem-lines">
        ${poem.couplets.map(couplet => `
          <li>
            ${couplet.map(line =>
              renderPoemLine(line, poemLineIndex++)
            ).join("")}
          </li>
        `).join("")}
      </ol>
    </div>
  `;
  const poemLinesElement = poemPanel.querySelector(".poem-lines");
  poemLinesElement.dataset.originalMarkup = poemLinesElement.innerHTML;
  setPoemTitleWidth(poemPanel);
  poemPanel.querySelector(".poem-panel-close").addEventListener("click", () => {
    layout.classList.remove("is-poem-open");
  });
  poemPanel.querySelector(".poem-home-button").addEventListener("click", () => {
    if (activeLessonView?.active) {
      activeLessonView.showQuitDialog(renderHome);
      return;
    }
    renderHome();
  });
}

function setPoemTitleWidth(poemPanel) {
  if (!poemPanel) return;
  const poemTitle = poemPanel.querySelector("#poem-panel-title");
  if (!poemTitle) return;
  const widestCouplet = [...poemPanel.querySelectorAll(".poem-lines li")]
    .reduce((widest, couplet) => {
      const range = document.createRange();
      range.selectNodeContents(couplet);
      return Math.max(widest, range.getBoundingClientRect().width);
    }, 0);
  if (widestCouplet > 0) {
    poemTitle.style.maxWidth = `${Math.ceil(widestCouplet)}px`;
  }
}

if (new URLSearchParams(window.location.search).get("edit") === "1") {
  openEditor();
} else {
  const lastPoem = Storage.getLastPoemEntry();
  const lastEntry = lastPoem &&
      POEMS.find(entry => entry.level === lastPoem.level && entry.name === lastPoem.name);
  if (lastEntry) {
    renderPoemSections(lastEntry).catch(error => {
      console.warn("恢复上次学习的诗失败，返回首页。", error);
      renderHome();
    });
  } else {
    renderHome();
  }
}
startDecayUI({ onReview: poemEntry => renderPoemSections(poemEntry, { review: true }) });

// poem.json 里每句都带标点（"床前明月光，"）。标点单独渲染但放在高亮 span 里面，
// 这样高亮/遮罩时标点跟着诗句一起变色，不会留在外面突兀地露出来。
function renderPoemLine(line, lineIndex) {
  const [, text, punct] = /^(.*?)([。！？；!?;，,、：:…—]*)$/s.exec(String(line));
  return `<span class="poem-panel-line" data-line-index="${lineIndex}">${
    escapeHtml(text)}${punct ? `<span class="poem-panel-punct">${escapeHtml(punct)}</span>` : ""
  }</span>`;
}
