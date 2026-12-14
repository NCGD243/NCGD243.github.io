import { speak, stopSpeaking } from "../utils/speech.js";
import { AUTO_PLAY_DELAY_MS, POEM_BLOCK_MOVE_DURATION_MS } from "../config.js";
import { getCharacterSea } from "../data/characterLibrary.js";
import { resolveCharAudio, poemAudioUrl } from "../data/poem.js";

const correctAnswerAudio = new Audio(new URL("../data/src/soundeffects/correct.wav", import.meta.url));
const incorrectAnswerAudio = new Audio(new URL("../data/src/soundeffects/incorrect.wav", import.meta.url));

// 当前正在播放的朗读音频，切换题目时停掉，避免两句叠在一起
let activeLineAudio = null;
// 当前朗读的令牌：换题时置空，正在串行播放的音节看到令牌变了就立即停下
let activeLineToken = null;
// 被自动播放策略拦住、等待下一次用户手势补播的句子
let pendingAutoPlay = null;

function noteUserGesture() {
  const queued = pendingAutoPlay;
  if (!queued) return;
  pendingAutoPlay = null;
  queued();
}

if (typeof document !== "undefined") {
  ["pointerdown", "touchend", "click", "keydown"].forEach(type => {
    document.addEventListener(type, noteUserGesture, { capture: true, passive: true });
  });
}

/** 是否为浏览器自动播放策略拦截（不是文件坏了）。 */
function isAutoplayBlocked(error) {
  // Chrome / Safari 拦截未获得手势的自动播放时抛 NotAllowedError
  return error?.name === "NotAllowedError";
}

/**
 * 播放一句诗的朗读。
 *
 * 优先播放整句预录音频 js/data/src/audio/{诗名}/{序号}.mp3 —— 一句一个文件，
 * 由 scripts/main.py 阶段四用这句的拼音合成（多音字由拼音决定，读得准），
 * 整句一口气读完，有自然语调，不会像拼字那样一顿一顿。
 * 序号 = 该句在 s1 中第几个 read 题（exercise.json.audioIndex），从 0 开始。
 *
 * 整句音频缺失 / 解码失败时，退回用单字音频逐字拼接
 * （js/data/src/audio/chars/{声调}/{拼音}.mp3）；再失败才退回 speechSynthesis。
 *
 * @param {{level?: string, name?: string} | null} poemEntry 当前诗篇
 * @param {number | undefined} lineIndex 该句在 s1 中的序号（exercise.json.audioIndex）
 * @param {string} text 诗句原文，用于降级朗读
 * @param {{auto?: boolean, pinyin?: string}} options auto=true 表示由自动朗读触发，
 *        被策略拦截时可以挂起补播；pinyin 为该句带声调拼音（逐字对齐，用于单字降级）
 */
export async function playLine(poemEntry, lineIndex, text, options = {}) {
  const { auto = false } = options;
  stopActiveLineAudio();
  if (!text) return;

  const token = Symbol("line-audio");
  activeLineToken = token;

  // 1) 整句预录音频：一句一个文件，最自然
  if (poemEntry?.name && Number.isInteger(lineIndex)) {
    try {
      await playWholeLine(poemAudioUrl(poemEntry, lineIndex), token);
      if (activeLineToken === token) activeLineToken = null;
      pendingAutoPlay = null;
      return;
    } catch (error) {
      if (activeLineToken !== token) return;
      if (auto && isAutoplayBlocked(error)) {
        pendingAutoPlay = () => playLine(poemEntry, lineIndex, text, { ...options, auto: false });
        return;
      }
      console.warn(
        `整句音频不可用，改用单字拼接：${poemEntry.name}/${lineIndex}`,
        error
      );
    }
  }

  // 2) 单字拼接兜底
  const segments = await resolveCharAudio(text, options.pinyin);
  if (!segments) {
    speak(text);
    return;
  }

  try {
    await playSegments(segments, token);
    if (activeLineToken === token) activeLineToken = null;
    pendingAutoPlay = null;
  } catch (error) {
    if (activeLineToken === token) activeLineToken = null;

    // 自动朗读被浏览器策略拦截：这次没出声不是文件问题，等下一次用户手势再补播，
    // 不要降级成 speechSynthesis（它同样会被策略拦，还会和 mp3 抢播放）。
    if (auto && isAutoplayBlocked(error)) {
      pendingAutoPlay = () => playLine(poemEntry, lineIndex, text, { ...options, auto: false });
      return;
    }

    console.warn(`单字音频不可用，改用浏览器朗读：${poemEntry?.name ?? ""}/${lineIndex}`, error);
    speak(text);
  }
}

/**
 * 播放一个整句音频文件，播完（或被换题打断）才 resolve。
 * Audio.play() 被自动播放策略拦截时 reject NotAllowedError；文件坏了走 error 事件。
 */
function playWholeLine(url, token) {
  return new Promise((resolve, reject) => {
    const audio = new Audio(url);
    audio.preload = "auto";
    activeLineAudio = audio;

    // 换题时 stopActiveLineAudio() 会 pause 并置空 activeLineAudio；
    // 这里定时检查，被打断就立刻收尾，不让 Promise 挂住。
    const watchdog = setInterval(() => {
      if (activeLineToken !== token) finish();
    }, 100);

    function finish(error) {
      clearInterval(watchdog);
      audio.onended = null;
      audio.onerror = null;
      if (activeLineAudio === audio) activeLineAudio = null;
      if (error) reject(error);
      else resolve();
    }

    audio.onended = () => finish();
    audio.onerror = () => finish(new Error(`音频加载失败：${url}`));

    const started = audio.play();
    if (started?.catch) started.catch(error => finish(error));
  });
}

/** 句末停顿：最后一个字之后稍作停留，听感上才像一句话结束。 */
const LINE_TAIL_PAUSE_MS = 160;

/**
 * 依次播放一组单字音频。每次播放都新建 Audio 实例，串行 await，
 * 保证「床前明月光」是 5 个字依次响，不会叠在一起。
 * 换题时 stopActiveLineAudio() 会让 token 失效，这里立刻停下。
 */
async function playSegments(segments, token) {
  for (const segment of segments) {
    if (activeLineToken !== token) return;
    const audio = new Audio(segment.url);
    audio.preload = "auto";
    activeLineAudio = audio;
    try {
      await audio.play();
      await new Promise((resolve, reject) => {
        audio.addEventListener("ended", resolve, { once: true });
        audio.addEventListener("error", () => reject(new Error(`音频加载失败：${segment.url}`)), { once: true });
      });
    } finally {
      if (activeLineAudio === audio) activeLineAudio = null;
    }
  }
  if (activeLineToken === token) {
    await new Promise(resolve => setTimeout(resolve, LINE_TAIL_PAUSE_MS));
  }
}

function stopActiveLineAudio() {
  // 停掉上一句的音节，并取消仍在排队的 speechSynthesis 降级朗读
  stopSpeaking();
  pendingAutoPlay = null;
  activeLineToken = null;
  if (!activeLineAudio) return;
  activeLineAudio.pause();
  activeLineAudio = null;
}

export class QuestionRenderer {

  render(container, exercise, onAnswer, isLast = false, userState = null, poemEntry = null) {
    stopActiveLineAudio();
    this.restorePoemPanel();
    this.highlightPoemLines(exercise.highlightLineIndices);
    this.coverPoemLines(exercise.coveredLineIndices);
    console.log("Rendering exercise.json:", exercise.id, "Type:", exercise.type, "Covered:", exercise.covered, "Highlighted:", exercise.highlight);
    const content = document.createElement("section");
    content.className = "question";
    container.replaceChildren(content);
    const stat = userState?.exerciseStats?.[exercise.id];
    switch (exercise.type) {
      case "read":
        this.renderRead(content, exercise, onAnswer, isLast, poemEntry);
        break;
      case "option":
        this.renderOption(content, exercise, onAnswer);
        break;
      case "order":
        this.renderOrder(content, exercise, onAnswer);
        break;
      case "spell":
        this.renderSpell(content, exercise, onAnswer);
        break;
      default:
        throw new Error(`Unsupported exercise type: ${exercise.type}`);
    }
    if (stat?.wrongFlag) {
      const flag = document.createElement("p");
      flag.className = "mistake-badge";
      flag.textContent = "错题";
      content.prepend(flag);
    }
    document.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.isComposing || event.repeat) return;

      const question = document.querySelector(".question");
      if (!question) return;

      const activeElement = document.activeElement;
      if (activeElement?.classList.contains("play-button")) return;
      if (activeElement?.matches("input, textarea, [contenteditable]")) return;

      const action = question.querySelector(".continue-button:not(:disabled)") ??
          question.querySelector(".answer-button:not(:disabled), .order-submit:not(:disabled)");
      if (!action) return;

      event.preventDefault();
      action.click();
    });
    container.replaceChildren(content);
  }

  coverPoemLines(covered = []) {
    if (!Array.isArray(covered)) {
      throw new TypeError("Exercise covered line indexes must be an array");
    }
    const poemLines = document.querySelectorAll(".poem-panel-line");
    covered.forEach(poemLineIndex => {
      const poemLine = poemLines[poemLineIndex];
      if (!Number.isInteger(poemLineIndex) || !poemLine) {
        throw new RangeError(`Covered poem line does not exist: ${poemLineIndex}`);
      }

      const blank = document.createElement("span");
      blank.className = "poem-covered-blank";
      blank.style.minWidth = `${Array.from(poemLine.textContent).length}em`;
      blank.dataset.lineIndex = String(poemLineIndex);
      blank.setAttribute("aria-label", "诗句已隐藏");
      poemLine.replaceChildren(blank);
    });
  }

  highlightPoemLines(highlight = []) {
    if (!Array.isArray(highlight)) {
      throw new TypeError("Exercise highlight line indexes must be an array");
    }
    const poemLines = document.querySelectorAll(".poem-panel-line");
    highlight.forEach(poemLineIndex => {
      const poemLine = poemLines[poemLineIndex];
      if (!Number.isInteger(poemLineIndex) || !poemLine) {
        throw new RangeError(`Highlighted poem line does not exist: ${poemLineIndex}`);
      }
      poemLine.classList.add("is-highlighted");
    });
  }

  restorePoemPanel() {
    const poemLines = document.querySelector(".poem-lines");
    if (!poemLines?.dataset.originalMarkup) return;
    poemLines.classList.remove("poem-order-target");
    poemLines.querySelectorAll(".poem-panel-line.is-highlighted").forEach(line => {
      line.classList.remove("is-highlighted");
    });
    poemLines.innerHTML = poemLines.dataset.originalMarkup;
  }

  renderRead(container, exercise, onAnswer, isLast, poemEntry = null) {
    const characters = Array.from(exercise.line);
    let syllables = exercise.showPinyin ? exercise.pinyin.trim().split(/\s+/) : [];
    if (exercise.showPinyin && characters.length !== syllables.length) {
      // 题库偶尔给出「带逗号的 line」或音节数不齐，别让整题直接崩：
      // 对齐到字数（多则截断，少则留空），控制台留痕便于回头修数据。
      console.warn(
        `Pinyin count ${syllables.length} does not match line length ${characters.length} ` +
        `for ${exercise.id} (${exercise.line}); aligning for display.`
      );
      syllables = characters.map((_, index) => syllables[index] ?? "");
    }
    // s1 的 read 题在加载题库时被指派了 audioIndex（对应 s1 中第几个 read 题）
    const lineIndex = exercise.audioIndex;
    // pinyin 传下去：音节音频要靠它区分多音字（「重」读 chóng 还是 zhòng）
    const playCurrentLine = options => playLine(poemEntry, lineIndex, exercise.line, {
      ...options,
      pinyin: exercise.showPinyin ? exercise.pinyin : undefined,
    });
    container.innerHTML = `
      <p class="question-instruction">${escapeHtml(exercise.prompt)}</p>
      <div class="listen-character-grid" aria-label="诗句及拼音">
        ${characters.map((character, index) => `
          <span class="listen-character-cell">
            ${exercise.showPinyin ? `<span class="listen-pinyin">${escapeHtml(syllables[index])}</span>` : ""}
            <span class="tianzi-cell"><span class="tianzi-character">${escapeHtml(character)}</span></span>
          </span>
        `).join("")}
      </div>
      <button class="play-button" type="button">🔊 朗读</button>
      <button class="primary-button answer-button" type="button">${isLast ? "完成跟读" : "下一句"}</button>
    `;
    // 显式传 auto:false —— 直接把 playCurrentLine 当监听器会把事件对象当成 options
    container.querySelector(".play-button").addEventListener("click", () => playCurrentLine({ auto: false }));
    container.querySelector(".answer-button").addEventListener("click", () => onAnswer(true));
    // 桌面和平板都自动朗读：进入课程前用户已经点过选诗/选课，页面手势已存在。
    // 万一仍被自动播放策略拦住，playLine 会挂起，等下一次点击再补播，不报错。
    window.setTimeout(() => {
      // container 是 .question 元素本身，被替换掉就说明已经换题了
      if (container.isConnected === false) return;
      playCurrentLine({ auto: true });
    }, AUTO_PLAY_DELAY_MS);
  }

  renderOption(container, exercise, onAnswer) {
    const choices = shuffleItems(exercise.options.map((option, index) => ({ option, index })));
    const correctIndex = choices.findIndex(choice => choice.index === 0);
    container.innerHTML = `
      <p class="question-prompt">${escapeHtml(exercise.prompt)}</p>
      <h2>${escapeHtml(exercise.content)}</h2>
      ${optionsMarkup(choices.map(({ option }) => option))}
    `;
    this.bindOptions(container, exercise, onAnswer, correctIndex);
  }

  renderOrder(container, exercise, onAnswer) {
    if (!Array.isArray(exercise.lines) || !Array.isArray(exercise.coveredLineIndices) ||
        exercise.lines.length !== exercise.coveredLineIndices.length) {
      throw new TypeError(`Invalid poem ordering targets for ${exercise.id}`);
    }
    this.renderPoemPanelOrder(container, exercise, onAnswer);
  }

  renderPoemPanelOrder(container, exercise, onAnswer) {
    const layout = container.closest(".learning-layout");
    if (!layout) throw new Error("Missing .learning-layout");
    layout.classList.add("is-poem-open");

    const poemLines = document.querySelectorAll(".poem-panel-line");
    const targets = exercise.coveredLineIndices.map(lineIndex => {
      if (!Number.isInteger(lineIndex) || !poemLines[lineIndex]) {
        throw new RangeError(`Covered poem line does not exist: ${lineIndex}`);
      }
      const target = document.querySelector(`.poem-covered-blank[data-line-index="${lineIndex}"]`);
      if (!target) throw new Error(`Missing covered poem target for ${exercise.id}`);
      target.classList.add("is-poem-order-target");
      target.setAttribute("aria-label", "诗句排序位置");
      return target;
    });
    const blocks = shuffleItems(exercise.lines.map((line, index) => ({ line, index })));
    let submitted = false;
    container.innerHTML = `
      <div class="poem-order-block-bank" aria-label="可选诗句">
        ${blocks.map(({ line, index }) => `
          <button class="poem-order-block" type="button" data-block-index="${index}">
            ${escapeHtml(line)}
          </button>
        `).join("")}
      </div>
      <button class="primary-button answer-button" type="button" disabled>提交排序</button>
    `;

    const bank = container.querySelector(".poem-order-block-bank");
    const submitButton = container.querySelector(".answer-button");
    const updateSubmit = () => {
      submitButton.disabled = targets.some(target => !target.querySelector(".poem-order-block"));
    };

    // 阅读顺序：第一个还空着的目标格
    const firstEmptyTarget = () => targets.find(target => !target.querySelector(".poem-order-block"));

    // 把块移入目标格（保留块元素本身；虚线框仍在，块作为子元素放入）
    const placeBlock = (target, block) => {
      if (submitted || !target || target.querySelector(".poem-order-block")) return;
      const startRect = block.getBoundingClientRect();
      target.replaceChildren(block);
      block.classList.remove("is-selected");
      target.classList.add("is-filled");
      animateMove(block, startRect);
      updateSubmit();
    };

    // 点击字库块 -> 自动填入第一个空格
    bank.addEventListener("click", event => {
      const block = event.target.closest(".poem-order-block");
      if (!block || submitted) return;
      const target = firstEmptyTarget();
      if (target) placeBlock(target, block);
    });

    // 点击左侧面板：点已放入的块 -> 撤回字库
    targets.forEach(target => {
      target.addEventListener("click", event => {
        if (submitted) return;
        const placedBlock = event.target.closest(".poem-order-block");
        if (!placedBlock) return;
        const startRect = placedBlock.getBoundingClientRect();
        bank.append(placedBlock);
        target.classList.remove("is-filled");
        animateMove(placedBlock, startRect);
        updateSubmit();
      });
    });

    submitButton.addEventListener("click", () => {
      if (submitted) return;
      submitted = true;
      targets.forEach(target => {
        const block = target.querySelector(".poem-order-block");
        if (block) block.disabled = true;
      });
      bank.querySelectorAll(".poem-order-block").forEach(block => {
        block.disabled = true;
      });
      const correct = targets.every((target, index) =>
          Number(target.querySelector(".poem-order-block")?.dataset.blockIndex) === index);
      this.showAnswerFeedback(container, correct, `正确顺序：${exercise.lines.join("，")}`, onAnswer);
    });
  }

  async renderSpell(container, exercise, onAnswer) {
    if(exercise.prompt === undefined || exercise.content === undefined || exercise.answer === undefined) {
        throw new Error("Exercise is missing required properties");
    }
    const answerCharacters = Array.from(normalize(exercise.answer));
    container.innerHTML = `
      ${exercise.showPinyin ? `<p class="pinyin">${escapeHtml(exercise.pinyin)}</p>` : ""}
      <p class="question-instruction">${escapeHtml(exercise.prompt)}</p>
      <p class="question-prompt">${escapeHtml(exercise.content)}</p>
      <div class="recite-answer-row">
        <p class="recite-answer" aria-live="polite"></p>
        <button class="secondary-button recite-clear" type="button">清空</button>
      </div>
      <div class="character-sea" aria-label="可选汉字"></div>
      <button class="primary-button answer-button" type="button" disabled>提交</button>
    `;
    const sea = container.querySelector(".character-sea");
    const answerDisplay = container.querySelector(".recite-answer");
    const submitButton = container.querySelector(".answer-button");
    const clearButton = container.querySelector(".recite-clear");

    sea.textContent = "正在准备字库…";
    let characters;
    try {
      characters = await getCharacterSea(answerCharacters.join(""));
    } catch (error) {
      sea.textContent = "字库加载失败，请刷新页面重试。";
      throw error;
    }
    if (!container.isConnected) return;

    sea.innerHTML = characters.map((character, index) =>
        `<button class="character-tile" type="button" data-index="${index}">${escapeHtml(character)}</button>`
    ).join("");
    const selected = [];
    const renderSelectedAnswer = () => {
      answerDisplay.replaceChildren(...selected.map(({ character }, index) => {
        const button = document.createElement("button");
        button.className = "recite-selected-character";
        button.type = "button";
        button.dataset.index = String(index);
        button.textContent = character;
        button.setAttribute("aria-label", `${character}，点击移除`);
        return button;
      }));
    };
    const renderAnswer = () => {
      renderSelectedAnswer();
      submitButton.disabled = selected.length !== answerCharacters.length;
    };

    sea.addEventListener("click", event => {
      const tile = event.target.closest(".character-tile");
      if (!tile || tile.disabled || selected.length >= answerCharacters.length) return;
      tile.disabled = true;
      selected.push({ character: tile.textContent, tile });
      renderAnswer();
    });
    answerDisplay.addEventListener("click", event => {
      const index = Number(event.target.dataset.index);
      if (!Number.isInteger(index) || !selected[index]) return;
      selected[index].tile.disabled = false;
      selected.splice(index, 1);
      renderAnswer();
    });
    clearButton.addEventListener("click", () => {
      selected.forEach(({ tile }) => {
        tile.disabled = false;
      });
      selected.length = 0;
      renderAnswer();
    });
    submitButton.addEventListener("click", () => {
      const correct = selected.map(({ character }) => character).join("") === answerCharacters.join("");
      sea.querySelectorAll("button").forEach(button => {
        button.disabled = true;
      });
      clearButton.disabled = true;
      submitButton.disabled = true;
      answerDisplay.replaceChildren(document.createTextNode(selected.map(({ character }) => character).join("")));
      this.showAnswerFeedback(container, correct, `正确答案：${exercise.answer}`, onAnswer);
    });
    renderAnswer();
  }

  bindOptions(container, exercise, onAnswer, correctIndex) {
    if (!Array.isArray(exercise.options) || exercise.options.length === 0) {
      throw new RangeError(`Invalid options for ${exercise.id}`);
    }
    const expectedText = exercise.options[0];
    const buttons = [...container.querySelectorAll(".option-button")];
    buttons.forEach((button, index) => {
      button.addEventListener("click", () => {
        const correct = index === correctIndex;
        buttons.forEach((option, optionIndex) => {
          option.disabled = true;
          if (optionIndex === correctIndex) option.classList.add("is-correct");
          else if (optionIndex === index) option.classList.add("is-wrong");
        });
        this.showAnswerFeedback(container, correct, `正确答案：${expectedText}`, onAnswer);
      });
    });
  }

  showAnswerFeedback(container, correct, wrongMessage, onAnswer) {
    this.showFeedback(container, correct, wrongMessage);
    if (correct) {
      correctAnswerAudio.currentTime = 0;
      correctAnswerAudio.play().catch(error => {
        console.warn("无法播放答对音效。", error);
      });
      window.setTimeout(() => onAnswer(true), 650);
      return;
    }

    incorrectAnswerAudio.currentTime = 0;
    incorrectAnswerAudio.play().catch(error => {
      console.warn("无法播放答错音效。", error);
    });
    const continueButton = document.createElement("button");
    const actionButton = container.querySelector(".answer-button, .order-submit");
    continueButton.className = actionButton
      ? `${actionButton.className} continue-button`
      : "primary-button continue-button is-fallback";
    continueButton.type = "button";
    continueButton.textContent = "继续";
    continueButton.addEventListener("click", () => onAnswer(false), { once: true });
    if (actionButton) {
      actionButton.replaceWith(continueButton);
    } else {
      container.append(continueButton);
    }
  }

  showFeedback(container, correct, wrongMessage) {
    const feedback = document.createElement("p");
    feedback.className = `feedback ${correct ? "is-correct" : "is-wrong"}`;
    feedback.textContent = correct ? "✓ 正确" : `✗ ${wrongMessage}`;
    container.append(feedback);
  }

  orderItemMarkup(line, index) {
    return `<li class="order-bank-slot"><button class="order-item" type="button" data-line="${index}">
      <span class="order-text">${escapeHtml(line)}</span>
    </button></li>`;
  }
}

function optionsMarkup(options) {
  return `<div class="options">${options.map(option =>
      `<button class="option-button" type="button">${escapeHtml(option)}</button>`
  ).join("")}</div>`;
}

function normalize(value) {
  return value.replace(/[，。！？、\s]/g, "");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function shuffleItems(items) {
  for (let index = items.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [items[index], items[other]] = [items[other], items[index]];
  }
  return items;
}

function animateMove(element, startRect) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const endRect = element.getBoundingClientRect();
  element.animate([
    {
      transform: `translate(${startRect.left - endRect.left}px, ${startRect.top - endRect.top}px)`
    },
    { transform: "translate(0, 0)" }
  ], {
    duration: POEM_BLOCK_MOVE_DURATION_MS,
    easing: "ease-out"
  });
}