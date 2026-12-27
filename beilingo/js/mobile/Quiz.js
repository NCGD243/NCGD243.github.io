/**
 * 移动端练习控制器。
 * 复用原站 Session / QuestionRenderer / Storage / XPStore，保证题库、判分、
 * 错题统计、间隔重复与 XP 发放规则和桌面端完全一致。
 */
import { Session } from "../core/Session.js";
import { Storage } from "../storage/Storage.js";
import { QuestionRenderer } from "../ui/QuestionRenderer.js";
import { awardXP } from "../xp/XPStore.js";
import { recordPoemFinish } from "../decay/DecayStore.js";
import { stripLinePunct } from "../data/poem.js";
import { escapeHtml } from "../utils/html.js";
import { renderFinish, renderQuitDialog } from "./screens.js";

const TYPE_LABELS = {
  read: "跟读诗句",
  option: "选词义",
  order: "诗句排序",
  spell: "默写填空"
};

export class MobileQuiz {
  constructor(app, userState, sectionId, lessonIndex, onExit) {
    this.app = app;
    this.user = userState;
    this.sectionId = sectionId;
    this.lessonIndex = lessonIndex;
    this.onExit = onExit;
    this.active = true;
    this.session = new Session(
      userState,
      sectionId,
      lessonIndex,
      userState.curriculum.sectionExercises[sectionId]
    );
    this.renderer = new QuestionRenderer();
  }

  render() {
    this.app.setQuizMode(true);
    this.renderNext();
  }

  renderNext() {
    if (!this.active) return;
    this.app.root.classList.remove("is-poem-open", "is-poem-manual");
    this.app.setQuizChrome(true);
    if (this.session.isFinished()) {
      this.finish();
      return;
    }
    const exercise = this.session.next();
    const count = this.session.answeredCount + 1;
    const total = Math.max(count, this.session.totalCount);
    this.app.setQuizProgress(Math.min(count - 1, total), total);
    const meta = this.app.body.querySelector("[data-quiz-meta]");
    if (meta) {
      meta.innerHTML = `<span class="m-chip m-chip-soft">${escapeHtml(TYPE_LABELS[exercise.type] || "练习")}</span>
        <span class="m-section-meta">第 ${count} 题</span>`;
    }
    const verseSlot = this.app.body.querySelector("[data-quiz-verse]");
    if (verseSlot) verseSlot.innerHTML = this.renderVerse(exercise);

    const area = this.app.body.querySelector("[data-quiz-area]");
    if (!area) return;
    this.renderer.render(area, exercise, correct => {
      if (!this.active) return;
      this.session.answer(correct);
      Storage.save(this.user);
      this.renderNext();
    }, this.session.queue.length === 0, this.user, this.user.poemEntry);
  }

  renderVerse(exercise) {
    const showVerse = this.app.settings.showVerse;
    const indices = exercise.highlightLineIndices ?? [];
    const lines = this.app.poem.couplets.flat();
    const parts = [];
    if (exercise.showPinyin && exercise.pinyin) {
      parts.push(`<span class="m-pinyin-line">${escapeHtml(exercise.pinyin)}</span>`);
    }
    if (showVerse && indices.length && lines[indices[0]]) {
      const line = lines[indices[0]];
      const content = stripLinePunct(exercise.content || "");
      let html = escapeHtml(line);
      if (content && content !== "【空】" && line.includes(content)) {
        html = html.replace(escapeHtml(content), `<em>${escapeHtml(content)}</em>`);
      } else {
        html = `<em>${escapeHtml(line)}</em>`;
      }
      parts.push(`<div class="m-card m-verse-highlight">${html}</div>`);
    }
    return parts.join("");
  }

  askQuit() {
    if (!this.active) return;
    this.app.showSheet(renderQuitDialog(), sheet => {
      sheet.querySelector("[data-quit-cancel]").addEventListener("click", () => this.app.closeSheet());
      sheet.querySelector("[data-quit-confirm]").addEventListener("click", () => {
        this.active = false;
        this.app.closeSheet();
        this.onExit();
      });
    });
  }

  togglePoem() {
    this.app.root.classList.toggle("is-poem-manual");
    this.app.root.classList.add("is-poem-open");
  }

  closePoem() {
    this.app.root.classList.remove("is-poem-open", "is-poem-manual");
  }

  finish() {
    this.active = false;
    this.app.root.classList.remove("is-poem-open", "is-poem-manual");
    this.app.setQuizMode(false);
    const section = this.user.sections[this.sectionId];
    const poemId = this.user.poemId;
    section.markLessonComplete(this.lessonIndex);
    Storage.save(this.user);
    const stageComplete = section.allCompleted;
    const poemComplete = this.user.curriculum.sections.every(({ id }) =>
      this.user.sections[id]?.allCompleted === true
    );

    // 与 LessonView.finish() 保持一致：首次背完开始计时，复习完成回满彩条。
    recordPoemFinish(this.user.poemEntry, poemComplete);

    // 与 LessonView.finish() 使用相同的 XP 唯一标识，桌面/移动端切换不会重复发放
    const gains = [];
    const lessonXP = awardXP("lesson", `${poemId}:${this.sectionId}:${this.lessonIndex}`);
    if (lessonXP) gains.push(`本课 +${lessonXP} XP`);
    if (stageComplete) {
      const sectionXP = awardXP("section", `${poemId}:${this.sectionId}`);
      if (sectionXP) gains.push(`阶段 +${sectionXP} XP`);
    }
    if (poemComplete) {
      const poemXP = awardXP("poem", poemId);
      if (poemXP) gains.push(`全诗 +${poemXP} XP`);
    }

    const stageName = this.user.curriculum.sections.find(item => item.id === this.sectionId)?.name ?? "";
    this.app.renderFinish(renderFinish({
      gains,
      stageComplete,
      poemComplete,
      lessonIndex: this.lessonIndex,
      sectionName: stageName
    }), () => this.onExit());
  }
}
