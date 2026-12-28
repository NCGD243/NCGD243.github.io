/* Data + state layer */
(function () {
  const State = {
    grade: 4,
    volume: '上',
    books: [],
    book: null,
    articles: [],
    article: null,
    settings: {
      wpm: 120,
      minCount: 1,
      factor: 0.15,
      gap: 1.5,
      perRow: 8,
      sentPerSeg: 1,
      charsPerSeg: 30,
      mode: 'auto',
    },
    running: false,
  };

  const SETTINGS_KEY = 'dictation.settings.v1';
  const PROGRESS_KEY = 'dictation.progress.v1';

  /* One source of truth for every setting's legal range.
     The range slider AND the number box both derive from these, so they can
     never disagree about what is allowed -- a typed value is clamped here,
     before it ever reaches State.settings. */
  const LIMITS = {
    wpm:      { min: 60, max: 240, step: 10, def: 120, decimals: 0 },
    minCount: { min: 1,  max: 5,   step: 1,  def: 1,   decimals: 0 },
    factor:   { min: 0,  max: 0.5, step: 0.01, def: 0.15, decimals: 2 },
    gap:      { min: 0,  max: 6,   step: 0.5, def: 1.5,  decimals: 1 },
    perRow:   { min: 4,  max: 12,  step: 1,  def: 8,    decimals: 0 },
    sentPerSeg: { min: 1, max: 5, step: 1,  def: 1,    decimals: 0 },
    charsPerSeg: { min: 10, max: 60, step: 5, def: 30, decimals: 0 },
  };

  /** Snap to the nearest step from `min`, then clamp into [min, max]. */
  function clampSetting(key, value) {
    const lim = LIMITS[key];
    if (!lim) return value;
    let v = Number(value);
    if (!Number.isFinite(v)) return lim.def;
    v = Math.round((v - lim.min) / lim.step) * lim.step + lim.min;
    // kill float drift from the step arithmetic (0.1+0.2 style)
    v = Number(v.toFixed(lim.decimals + 2));
    v = Math.min(lim.max, Math.max(lim.min, v));
    return Number(v.toFixed(lim.decimals));
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        for (const k of Object.keys(State.settings)) {
          const v = saved[k];
          if (v !== undefined && v !== null) State.settings[k] = v;
        }
      }
    } catch (e) { /* ignore */ }
    // Heal anything stored by an older build (or hand-edited localStorage)
    // so the UI never has to render an impossible value.
    for (const k of Object.keys(LIMITS)) State.settings[k] = clampSetting(k, State.settings[k]);
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(State.settings)); } catch (e) { /* ignore */ }
  }

  /* ---------------- progress ----------------
     Stored per lesson as:
       { n: 完成次数, last: 最近完成时间戳, best: 最好用时(秒), sec: 累计用时, lastPos: 上次写到第几句 }
     v1 wrote a bare number instead of the object; both shapes are read. */
  function normProgress(v) {
    if (v == null) return null;
    if (typeof v === 'number') return { n: v, last: 0, best: 0, sec: 0, lastPos: 0 };
    const n = Number(v.n) || 0;
    const lastPos = Number(v.lastPos) || 0;
    // n === 0 with a lastPos is a lesson started but not finished -- keep it.
    if (!n && !v.last && !lastPos) return null;
    return {
      n,
      last: Number(v.last) || 0,
      best: Number(v.best) || 0,
      sec: Number(v.sec) || 0,
      lastPos,
      finishedAt: Number(v.finishedAt) || 0,
    };
  }

  /* Progress keys are "<book file>/<article id>", e.g. "g4上.json/小学语文 四年级上册-0".
     The article id alone is not a safe key: primary volumes number theirs
     "书名-N" while junior volumes use "08a-2". Records written before this
     scheme held a bare article id; they are still found as a fallback, so
     nothing already saved is lost. */
  function progressKey(articleId, bookFile) {
    const file = bookFile || (State.book && State.book.file) || '';
    return `${file}/${articleId}`;
  }

  function pickRecord(p, key, articleId) {
    if (p[key]) return p[key];
    const bare = String(articleId || '').split('/').pop();
    return (bare && p[bare]) || null;
  }

  /** Drop the pre-composite record once it has been migrated. */
  function dropLegacy(p, key) {
    const bare = String(key).split('/').pop();
    if (bare !== key && p[bare]) delete p[bare];
  }

  function loadProgress() {
    let raw;
    try { raw = JSON.parse(localStorage.getItem(PROGRESS_KEY) || '{}'); } catch (e) { return {}; }
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const k of Object.keys(raw)) {
      const rec = normProgress(raw[k]);
      if (rec) out[k] = rec;
    }
    return out;
  }

  function saveProgress(p) {
    try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(p)); return true; } catch (e) { return false; }
  }

  function getEntry(articleId, bookFile) {
    const p = loadProgress();
    return pickRecord(p, progressKey(articleId, bookFile), articleId);
  }

  /** Record a completed dictation. Returns the updated entry plus whether it was a personal best. */
  function markDone(articleId, info = {}) {
    const p = loadProgress();
    const key = progressKey(articleId, info.bookFile);
    const prev = pickRecord(p, key, articleId) || { n: 0, last: 0, best: 0, sec: 0, lastPos: 0 };
    const seconds = Math.max(0, Math.round(Number(info.seconds) || 0));
    const next = {
      n: prev.n + 1,
      last: Date.now(),
      best: prev.best && seconds ? Math.min(prev.best, seconds) : (prev.best || seconds),
      sec: prev.sec + seconds,
      lastPos: Number(info.lastPos) || 0,
      finishedAt: Date.now(),
    };
    dropLegacy(p, key);
    p[key] = next;
    return { entry: next, saved: saveProgress(p), best: !!seconds && (!prev.best || seconds < prev.best) };
  }

  /** Remember how far into a lesson the reader got, so it can be resumed. */
  function savePosition(articleId, pos, bookFile) {
    const p = loadProgress();
    const key = progressKey(articleId, bookFile);
    const prev = pickRecord(p, key, articleId) || { n: 0, last: 0, best: 0, sec: 0, lastPos: 0 };
    const clamped = Math.max(0, Math.round(Number(pos) || 0));
    if (p[key] && prev.lastPos === clamped) return;
    prev.lastPos = clamped;
    prev.last = Date.now(); // "last activity", also keeps an unfinished lesson visible
    dropLegacy(p, key);
    p[key] = prev;
    saveProgress(p);
  }

  function doneCount(articleId, bookFile) {
    const e = getEntry(articleId, bookFile);
    return e ? e.n : 0;
  }

  /** Whole-library totals. Pre-migration bare-id records are skipped: they are
      the same lesson as their "<file>/<id>" twin and would double-count.
      lessons = every lesson touched; sessions/seconds = completed runs only. */
  function progressSummary() {
    const p = loadProgress();
    let lessons = 0, sessions = 0, seconds = 0, last = 0;
    for (const k of Object.keys(p)) {
      if (!k.includes('/')) continue;
      const e = p[k];
      lessons += 1;
      sessions += e.n;
      seconds += e.sec;
      const when = e.finishedAt || e.last;
      if (e.n && when > last) last = when;
    }
    return { lessons, sessions, seconds, last };
  }

  function clearProgress() {
    try { localStorage.removeItem(PROGRESS_KEY); } catch (e) { /* ignore */ }
  }

  async function fetchJSON(url) {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`无法读取 ${url}`);
    return res.json();
  }

  async function loadBooks() {
    State.books = await fetchJSON('books.json');
    return State.books;
  }

  async function loadArticles(book) {
    const data = await fetchJSON(`data/${encodeURIComponent(book.file)}`);
    State.book = book;
    State.articles = data;
    return data;
  }

  /* Split an article into dictation lines. Rules:
     - punctuation decides the cuts; charsPerSeg (default/recommended 30) is
       only a reference for how long a line is comfortable, never a hard cutoff;
     - primary boundaries: 。！？；!? and double quotes (“ ” ") -- a closing
       quote stays with the sentence it ends, and a quoted sentence that starts
       a line (after ：/sentence end/paragraph start) gets its own line;
       embedded quotes like 从“无”中看出“有” stay inside their sentence;
     - never merge across paragraphs;
     - a long sentence is broken only at punctuation (，、：,;……——), using
       dynamic programming to balance line lengths around the charsPerSeg
       reference with as few cuts as possible; a span without an internal
       punctuation break stays whole rather than being cut mid-phrase;
     - no text is rewritten or dropped, only cut. */
  function segRef() {
    return clampSetting('charsPerSeg', State.settings.charsPerSeg);
  }
  const SEG_END = /[。！？；!?]/;
  const SEG_SOFT = /[，、：,;]/;
  const SEG_CLOSE = /[”’"'）】》〕]/;
  const SEG_OPEN = /[“‘"'（【《〔]/;
  const SEG_PUNCT = /[，、：,;。！？；!?”’"'）】》〕“‘（【《〔…—·\-‑]/;
  const SEG_LEAD_OK = /[“‘"'（【《〔]|——|……/;
  const SEG_NO_START = /[的了吗着过地得不和在是与把被给对向从到为以而但却又也都就才还只很更最这那之于其或及等们么呢吗吧啊呀哦嘛]/;
  const SEG_NO_END = /[的了吗着过地得不和在是与把被给对向从到为以而但却又也都就才还只很更最这那之于其或及等]/;

  function segAtoms(s) {
    const out = [];
    const re = /……|——|[A-Za-z0-9]+|[\s\S]/gu;
    let m;
    while ((m = re.exec(s))) out.push(m[0]);
    return out;
  }
  function segWidthAtom(a) {
    return /\s/.test(a) ? 0 : a.length;
  }
  function segWidth(arr) {
    let n = 0;
    for (const a of arr) n += segWidthAtom(a);
    return n;
  }
  function segJoin(arr) {
    return arr.join('').trim();
  }

  /** True when a cut may be made right after this atom: only punctuation. */
  function segCanCutAfter(a) {
    return SEG_SOFT.test(a) || SEG_END.test(a) || a === '……' || a === '——';
  }

  /** Split one punctuation-bounded sentence using only punctuation cuts.
      `ref` is a soft length target, not a limit: greedy over-splitting
      into tiny pieces and forcing a mid-phrase cut are both avoided. */
  function splitLongSentence(atoms, ref) {
    const n = atoms.length;
    const pw = [0];
    for (let k = 0; k < n; k++) pw.push(pw[k] + segWidthAtom(atoms[k]));
    const okStart = [true];
    for (let k = 1; k <= n; k++) okStart.push(segCanCutAfter(atoms[k - 1]));
    const dp = Array(n + 1).fill(Infinity);
    const prev = Array(n + 1).fill(-1);
    dp[0] = 0;
    for (let j = 1; j <= n; j++) {
      for (let i = 0; i < j; i++) {
        if (!okStart[i] || !Number.isFinite(dp[i])) continue;
        const span = pw[j] - pw[i];
        if (!span) continue;
        // Few cuts first, then stay near the reference length; overshooting
        // a little at a punctuation mark beats cutting the phrase in half.
        let penalty = 20 + (span <= ref
          ? (ref - span) * 0.6
          : (span - ref) * 5);
        const first = atoms[i], last = atoms[j - 1], next = atoms[j];
        if (SEG_PUNCT.test(first) && !SEG_LEAD_OK.test(first)) penalty += SEG_CLOSE.test(first) ? 100 : 260;
        if (next !== undefined && SEG_PUNCT.test(next) && !SEG_LEAD_OK.test(next)) {
          penalty += SEG_CLOSE.test(next) ? 80 : 220;
        }
        if (j < n) {
          if (SEG_END.test(last) || SEG_CLOSE.test(last)) penalty -= 60;
          else if (SEG_SOFT.test(last)) penalty -= 20;
          if (SEG_OPEN.test(last)) penalty += 60;
          if (SEG_NO_END.test(last)) penalty += 25;
          if (next !== undefined && SEG_NO_START.test(next)) penalty += 25;
          if (next !== undefined && SEG_OPEN.test(next)) penalty -= 10;
          if (span <= 3) penalty += 40;
        } else if (span <= 2) {
          penalty += 20;
        }
        const cost = dp[i] + penalty;
        if (cost < dp[j]) { dp[j] = cost; prev[j] = i; }
      }
    }
    if (!Number.isFinite(dp[n])) return [segJoin(atoms)];
    const out = [];
    for (let j = n; j > 0; j = prev[j]) out.push(segJoin(atoms.slice(prev[j], j)));
    return out.reverse();
  }

  const SEG_CACHE = new Map();

  /** Split into punctuation-bounded sentences (no grouping yet).
      Cached by (reference length, text) so changing the setting invalidates it. */
  function splitRawSentences(text) {
    const raw = String(text);
    const ref = segRef();
    const key = ref + '\u0000' + raw;
    if (SEG_CACHE.has(key)) return SEG_CACHE.get(key);
    const cleaned = raw.replace(/\r/g, '').replace(/[ \t\u3000]+/g, ' ');
    const out = [];
    for (const para of cleaned.split('\n')) {
      const atoms = segAtoms(para.trim());
      if (!atoms.length) continue;
      // Sentence endings (。！？；!?) and double quotes (“ ” ") are the
      // primary boundaries, with closing quotes kept on the sentence they end.
      const sents = [];
      let cur = [];
      let quoteDepth = 0;
      let straightOpen = false;
      let quoteStandalone = false;
      for (let i = 0; i < atoms.length; i++) {
        const a = atoms[i];
        // An opening quote splits off a line only when it starts a quoted
        // sentence; embedded quotes stay part of the current sentence.
        if (a === '“' || (a === '"' && !straightOpen)) {
          const before = segJoin(cur);
          const standalone = !before || /[：:。！？；!?]$/.test(before);
          if (standalone && before) { sents.push(cur); cur = []; }
          if (standalone) quoteStandalone = true;
          if (a === '"') straightOpen = true; else quoteDepth++;
          cur.push(a);
          continue;
        }
        cur.push(a);
        if (a === '”' && quoteDepth > 0) {
          quoteDepth--;
          if (quoteStandalone && quoteDepth === 0) {
            // A quote followed by a comma (e.g. “为”，就是“做”。) is embedded
            // in a larger sentence, not a standalone quoted line.
            if (atoms[i + 1] !== undefined && SEG_SOFT.test(atoms[i + 1])) {
              quoteStandalone = false;
            } else {
              sents.push(cur);
              cur = [];
              quoteStandalone = false;
            }
          }
          continue;
        }
        if (a === '"' && straightOpen) {
          straightOpen = false;
          if (quoteStandalone) {
            if (atoms[i + 1] !== undefined && SEG_SOFT.test(atoms[i + 1])) {
              quoteStandalone = false;
            } else {
              sents.push(cur);
              cur = [];
              quoteStandalone = false;
            }
          }
          continue;
        }
        if (SEG_END.test(a)) {
          while (i + 1 < atoms.length &&
                 (SEG_CLOSE.test(atoms[i + 1]) || SEG_SOFT.test(atoms[i + 1]) ||
                  atoms[i + 1] === '……' || atoms[i + 1] === '——' ||
                  SEG_END.test(atoms[i + 1]) || /\s/.test(atoms[i + 1]))) {
            const nxt = atoms[++i];
            cur.push(nxt);
            if (nxt === '"') straightOpen = false;
            else if (nxt === '”' && quoteDepth > 0) quoteDepth--;
          }
          quoteDepth = 0;
          straightOpen = false;
          quoteStandalone = false;
          sents.push(cur);
          cur = [];
        }
      }
      if (cur.length) sents.push(cur);
      for (const s of sents) {
        if (segWidth(s) <= ref) {
          const t = segJoin(s);
          if (t) out.push(t);
        } else {
          for (const t of splitLongSentence(s, ref)) if (t) out.push(t);
        }
      }
    }
    // A closing quote stranded at the start of a line by a source line break
    // belongs to the previous line when there is room.
    for (let i = 1; i < out.length; i++) {
      const m = /^[”’"'）】》〕]+/.exec(out[i]);
      if (m && out[i - 1].replace(/\s/g, '').length + m[0].length <= ref) {
        out[i - 1] += m[0];
        out[i] = out[i].slice(m[0].length).trim();
      }
    }
    const res = out.filter(Boolean);
    if (SEG_CACHE.size > 600) SEG_CACHE.clear();
    SEG_CACHE.set(key, res);
    return res;
  }

  /** Dictation items: group N consecutive sentences into one 段 (default 1,
      i.e. one sentence per item). Every consumer goes through here so queue,
      estimate, resume position and answer sheet always agree. */
  function splitSentences(text) {
    const raw = splitRawSentences(text);
    const n = clampSetting('sentPerSeg', State.settings.sentPerSeg);
    if (n <= 1) return raw;
    const out = [];
    for (let i = 0; i < raw.length; i += n) out.push(raw.slice(i, i + n).join(''));
    return out;
  }

  /** UI noun for one dictation item: 句 when 1 sentence per item, 段 otherwise. */
  function unitLabel() {
    return clampSetting('sentPerSeg', State.settings.sentPerSeg) > 1 ? '段' : '句';
  }

  function hanziOnly(text) {
    return (String(text).match(/[\u4e00-\u9fff]/g) || []).join('');
  }

  function repeatCount(sentence) {
    const { minCount, factor } = State.settings;
    return Math.max(1, Number(minCount) || 1, Math.round((Number(factor) || 0) * sentence.length));
  }

  function estimate(article) {
    const sentences = splitSentences(article.text);
    let plays = 0;
    for (const s of sentences) plays += repeatCount(s);
    const sentenceMs = plays * ((60 / State.settings.wpm) * 1000 * 4.4 + State.settings.gap * 1000);
    return {
      sentences: sentences.length,
      chars: Array.from(new Set(hanziOnly(article.text))).length,
      plays,
      seconds: Math.round(sentenceMs / 1000),
    };
  }

  window.AppState = {
    State, LIMITS, clampSetting,
    loadSettings, saveSettings, loadBooks, loadArticles,
    loadProgress, saveProgress, getEntry, markDone, savePosition, doneCount, progressSummary, clearProgress,
    splitSentences, splitRawSentences, unitLabel, hanziOnly, repeatCount, estimate,
  };
})();
