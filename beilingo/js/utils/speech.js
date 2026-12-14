// ../utils/speech.js
//
// 浏览器原生朗读（speechSynthesis）。现在只作为 QuestionRenderer.playLine()
// 的降级方案：优先用 js/data/src/audio/chars 下预生成的单字音频拼接整句，
// 索引缺失、某个字没有音频或播放失败时才调用这里的 speak()。
// 这样平板 / 手机上受手势栈和 TTS 引擎限制的问题就被绕开了。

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
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (callback) callback();
  };
  const timer = setInterval(() => {
    tries++;
    if (check()) {
      clearInterval(timer);
      finish();
      return;
    }
    if (tries >= 10) {
      clearInterval(timer);
      // 3 秒后仍无语音，用默认方式兜底
      voicesReady = true;
      finish();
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
 * 对外接口：必须由用户点击同步触发（作为 mp3 播放失败时的降级）
 * 若上面暂存了尚未播放的文本（语音还没加载完），直接覆盖，避免重复朗读。
 */
export function speak(text, { rate = 0.85 } = {}) {
  if (!("speechSynthesis" in window)) {
    return;
  }

  // 如果语音已就绪，直接读
  if (voicesReady) {
    pendingText = null;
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
  pendingText = null;
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
}