/* Speech layer: Chinese TTS with graceful fallback to a silent timer. */
(function () {
  const Synth = {
    voice: null,
    supported: typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined',
    _token: 0,
    _current: null,
    _settles: new Set(),   // resolvers of speak() calls still waiting to settle

    pickVoice() {
      if (!this.supported) return null;
      const voices = window.speechSynthesis.getVoices() || [];
      const zh = voices.filter((v) => /zh|cmn|Chinese|中文|国语/i.test(v.lang + ' ' + v.name));
      // No Chinese voice installed -> return null and let the utterance fall back
      // to lang="zh-CN" (the engine picks its own default) instead of forcing an
      // English voice onto Chinese text.
      if (!zh.length) return null;
      const prefer = [/Xiaoxiao|Huihui|Yaoyao|Tingting|Meijia|Sinji|Female/i, /zh-CN/i];
      for (const p of prefer) {
        const hit = zh.find((v) => p.test(v.name + ' ' + v.lang) && /CN/i.test(v.lang)) || zh.find((v) => p.test(v.name + ' ' + v.lang));
        if (hit) return hit;
      }
      return zh[0] || null;
    },

    /** iOS can stay silent until the audio channel is unlocked by a gesture.
     *  We deliberately queue no silent primer: a primer that never fires
     *  `onend` blocks every real sentence behind it. The intro button's own
     *  utterance is a genuine gesture and unlocks the engine by itself. */

    init() {
      if (!this.supported) return Promise.resolve(null);
      return new Promise((resolve) => {
        let settled = false;
        const decide = () => {
          const v = this.pickVoice();
          if (v) this.voice = v;
          if (!settled || v) {
            settled = true;
            resolve(this.voice);
          }
        };
        // Chrome populates getVoices() asynchronously; keep listening until then.
        window.speechSynthesis.onvoiceschanged = decide;
        try {
          if (window.speechSynthesis.getVoices && window.speechSynthesis.getVoices().length) decide();
        } catch (e) { /* ignore */ }
        setTimeout(decide, 600);
      });
    },

    cancel() {
      this._token += 1;
      this._current = null;
      if (this.supported) {
        const s = window.speechSynthesis;
        s.cancel();
        // iOS Safari sometimes stays 'paused' after cancel() and then silently
        // drops the next utterance, so the session looks frozen. Nudge it once
        // (never in a loop — that fights a deliberate pause).
        try { if (s.paused) s.resume(); } catch (e) { /* not supported */ }
      }
      /* A pending speak() must always settle. Clearing the gap timer used to
         leave its promise pending forever, which stranded the caller's loop: the
         reader pressed 上一句 while the previous reading was in its trailing gap,
         the cancelled speak() never resolved, and the whole dictation quietly
         stalled (only the repetitions spoken before the cancel were audible).
         _settles is a set, not a slot: rapid 上一句 presses can leave more than
         one reading waiting, and every one of them has to be released. */
      const waiting = this._settles;
      this._settles = new Set();
      waiting.forEach((settle) => settle(false));
      if (this._timer) { clearTimeout(this._timer); this._timer = null; }
      if (this._guard) { clearTimeout(this._guard); this._guard = null; }
    },

    rate() {
      const wpm = Number(document.documentElement.dataset.wpm || 120);
      return Math.min(2, Math.max(0.3, wpm / 120));
    },

    /**
     * Speak one line. Resolves {ok, token} when finished (or interrupted).
     * The spoken result is recorded the moment speech ends; the trailing gap is
     * only a pause, so it must not turn a successful play into a failure.
     */
    speak(text, { gap = 0, rate } = {}) {
      const token = ++this._token;
      /* Pronunciation hints live in the text (为（wéi）是). The engine is given
         the annotated form and says the syllable without reading it aloud;
         anything that shows this text without speaking (the aria label, the
         estimate) strips the hints first. */
      const spoken = window.Readings ? window.Readings.say(text).say : text;
      return new Promise((resolve) => {
        let spoke = false;   // did the utterance play (true) or error (false)?
        let settled = false;
        /* Every path out of speak() goes through here, so the promise can never
           be left pending. cancel() releases every waiter, and a late timer or
           onend then becomes a no-op. */
        const settle = (ok) => {
          if (settled) return;
          settled = true;
          this._settles.delete(settle);
          if (this._timer) { clearTimeout(this._timer); this._timer = null; }
          if (this._guard) { clearTimeout(this._guard); this._guard = null; }
          resolve({ ok, token });
        };
        this._settles.add(settle);
        const afterGap = () => {
          if (gap > 0 && token === this._token) {
            this._timer = setTimeout(() => settle(spoke), gap * 1000);
          } else {
            settle(spoke);
          }
        };
        const done = (ok) => {
          if (token !== this._token) return settle(false); // interrupted
          spoke = ok;
          if (this._guard) { clearTimeout(this._guard); this._guard = null; }
          afterGap();
        };
        if (!this.supported) {
          // silent fallback: estimate duration from text length
          const ms = Math.max(900, text.length * 300 * (120 / (Number(document.documentElement.dataset.wpm) || 120)));
          this._timer = setTimeout(() => done(true), ms);
          return;
        }
        const u = new SpeechSynthesisUtterance(spoken);
        if (this.voice) {
          try { u.voice = this.voice; } catch (e) { /* ignore unusable voice */ }
        }
        u.lang = (this.voice && this.voice.lang) || 'zh-CN';
        u.rate = rate || this.rate();
        u.pitch = 1;
        u.volume = 1;
        u.onend = () => done(true);
        u.onerror = () => done(false);
        this._current = u;
        window.speechSynthesis.speak(u);
        // Safety net: if the engine never reports back (iOS with a blocked
        // audio channel, or a stuck queue) the session must not hang. The
        // allowance is generous (~2x a slow reading) but still bounded.
        const speakMs = Math.max(3000, (text.length * 320) / (u.rate || 1) + 2500);
        this._guard = setTimeout(() => { if (token === this._token) done(true); }, speakMs);
      });
    },

    silence(seconds) {
      const token = ++this._token;
      return new Promise((resolve) => {
        this._timer = setTimeout(() => {
          this._timer = null;
          resolve({ ok: token === this._token, token });
        }, seconds * 1000);
      });
    },

    /** Speak a whole line several times with gaps; onPlay is called for each repetition. */
    async repeat(text, count, gap, onPlay) {
      const token = this._token; // stays valid across the repeated speak() calls
      for (let i = 0; i < count; i++) {
        if (token && token !== this._token) return false;
        if (onPlay) onPlay(i, count);
        const r = await this.speak(text, { gap });
        if (!r.ok) return false;
      }
      return true;
    },
  };

  window.Synth = Synth;
})();
