/* Session engine: sentence dictation -> summary */
(function () {
  const { State, splitSentences, repeatCount, markDone, savePosition } = window.AppState;
  const Synth = window.Synth;
  const stage = document.getElementById('stage');
  const controls = document.getElementById('controls');
  const sessLesson = document.getElementById('sessLesson');
  const sessBook = document.getElementById('sessBook');
  const sessBar = document.getElementById('sessBar');
  const sessPct = document.getElementById('sessPct');

  const S = {
    queue: [],
    index: 0,
    sentenceCount: 0,
    paused: false,
    running: false,
    waiting: false,
    awaitingStart: false,
    startedAt: 0,
    stats: { sentences: 0, plays: 0 },
  };

  /* ---------------- stage builders ---------------- */
  function cellSize(perRow) {
    const avail = Math.min(window.innerWidth, 1280) - (window.innerWidth < 760 ? 60 : 120);
    const stageH = Math.max(280, window.innerHeight - 230);
    const byW = Math.floor((Math.min(avail, 560) - 44) / perRow) - 6;
    const byH = Math.floor(stageH / 3) - 10;
    return Math.max(22, Math.min(74, byW, byH));
  }

  function buildCells(count, opts = {}) {
    const cells = document.createElement('div');
    cells.className = 'cells';
    cells.id = 'cells';
    const perRow = opts.perRow || Math.max(3, Math.min(16, Number(State.settings.perRow) || 8));
    const size = opts.size || cellSize(perRow);
    cells.style.gridTemplateColumns = `repeat(${perRow}, ${size}px)`;
    cells.style.setProperty('--cell', size + 'px');
    for (let i = 0; i < count; i++) {
      const c = document.createElement('div');
      c.className = 'cell';
      cells.append(c);
    }
    return cells;
  }

  function sentencePanel() {
    const wrap = document.createElement('div');
    wrap.className = 'grid-paper';
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:16px;font-size:12px;color:var(--ink-3);letter-spacing:.1em';
    head.innerHTML = '<span id="sentLabel">第 1 句</span><span id="sentMeta" style="letter-spacing:.04em"></span>';
    const perRow = Math.max(3, Math.min(16, Number(State.settings.perRow) || 8));
    const cells = buildCells(perRow * 3);
    wrap.append(head, cells);
    return wrap;
  }

  /* ---------------- chrome ---------------- */
  function updateProgress() {
    const total = S.queue.length || 1;
    const pct = Math.round((Math.min(S.index, total) / total) * 100);
    sessBar.style.width = pct + '%';
    sessPct.textContent = pct + '%';
  }

  function renderControls() {
    controls.replaceChildren();
    const mk = (label, cls, onClick, key, disabled) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ctrl ' + cls;
      const k = key ? `<span class="k${cls ? ' on-dark' : ''}">${key}</span>` : '';
      b.innerHTML = `<span>${label}</span>${k}`;
      b.disabled = !!disabled;
      b.addEventListener('click', onClick);
      controls.append(b);
      return b;
    };
    const spacer = () => {
      const d = document.createElement('div');
      d.className = 'spacer';
      controls.append(d);
    };

    if (S.awaitingStart) {
      mk('▶ 开始第一句', 'seal', () => playCurrent(), 'Space');
      mk('调整参数', '', () => document.getElementById('btnTune').click());
      spacer();
      mk('结束', '', () => finish(false), 'Esc');
      return;
    }
    if (!S.running) {
      mk('▶ 继续', 'seal', () => resume(), 'Space');
      mk('重听这句', '', () => replay(), 'R');
      mk('下一句', '', () => skip(), 'N');
      spacer();
      mk('结束听写', '', () => finish(false), 'Esc');
      return;
    }
    mk('❙❙ 暂停', 'primary', () => pause(), 'Space');
    mk('重听这句', '', () => replay(), 'R');
    mk('下一句', '', () => skip(), 'N');
    spacer();
    mk('结束', '', () => finish(false), 'Esc');
  }

  /* ---------------- play ---------------- */
  function currentItem() { return S.queue[S.index] || null; }

  function buildStage(item) {
    stage.replaceChildren(sentencePanel());
    document.getElementById('sentLabel').textContent =
      `第 ${Math.min(S.index + 1, S.sentenceCount)} 句 / 共 ${S.sentenceCount} 句`;
    document.getElementById('sentMeta').textContent =
      `读 ${item.repeat} 遍 · ${item.text.replace(/\s/g, '').length} 字`;
    const cells = stage.querySelectorAll('.cell');
    const need = Math.min(cells.length, Math.ceil(item.text.replace(/\s/g, '').length));
    cells.forEach((c, i) => c.classList.toggle('now', i === need - 1));
    return cells[Math.max(0, need - 1)];
  }

  async function playCurrent() {
    const item = currentItem();
    if (!item) return finish(true);
    S.waiting = false;
    S.awaitingStart = State.settings.mode === 'manual';
    S.running = !S.awaitingStart;
    renderControls();
    buildStage(item);
    updateProgress();

    // First play after a tap: make sure a Chinese voice is resolved first.
    if (!Synth.voice && Synth.supported) {
      try { await Synth.init(); } catch (e) { /* fall back to default */ }
      document.documentElement.dataset.wpm = State.settings.wpm;
    }

    if (State.settings.mode === 'silent') {
      S.running = true;
      await runItem(item, true);
      if (S.paused) return;
      S.waiting = true;
      markWaiting();
      renderControls();
      setTimeout(() => { if (S.waiting && !S.paused) next(); }, Math.max(1200, Number(State.settings.gap) * 1000 * 2));
      return;
    }

    S.running = true;
    await runItem(item, false);
    if (S.paused || !S.running) return;

    if (State.settings.mode === 'auto') {
      S.waiting = true;
      markWaiting();
      const r = await Synth.silence(Math.max(0.6, Number(State.settings.gap) || 0));
      if (!r.ok || S.paused) return;
      next();
      return;
    }

    // manual: wait for the user
    S.running = false;
    S.waiting = true;
    markWaiting();
    renderControls();
  }

  async function resumePlay() {
    if (!S.queue.length) return;
    S.paused = false;
    S.awaitingStart = false;
    await playCurrent();
  }

  function markWaiting() {
    const meta = document.getElementById('sentMeta');
    if (meta) meta.textContent = '已读完 · 写好后按 N 进入下一句';
  }

  async function runItem(item, silent) {
    const gap = Math.max(0, Number(State.settings.gap) || 0);
    const meta = document.getElementById('sentMeta');
    S.stats.plays += item.repeat;
    for (let i = 0; i < item.repeat; i++) {
      if (S.paused) return;
      if (meta) meta.textContent = `第 ${i + 1} / ${item.repeat} 遍`;
      const r = silent
        ? await Synth.silence(Math.max(1.4, item.text.length * 0.55))
        : await Synth.speak(item.text, { gap: i === item.repeat - 1 ? gap : Math.max(0.35, gap * 0.6) });
      if (!r.ok) return;
    }
  }

  function next() {
    if (S.paused) return;
    S.index += 1;
    updateProgress();
    if (S.index >= S.queue.length) return finish(true);
    remember();
    playCurrent();
  }

  /* Remember where the reader stopped, so the card can offer "上次写到第 N 句". */
  function remember() {
    const article = State.article;
    if (!article || !S.sentenceCount) return;
    const pos = Math.min(S.index, S.sentenceCount);
    savePosition(article.id, pos, State.book ? State.book.file : '');
  }

  function skip() {
    if (!S.queue.length) return;
    Synth.cancel();
    S.paused = false;
    next();
  }

  function replay() {
    if (!S.queue.length) return;
    Synth.cancel();
    S.paused = false;
    playCurrent();
  }

  function pause() {
    Synth.cancel();
    S.paused = true;
    S.running = false;
    renderControls();
  }

  async function resume() {
    if (!S.queue.length) return;
    resumePlay();
  }

  /* ---------------- lifecycle ---------------- */
  function introCard(article) {
    const wrap = document.createElement('div');
    wrap.className = 'grid-paper intro';
    const est = window.AppState.estimate(article);
    wrap.innerHTML = `
      <div class="mark">听</div>
      <h3></h3>
      <p>屏幕上不会出现原文。听清一句，再在田字格里写下来；句子越长，读的遍数越多。</p>
      <div class="meta">
        <div><b>${est.sentences}</b>句子</div>
        <div><b>${est.plays}</b>朗读</div>
        <div><b>${est.seconds < 90 ? '<2' : Math.round(est.seconds / 60)}</b>分钟</div>
      </div>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button class="btn btn-primary" id="introGo" type="button">开始第一句</button>
        <button class="btn btn-quiet" id="introTune" type="button">调整参数</button>
      </div>
      <p class="touch-hint">点底部的「暂停 / 重听 / 下一句」即可操作，无需键盘。</p>`;
    wrap.querySelector('h3').textContent = article.title;
    return wrap;
  }

  /* The in-session tuning panel edits three of the same settings, so it shares
     the same limits and the same clamping -- otherwise a drag here could park
     State.settings outside what the setup screen is able to show. */
  const TUNE = [['tWpm', 'wpm', 'tWpmV'], ['tMin', 'minCount', 'tMinV'], ['tGap', 'gap', 'tGapV']];

  function tuneLabel(key, value) {
    const dec = (window.AppState.LIMITS[key] || { decimals: 0 }).decimals;
    return key === 'gap' ? Number(value).toFixed(dec) : Number(value).toFixed(dec);
  }

  function paintTune(el) {
    const min = Number(el.min), max = Number(el.max), val = Number(el.value);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    el.style.setProperty('--fill', Math.max(0, Math.min(100, pct)) + '%');
  }

  function wireTune() {
    const panel = document.getElementById('tunePanel');
    const close = () => panel.classList.add('hidden');
    const s = State.settings;

    // mirror the canonical limits onto this panel too
    for (const [id, key] of TUNE) {
      const lim = window.AppState.LIMITS[key];
      const el = document.getElementById(id);
      if (!lim || !el) continue;
      el.min = lim.min;
      el.max = lim.max;
      el.step = lim.step;
    }

    document.getElementById('btnTune').addEventListener('click', () => {
      for (const [id, key, out] of TUNE) {
        const el = document.getElementById(id);
        el.value = String(s[key]);
        document.getElementById(out).textContent = tuneLabel(key, s[key]);
        paintTune(el);
      }
      panel.classList.remove('hidden');
    });
    document.getElementById('btnTuneClose').addEventListener('click', close);
    panel.addEventListener('click', (e) => { if (e.target === panel) close(); });

    for (const [id, key, out] of TUNE) {
      const el = document.getElementById(id);
      el.addEventListener('input', () => {
        el.value = String(window.AppState.clampSetting(key, el.value));
        s[key] = Number(el.value);
        document.getElementById(out).textContent = tuneLabel(key, el.value);
        document.documentElement.dataset.wpm = s.wpm;
        window.AppState.saveSettings();
        paintTune(el);
      });
    }
  }

  async function start(article) {
    State.running = true;
    // finish()/remember() read the lesson back off State, so it has to be the
    // source of truth here too -- otherwise progress is never recorded.
    State.article = article;
    const sentences = splitSentences(article.text);
    S.sentenceCount = sentences.length;
    S.queue = sentences.map((text) => ({ type: 'sentence', text, repeat: repeatCount(text) }));
    S.index = 0;
    S.paused = false;
    S.running = true;
    S.stats = { sentences: S.sentenceCount, plays: 0 };
    S.startedAt = Date.now();
    document.documentElement.dataset.wpm = State.settings.wpm;
    sessLesson.textContent = article.title;
    sessBook.textContent = `${State.book.grade} 年级${State.book.volume}册 · ${sentences.length} 句`;
    window.Views.show(window.Views.viewSession);
    updateProgress();

    // Render the gesture gate first: iOS only allows speech from a user gesture,
    // so the intro button must be tappable without waiting on voice discovery.
    stage.replaceChildren(introCard(article));
    document.getElementById('introGo').addEventListener('click', () => playCurrent());
    document.getElementById('introTune').addEventListener('click', () => document.getElementById('btnTune').click());
    S.running = false;
    S.awaitingStart = true;
    renderControls();

    // Voice discovery happens in the background; playCurrent() re-awaits it.
    Synth.init().then(() => { document.documentElement.dataset.wpm = State.settings.wpm; });
  }

  function finish(completed) {
    if (!S.queue.length && !S.running) {
      if (State.article) window.Views.backToLibrary();
      return;
    }
    Synth.cancel();
    S.running = false;
    S.paused = false;
    S.awaitingStart = false;
    const article = State.article;
    const bookFile = State.book ? State.book.file : '';
    const seconds = Math.round((Date.now() - S.startedAt) / 1000);
    let record = null;
    if (article) {
      if (completed) {
        record = markDone(article.id, { seconds, lastPos: S.sentenceCount, bookFile });
      } else {
        remember();
        const prev = window.AppState.getEntry(article.id, bookFile);
        record = prev ? { entry: prev, best: false } : null;
      }
    }
    window.Views.showSummary({
      title: completed ? '听写完成' : '已结束本次听写',
      article: article ? article.title : '',
      articleData: article,
      book: State.book ? `${State.book.grade} 年级${State.book.volume}册` : '',
      sentences: S.stats.sentences,
      plays: S.stats.plays,
      seconds,
      record,
    });
    S.queue = [];
    S.index = 0;
  }

  function handleKey(e) {
    if (document.getElementById('viewSession').classList.contains('hidden')) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (S.awaitingStart || (!S.running && !S.waiting)) resume();
      else if (S.running) pause();
      else resume();
    } else if (e.key === 'r' || e.key === 'R') {
      replay();
    } else if (e.key === 'n' || e.key === 'N') {
      skip();
    } else if (e.key === 'Escape') {
      finish(false);
    }
  }

  document.addEventListener('keydown', handleKey);
  wireTune();

  window.Session = { start, finish, replay, skip, pause, resume, state: S };
})();
