import { Session } from "../core/Session.js";
import { Storage } from "../storage/Storage.js";
import { QuestionRenderer } from "./QuestionRenderer.js";
import { QuitDialog } from "./QuitDialog.js";
import { createCompletionDialog } from "./CompletionDialog.js";
import { escapeHtml } from "../utils/html.js";
import { awardXP } from "../xp/XPStore.js";
import { recordPoemFinish } from "../decay/DecayStore.js";

export class LessonView {
  constructor(root, userState, sectionId, lessonIndex, onExit) {
    this.root = root;
    this.user = userState;
    this.sectionId = sectionId;
    this.lessonIndex = lessonIndex;
    this.onExit = onExit;
    this.layout = root.closest(".learning-layout");
    if (!this.layout) throw new Error("Missing .learning-layout");
    this.session = new Session(
      userState,
      sectionId,
      lessonIndex,
      userState.curriculum.sectionExercises[sectionId]
    );
    this.renderer = new QuestionRenderer();
    this.active = true;
  }

  render() {
    this.layout.classList.add("is-poem-open");
    this.renderNext();
  }

  renderNext() {
    if (!this.active) return;
    document.body.classList.add("is-lesson");
    this.layout.classList.add("is-lesson");
    if (this.session.isFinished()) {
      this.finish();
      return;
    }
    const exercise = this.session.next();
    const count = this.session.answeredCount + 1;
    const total = Math.max(count, this.session.totalCount);
    this.root.innerHTML = `
      <section class="lesson-panel">

          <button class="close-button" type="button" aria-label="退出本课">×</button>
          <button class="poem-toggle-button" type="button" aria-label="打开诗歌面板">诗</button>

        <div class="progress-track" role="progressbar" aria-valuenow="${Math.min(count - 1, total)}"
          aria-valuemin="0" aria-valuemax="${total}">
          <span style="width:${Math.round(((count - 1) / total) * 100)}%"></span>
        </div>
        <div class="question-area"></div>
      </section>
    `;
    this.root.querySelector(".close-button").addEventListener("click", () => this.showQuitDialog());
    this.root.querySelector(".poem-toggle-button").addEventListener("click", () => {
      this.layout.classList.add("is-poem-open");
    });
    this.renderer.render(this.root.querySelector(".question-area"), exercise, correct => {
      if (!this.active) return;
      this.session.answer(correct);
      Storage.save(this.user);
      this.renderNext();
    }, this.session.queue.length === 0, this.user, this.user.poemEntry);
  }

  showQuitDialog(onAbandon = this.onExit) {
    const dialog = new QuitDialog(
      () => dialogElement.remove(),
      () => {
        this.active = false;
        this.renderer.restorePoemPanel();
        this.closePoemPanel();
        dialogElement.remove();
        onAbandon();
      }
    );
    const dialogElement = dialog.render();
    this.root.append(dialogElement);
  }

  finish() {
    this.renderer.restorePoemPanel();
    this.closePoemPanel();
    const section = this.user.sections[this.sectionId];
    const poemId = this.user.poemId;
    section.markLessonComplete(this.lessonIndex);
    Storage.save(this.user);
    this.active = false;
    const complete = section.allCompleted;
    const poemComplete = this.user.curriculum.sections.every(({ id }) =>
      this.user.sections[id]?.allCompleted === true
    );

    // 记忆衰减：首次背完开始计时；已背完的诗再做课程即视为复习，彩条回满、衰减变慢一档。
    recordPoemFinish(this.user.poemEntry, poemComplete);

    // XP 发放与展示：同一目标只奖励一次，复习不会重复获取。
    const gains = [];
    const lessonXP = awardXP("lesson", `${poemId}:${this.sectionId}:${this.lessonIndex}`);
    if (lessonXP) gains.push(`本课 +${lessonXP} XP`);
    if (complete) {
      const sectionXP = awardXP("section", `${poemId}:${this.sectionId}`);
      if (sectionXP) gains.push(`阶段 +${sectionXP} XP`);
    }
    if (poemComplete) {
      const poemXP = awardXP("poem", poemId);
      if (poemXP) gains.push(`全诗 +${poemXP} XP`);
    }

    const completionMessage = complete
      ? poemComplete ? "太棒了！这首诗的所有课程已完成。" : "太棒了！下一阶段现已开放。"
      : "做得很好，下一课已经解锁。";
    this.root.innerHTML = `
      <section class="finish-card">
        <div class="finish-mark">${complete ? "✦" : "✓"}</div>
        <p class="eyebrow">${escapeHtml(this.user.curriculum.sections.find(section =>
          section.id === this.sectionId)?.name ?? "")}</p>
        <h1>${complete ? "阶段全部完成！" : `第 ${this.lessonIndex + 1} 课完成！`}</h1>
        <p>${completionMessage}</p>
        ${gains.length
          ? `<p class="finish-xp">获得 ${escapeHtml(gains.join(" · "))}</p>`
          : `<p class="finish-xp is-repeat">复习完成，本次无新增 XP</p>`}
        <button class="primary-button return-button" type="button">返回课程</button>
      </section>
    `;
    this.root.querySelector(".return-button").addEventListener("click", this.onExit);
    if (poemComplete) {
      const dialog = createCompletionDialog(() => {
        this.root.querySelector(".return-button").focus();
      });
      this.root.append(dialog);
      dialog.querySelector(".completion-close").focus();
    }
  }

  closePoemPanel() {
    this.layout.classList.remove("is-lesson", "is-poem-open");
    document.body.classList.remove("is-lesson");
  }
}
