// ../utils/speech.js

let voicesReady = false;
let zhVoice = null;
let pendingText = null;   // 暂存点击时想读的内容
let pendingRate = 0.85;

/**
 * 加载语音列表，带轮询兜底（移动端 getVoices() 初始常为空）
 */
function loadVoices(callback) {
  if (!("speechSynthesis" in window)) return;

  const synth = window.speechSynthesis;

  const check = () => {
    const voices = synth.getVoices();
    if (voices.length > 0) {
      zhVoice =
          voices.find(v => v.lang && v.lang.toLowerCase().startsWith("zh-cn")) ||
          voices.find(v => v.lang && v.lang.toLowerCase().startsWith("zh")) ||
          null;
      voicesReady = true;
      if (callback) callback();
      return true;
    }
    return false;
  };

  if (check()) return;

  // 监听 voiceschanged
  synth.onvoiceschanged = () => {
    if (check()) synth.onvoiceschanged = null;
  };

  // 轮询兜底：每 300ms 一次，最多 10 次（3 秒）
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    if (check() || tries >= 10) {
      clearInterval(timer);
      if (tries >= 10 && !voicesReady) {
        // 3 秒后仍无语音，用默认方式兜底
        voicesReady = true;
        if (callback) callback();
      }
    }
  }, 300);
}

/**
 * 实际执行朗读
 */
function doSpeak(text, rate) {
  const synth = window.speechSynthesis;

  // 只在确实有朗读时才 cancel，避免 iOS 上 cancel+speak 连用被吞
  if (synth.speaking || synth.pending) {
    synth.cancel();
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "zh-CN";
  utterance.rate = rate;
  if (zhVoice) {
    utterance.voice = zhVoice;
  }

  if (synth.paused) synth.resume();
  synth.speak(utterance);
}

/**
 * 对外接口：必须由用户点击同步触发
 */
export function speak(text, { rate = 0.85 } = {}) {
  if (!("speechSynthesis" in window)) {
    return;
  }

  // 如果语音已就绪，直接读
  if (voicesReady) {
    doSpeak(text, rate);
    return;
  }

  // 语音未就绪：暂存文本，等加载完成后立即读
  pendingText = text;
  pendingRate = rate;
  loadVoices(() => {
    if (pendingText) {
      const t = pendingText;
      const r = pendingRate;
      pendingText = null;
      doSpeak(t, r);
    }
  });
}

export function stopSpeaking() {
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
}