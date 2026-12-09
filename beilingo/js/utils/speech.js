// ../utils/speech.js

let cachedVoice = null;
let voiceLoadingPromise = null;
let trustedSessionEstablished = false;

/* ---------- Logic 1: silent pre-activation on first user gesture ---------- */
function establishTrustedSession() {
  if (trustedSessionEstablished || !("speechSynthesis" in window)) return;
  try {
    const dummy = new SpeechSynthesisUtterance(" ");
    dummy.volume = 0;
    dummy.rate = 10;
    window.speechSynthesis.speak(dummy);
    trustedSessionEstablished = true;
  } catch (e) {
    // ignore
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("touchstart", establishTrustedSession, { once: true, capture: true });
  document.addEventListener("click", establishTrustedSession, { once: true, capture: true });
  document.addEventListener("keydown", establishTrustedSession, { once: true, capture: true });
}

/* ---------- Logic 2: load voices with event + polling fallback ---------- */
function loadVoices() {
  if (voiceLoadingPromise) return voiceLoadingPromise;
  if (!("speechSynthesis" in window)) return Promise.resolve(null);

  const synth = window.speechSynthesis;

  voiceLoadingPromise = new Promise(resolve => {
    const tryGet = () => {
      const voices = synth.getVoices();
      if (voices.length === 0) return false;
      cachedVoice =
          voices.find(v => v.lang && v.lang.toLowerCase().startsWith("zh-cn")) ||
          voices.find(v => v.lang && v.lang.toLowerCase().startsWith("zh")) ||
          null;
      return true;
    };

    if (tryGet()) {
      resolve(cachedVoice);
      return;
    }

    const onChange = () => {
      if (tryGet()) {
        synth.removeEventListener("voiceschanged", onChange);
        resolve(cachedVoice);
      }
    };
    synth.addEventListener("voiceschanged", onChange);

    let tries = 0;
    const timer = window.setInterval(() => {
      tries++;
      if (tryGet() || tries >= 8) {
        window.clearInterval(timer);
        synth.removeEventListener("voiceschanged", onChange);
        resolve(cachedVoice);
      }
    }, 500);
  });

  return voiceLoadingPromise;
}

/* ---------- Logic 3 + 4: safe speak with lang fallback ---------- */
function doActualSpeak(text, rate) {
  const synth = window.speechSynthesis;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "zh-CN";       // Android fallback
  utterance.rate = rate;
  if (cachedVoice) {
    utterance.voice = cachedVoice; // may be ignored on Android Chrome
  }
  if (synth.paused) synth.resume();
  synth.speak(utterance);
}

function safeSpeak(text, rate) {
  const synth = window.speechSynthesis;

  const start = () => {
    if (synth.speaking || synth.pending) {
      synth.cancel();
      // move speak out of cancel's synchronous stack
      window.setTimeout(() => doActualSpeak(text, rate), 0);
    } else {
      doActualSpeak(text, rate);
    }
  };

  if (synth.getVoices().length === 0) {
    loadVoices().then(start);
  } else {
    start();
  }
}

/* ---------- Public API ---------- */
export function speak(text, { rate = 0.85 } = {}) {
  if (!("speechSynthesis" in window)) {
    window.alert("当前浏览器不支持语音朗读。");
    return;
  }
  safeSpeak(text, rate);
}

export function stopSpeaking() {
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
}