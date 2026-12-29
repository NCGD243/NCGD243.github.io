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

  /* Level 1: 。 and “…” pairs sit at the same hierarchy. A “…” pair becomes
     its own item; otherwise a piece ends after 。 or before the next “. */
  function splitLevelOne(text) {
    const out = [];
    let buf = '';
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '“') {
        const end = text.indexOf('”', i + 1);
        if (end >= 0) {
          if (buf) { out.push(buf); buf = ''; }
          out.push(text.slice(i, end + 1));
          i = end;
          continue;
        }
      }
      buf += text[i];
      if (text[i] === '。') { out.push(buf); buf = ''; }
    }
    if (buf) out.push(buf);
    return out.map((s) => s.trim()).filter(Boolean);
  }

  /* Once a quote item appears, merge it with both the preceding and the
     following item: ["...", "“...”", "..."] -> ["...“...”..."].
     Overlapping neighborhoods (adjacent quotes) coalesce into one item. */
  function mergeQuoted(items) {
    const keep = new Array(items.length).fill(false);
    for (let i = 0; i < items.length; i++) {
      if (/^“[^”]*”$/.test(items[i])) {
        keep[i] = true;
        if (i > 0) keep[i - 1] = true;
        if (i + 1 < items.length) keep[i + 1] = true;
      }
    }
    const out = [];
    let cur = '';
    for (let i = 0; i < items.length; i++) {
      if (keep[i]) cur += items[i];
      else {
        if (cur) { out.push(cur); cur = ''; }
        out.push(items[i]);
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  /* Two-stage split -> 2D list:
     1. split on 。 and “…” pairs at the same level, then merge every quote
        item with its two neighbours;
     2. split each resulting item on the other punctuation (quotes are no
        longer protected, so long speeches can be broken up), keeping
        delimiters with the preceding piece and dropping empty strings. */
  function splitSentences(text) {
    const cleaned = String(text || '').replace(/\r/g, '').replace(/[ \t\u3000]+/g, ' ');
    return mergeQuoted(splitLevelOne(cleaned))
      .map((item) => item.split(/(?<=[，、：；！？…—―─－∶～｡,;:!?])/)
        .map((p) => p.trim())
        .filter(Boolean))
      .filter((row) => row.length > 0);
  }

  /* Pack the terms of one row into dictation sentences using MIN_CHAR/MAX_CHAR
     (characters, punctuation included): take as many consecutive terms as keep
     the total below MAX_CHAR, then pull terms from the previous group into a
     short tail until it exceeds MIN_CHAR. */
  function groupTerms(terms, minChar, maxChar) {
    const groups = [];
    let cur = [];
    let len = 0;
    for (const t of terms) {
      if (!t) continue;
      if (cur.length && len + t.length >= maxChar) {
        groups.push(cur);
        cur = [];
        len = 0;
      }
      cur.push(t);
      len += t.length;
    }
    if (cur.length) groups.push(cur);

    while (groups.length >= 2) {
      const last = groups[groups.length - 1];
      const prev = groups[groups.length - 2];
      let lastLen = 0;
      for (const t of last) lastLen += t.length;
      if (lastLen > minChar || prev.length <= 1) break;
      last.unshift(prev.pop());
    }
    return groups.map((g) => g.join('')).filter(Boolean);
  }

  /* Turn the 2D split into the 1D list used for rendering and dictation. */
  function formatSentences(text) {
    const cfg = window.AppConfig || {};
    const minChar = Number(cfg.MIN_CHAR) || 24;
    const maxChar = Number(cfg.MAX_CHAR) || 42;
    const out = [];
    for (const row of splitSentences(text)) {
      for (const s of groupTerms(row, minChar, maxChar)) out.push(s);
    }
    return out;
  }

  function hanziOnly(text) {
    return (String(text).match(/[\u4e00-\u9fff]/g) || []).join('');
  }

  function repeatCount(sentence) {
    const { minCount, factor } = State.settings;
    return Math.max(1, Number(minCount) || 1, Math.round((Number(factor) || 0) * sentence.length));
  }

  function estimate(article) {
    const sentences = formatSentences(article.text);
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
    splitSentences, formatSentences, hanziOnly, repeatCount, estimate,
  };
})();
