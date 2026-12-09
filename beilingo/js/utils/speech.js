// ../utils/speech.js

let voicesReady = null;
let selectedZhVoice = null;
let lastUserGestureAt = 0;

// 记录最近一次用户手势时间，用于判断是否在“手势窗口”内
["pointerdown", "touchstart", "mousedown", "keydown"].forEach(type => {
  window.addEventListener(type, () => { lastUserGestureAt = Date.now(); }, { passive: true, capture: true });
});

function ensureVoicesLoaded() {
  if (voicesReady) return voicesReady;
  const synth = window.speechSynthesis;
  voicesReady = new Promise(resolve => {
    const pick = () => {
      const voices = synth.getVoices();
      if (voices.length === 0) return false;
      selectedZhVoice =
          voices.find(v => v.lang && v.lang.toLowerCase().startsWith("zh-cn")) ||
          voices.find(v => v.lang && v.lang.toLowerCase().startsWith("zh")) ||
          null;
      return true;
    };
    if (pick()) { resolve(); return; }
    const onChange = () => {
      if (pick()) { synth.removeEventListener("voiceschanged", onChange); resolve(); }
    };
    synth.addEventListener("voiceschanged", onChange);
    window.setTimeout(() => {
      synth.removeEventListener("voiceschanged", onChange);
      pick();
      resolve();
    }, 1500);
  });
  return voicesReady;
}

export function speak(text, { rate = 0.85 } = {}) {
  if (!("speechSynthesis" in window)) return;

  const synth = window.speechSynthesis;

  const doSpeak = () => {
    if (synth.speaking || synth.pending) synth.cancel();

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.rate = rate;
    if (selectedZhVoice) utterance.voice = selectedZhVoice;

    if (synth.paused) synth.resume();
    synth.speak(utterance);
  };

  if (synth.getVoices().length === 0) {
    ensureVoicesLoaded().then(doSpeak);
  } else {
    doSpeak();
  }
}

export function stopSpeaking() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}