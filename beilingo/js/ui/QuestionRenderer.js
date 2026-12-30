import { speak, stopSpeaking } from "../utils/speech.js";
import { AUTO_PLAY_DELAY_MS, POEM_BLOCK_MOVE_DURATION_MS } from "../config.js";
import { getCharactersByInitial, getCharacterSea } from "../data/characterLibrary.js";
import { poemAudioUrl, stripLinePunct } from "../data/poem.js";
import { escapeHtml } from "../utils/html.js";
import { shuffle } from "../utils/shuffle.js";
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
 */
export async function playLine(poemEntry, lineIndex, text, options = {}) {
  const { auto = false } = options;
  stopActiveLineAudio();
  if (!text) return;

  const token = Symbol("line-audio");
  activeLineToken = token;

  // 整句预录音频：一句一个文件，最自然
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
          `整句音频不可用，改用浏览器朗读：${poemEntry.name}/${lineIndex}`,
          error
      );
    }
  }

  // 降级：浏览器自带朗读
  if (activeLineToken === token) activeLineToken = null;
  pendingAutoPlay = null;
  speak(text);
}

function playWholeLine(url, token) {
  return new Promise((resolve, reject) => {
    const audio = new Audio(url);
    audio.preload = "auto";
    activeLineAudio = audio;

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

function stopActiveLineAudio() {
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
    this.detachInitialHighlight?.();
    this.detachInitialHighlight = null;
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
          question.querySelector(".answer-button:not(:disabled)");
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
      console.warn(
          `Pinyin count ${syllables.length} does not match line length ${characters.length} ` +
          `for ${exercise.id} (${exercise.line}); aligning for display.`
      );
      syllables = characters.map((_, index) => syllables[index] ?? "");
    }
    const lineIndex = exercise.audioIndex;
    const playCurrentLine = options => playLine(poemEntry, lineIndex, exercise.line, options);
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
    container.querySelector(".play-button").addEventListener("click", () => playCurrentLine({ auto: false }));
    container.querySelector(".answer-button").addEventListener("click", () => onAnswer(true));
    window.setTimeout(() => {
      if (container.isConnected === false) return;
      playCurrentLine({ auto: true });
    }, AUTO_PLAY_DELAY_MS);
  }

  renderOption(container, exercise, onAnswer) {
    const choices = shuffle(exercise.options.map((option, index) => ({ option, index })));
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
    const expectedLines = exercise.lines.map(stripLinePunct);
    const blocks = shuffle(exercise.lines.map((line, index) => ({ line, index })));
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

    const firstEmptyTarget = () => targets.find(target => !target.querySelector(".poem-order-block"));

    const placeBlock = (target, block) => {
      if (submitted || !target || target.querySelector(".poem-order-block")) return;
      const startRect = block.getBoundingClientRect();
      target.replaceChildren(block);
      target.classList.add("is-filled");
      animateMove(block, startRect);
      updateSubmit();
    };

    bank.addEventListener("click", event => {
      const block = event.target.closest(".poem-order-block");
      if (!block || submitted) return;
      const target = firstEmptyTarget();
      if (target) placeBlock(target, block);
    });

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
      const correct = targets.every((target, index) => {
        const placedLine = target.querySelector(".poem-order-block")?.textContent;
        return placedLine !== undefined &&
            stripLinePunct(placedLine) === expectedLines[index];
      });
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
        <p class="recite-answer" aria-live="polite" aria-label="已填写答案"></p>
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
    const initialsPromise = getCharactersByInitial().catch(error => {
      console.warn("拼音首字母表加载失败，跳过字母高亮。", error);
      return null;
    });
    let characters;
    try {
      characters = await getCharacterSea(answerCharacters.join(""));
    } catch (error) {
      sea.textContent = "字库加载失败，请刷新页面重试。";
      throw error;
    }
    if (!container.isConnected) return;
    const charactersByInitial = await initialsPromise;
    if (!container.isConnected) return;

    sea.innerHTML = characters.map((character, index) =>
        `<button class="character-tile" type="button" data-index="${index}">${escapeHtml(character)}</button>`
    ).join("");
    const selected = [];
    let activeDrag = null;
    let suppressClick = false;
    const renderSelectedAnswer = () => {
      answerDisplay.replaceChildren(...selected.map(({ character }, index) => {
        const button = document.createElement("button");
        button.className = "recite-selected-character";
        button.type = "button";
        button.dataset.index = String(index);
        button.textContent = character;
        button.setAttribute("aria-label", `${character}，拖动调整顺序，点击移除`);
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
    const removeSelectedAt = index => {
      if (!Number.isInteger(index) || !selected[index]) return;
      selected[index].tile.disabled = false;
      selected.splice(index, 1);
      renderAnswer();
    };
    answerDisplay.addEventListener("click", event => {
      if (suppressClick) return;
      removeSelectedAt(Number(event.target.dataset.index));
    });

    const clearDragVisuals = ghost => {
      answerDisplay.querySelectorAll(".recite-selected-character").forEach(character => {
        character.classList.remove("is-drag-placeholder", "is-drop-before", "is-drop-after");
      });
      (ghost || activeDrag?.ghost)?.remove();
    };

    // 幽灵块：固定定位跟随指针，不接收命中测试；原块保留在文档流里作占位符。
    const startGhost = (drag, source) => {
      const rect = source.getBoundingClientRect();
      const ghost = source.cloneNode(true);
      ghost.classList.remove("is-drop-before", "is-drop-after");
      ghost.classList.add("recite-drag-ghost");
      ghost.removeAttribute("data-index");
      ghost.removeAttribute("aria-label");
      ghost.setAttribute("aria-hidden", "true");
      ghost.tabIndex = -1;
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      ghost.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
      document.body.appendChild(ghost);
      drag.ghost = ghost;
      source.classList.add("is-drag-placeholder");
    };

    const moveGhost = (drag, event) => {
      drag.ghost.style.transform =
          `translate3d(${event.clientX - drag.offsetX}px, ${event.clientY - drag.offsetY}px, 0)`;
    };

    const updateDropHint = (event, fromIndex) => {
      answerDisplay.querySelectorAll(".recite-selected-character").forEach(character => {
        character.classList.remove("is-drop-before", "is-drop-after");
      });
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      if (!hit || !answerDisplay.contains(hit)) return;
      const target = hit.closest(".recite-selected-character");
      if (!target || target.parentElement !== answerDisplay) return;
      const index = Number(target.dataset.index);
      if (index === fromIndex) return;
      const rect = target.getBoundingClientRect();
      target.classList.add(event.clientX > rect.left + rect.width / 2
          ? "is-drop-after" : "is-drop-before");
    };

    // 返回插入下标；落在答案区外返回 null（原位复原）。
    const getDestination = (event, fromIndex) => {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      if (!hit || !answerDisplay.contains(hit)) return null;
      const target = hit.closest(".recite-selected-character");
      let destination;
      if (target && target.parentElement === answerDisplay) {
        const index = Number(target.dataset.index);
        if (!Number.isInteger(index)) return null;
        const rect = target.getBoundingClientRect();
        destination = index + Number(event.clientX > rect.left + rect.width / 2);
      } else {
        // 落在答案区空白处：按水平位置找第一个中心在指针右侧的块，否则放末尾。
        const blocks = [...answerDisplay.querySelectorAll(".recite-selected-character")];
        destination = blocks.findIndex(block => {
          const rect = block.getBoundingClientRect();
          return event.clientX < rect.left + rect.width / 2;
        });
        if (destination < 0) destination = selected.length;
      }
      if (destination > fromIndex) destination -= 1;
      return Math.max(0, Math.min(destination, selected.length - 1));
    };

    const endDragListeners = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };

    const onPointerMove = event => {
      if (!activeDrag || activeDrag.pointerId !== event.pointerId) return;
      if (!activeDrag.moved &&
          Math.hypot(event.clientX - activeDrag.startX, event.clientY - activeDrag.startY) < 5) {
        return;
      }
      if (!activeDrag.moved) {
        activeDrag.moved = true;
        const source = answerDisplay.querySelector(
            `.recite-selected-character[data-index="${activeDrag.fromIndex}"]`
        );
        if (!source) {
          endDragListeners();
          activeDrag = null;
          return;
        }
        startGhost(activeDrag, source);
      }
      moveGhost(activeDrag, event);
      updateDropHint(event, activeDrag.fromIndex);
    };

    const onPointerUp = event => {
      if (!activeDrag || activeDrag.pointerId !== event.pointerId) return;
      const drag = activeDrag;
      activeDrag = null;
      endDragListeners();
      if (!drag.moved) return;

      suppressClick = true;
      window.setTimeout(() => { suppressClick = false; }, 0);
      const destination = getDestination(event, drag.fromIndex);
      clearDragVisuals(drag.ghost);
      if (destination === null || destination === drag.fromIndex) {
        renderSelectedAnswer();
        return;
      }
      const [item] = selected.splice(drag.fromIndex, 1);
      selected.splice(destination, 0, item);
      renderAnswer();
    };

    const onPointerCancel = event => {
      if (!activeDrag || activeDrag.pointerId !== event.pointerId) return;
      const drag = activeDrag;
      activeDrag = null;
      endDragListeners();
      clearDragVisuals(drag.ghost);
    };

    answerDisplay.addEventListener("pointerdown", event => {
      const button = event.target.closest(".recite-selected-character");
      if (!button || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      const rect = button.getBoundingClientRect();
      activeDrag = {
        pointerId: event.pointerId,
        fromIndex: Number(button.dataset.index),
        startX: event.clientX,
        startY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        moved: false,
        ghost: null
      };
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
    });

    answerDisplay.addEventListener("keydown", event => {
      if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      const button = event.target.closest(".recite-selected-character");
      const fromIndex = Number(button?.dataset.index);
      if (!button || !Number.isInteger(fromIndex)) return;
      const destination = fromIndex + (event.key === "ArrowLeft" ? -1 : 1);
      if (destination < 0 || destination >= selected.length) return;
      event.preventDefault();
      [selected[fromIndex], selected[destination]] = [selected[destination], selected[fromIndex]];
      renderAnswer();
      answerDisplay.querySelector(`[data-index="${destination}"]`)?.focus();
    });

    clearButton.addEventListener("click", () => {
      selected.forEach(({ tile }) => {
        tile.disabled = false;
      });
      selected.length = 0;
      renderAnswer();
    });
    // Backspace 删除答案区最后一个字块，与点击该字块走同一移除逻辑
    const onBackspace = event => {
      if (event.key !== "Backspace" || event.ctrlKey || event.altKey || event.metaKey ||
          event.isComposing) return;
      if (!container.isConnected) {
        cleanupSpellKeys();
        return;
      }
      if (document.activeElement?.matches("input, textarea, [contenteditable]")) return;
      if (!selected.length) return;
      event.preventDefault();
      removeSelectedAt(selected.length - 1);
    };
    let detachInitialHighlight = null;
    const cleanupSpellKeys = () => {
      document.removeEventListener("keydown", onBackspace);
      detachInitialHighlight?.();
      detachInitialHighlight = null;
    };
    this.detachInitialHighlight = cleanupSpellKeys;
    document.addEventListener("keydown", onBackspace);

    submitButton.addEventListener("click", () => {
      cleanupSpellKeys();
      this.detachInitialHighlight = null;
      const correct = selected.map(({ character }) => character).join("") === answerCharacters.join("");
      sea.querySelectorAll("button").forEach(button => {
        button.disabled = true;
      });
      clearButton.disabled = true;
      submitButton.disabled = true;
      answerDisplay.replaceChildren(document.createTextNode(selected.map(({ character }) => character).join("")));
      this.showAnswerFeedback(container, correct, `正确答案：${exercise.answer}`, onAnswer);
    });
    if (charactersByInitial) {
      detachInitialHighlight = this.bindInitialHighlight(container, sea, charactersByInitial);
    }
    renderAnswer();
  }

  /** 填空题：按单个字母高亮所有拼音以该字母开头的字（i 视作 y），每次按键替换上一次高亮；
   *  高亮后按 1~9（0 表示第 10 个）把对应序号的高亮字填入答案。 */
  bindInitialHighlight(container, sea, charactersByInitial) {
    const tiles = [...sea.querySelectorAll(".character-tile")];
    const charsByLetter = new Map(
        Object.entries(charactersByInitial).map(([letter, chars]) => [letter, new Set(chars)])
    );
    let highlightedTiles = [];
    const clearHighlight = () => {
      tiles.forEach(tile => {
        tile.classList.remove("is-pinyin-initial");
        tile.removeAttribute("data-key");
      });
      highlightedTiles = [];
    };
    const onKeydown = event => {
      if (!container.isConnected) {
        cleanup();
        return;
      }
      if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      if (document.activeElement?.matches("input, textarea, [contenteditable]")) return;

      if (/^[0-9]$/.test(event.key)) {
        if (!highlightedTiles.length) return;
        const index = event.key === "0" ? 9 : Number(event.key) - 1;
        highlightedTiles[index]?.click();
        return;
      }
      if (!/^[a-z]$/i.test(event.key)) return;

      const lower = event.key.toLowerCase();
      const letter = lower === "i" ? "y" : lower;
      const matches = charsByLetter.get(letter);
      clearHighlight();
      highlightedTiles = tiles.filter(tile =>
          !tile.disabled && matches?.has(tile.textContent)
      );
      highlightedTiles.forEach((tile, index) => {
        tile.classList.add("is-pinyin-initial");
        if (index < 10) tile.dataset.key = index === 9 ? "0" : String(index + 1);
      });
    };
    const cleanup = () => {
      document.removeEventListener("keydown", onKeydown);
      clearHighlight();
    };
    document.addEventListener("keydown", onKeydown);
    return cleanup;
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
    const actionButton = container.querySelector(".answer-button");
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
}

function optionsMarkup(options) {
  return `<div class="options">${options.map(option =>
      `<button class="option-button" type="button">${escapeHtml(option)}</button>`
  ).join("")}</div>`;
}

function normalize(value) {
  return value.replace(/[，。！？、\s]/g, "");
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