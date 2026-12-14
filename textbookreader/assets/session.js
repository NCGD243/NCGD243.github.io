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
    finishing: false,   // last sentence read in manual mode, auto-finish pending
    finishTimer: 0,
    /* Bumped by every playCurrent(). A reading that wakes up after the reader has
       already navigated away (上一句 / 下一句 / 暂停) must exit quietly; otherwise
       the interrupted speak() resolves ok:false, the old loop reads that as "this
       sentence did not play", and starts the whole line over -- on top of the new
       reading. See the `mine` check in playCurrent(). */
    playId: 0,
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
      mk(isLast() ? '▶ 开始最后一句' : '▶ 开始第一句', 'seal', () => playCurrent(), 'Space');
      mk('调整参数', '', () => document.getElementById('btnTune').click());
      spacer();
      mk('结束', '', () => finish(false), 'Esc');
      return;
    }
    if (!S.running) {
      mk('▶ 继续', 'seal', () => resume(), 'Space');
      mk('上一句', '', () => prev(), '←', !canPrev());
      mk(isLast() ? '完成' : '下一句', isLast() ? 'seal' : '', () => skip(), '→');
      spacer();
      mk('结束听写', '', () => finish(false), 'Esc');
      return;
    }
    mk('❙❙ 暂停', 'primary', () => pause(), 'Space');
    mk('上一句', '', () => prev(), '←', !canPrev());
    mk(isLast() ? '完成' : '下一句', isLast() ? 'seal' : '', () => skip(), '→');
    spacer();
    mk('结束', '', () => finish(false), 'Esc');
  }

  /** True when there is an earlier sentence to step back to. */
  function canPrev() {
    return !!S.queue.length && S.index > 0;
  }

  /** True when the sentence on screen is the last one in the queue. */
  function isLast() {
    return !!S.queue.length && S.index >= S.queue.length - 1;
  }

  /* ---------------- play ---------------- */
  function currentItem() { return S.queue[S.index] || null; }

  /** A thin bar followed by its own figures: "——— 3/20 句".
      One shape everywhere: bar, the numbers, then the unit. */
  function ratioBar(done, total, unit) {
    const pct = total ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
    const text = `${done}/${total}${unit ? ' ' + unit : ''}`;
    return `<span class="ratio" role="img" aria-label="${text}" title="${text}">`
      + `<span class="ratio-bar"><i style="width:${pct}%"></i></span>`
      + `<span class="ratio-num">${text}</span></span>`;
  }

  function buildStage(item) {
    stage.replaceChildren(sentencePanel());
    const no = Math.min(S.index + 1, S.sentenceCount);
    document.getElementById('sentLabel').innerHTML = ratioBar(no, S.sentenceCount, '句');
    /* item.text is what gets spoken; item.plain is the same line without the
       pronunciation hints, which is what the reader sees and counts. */
    const shown = item.plain || item.text;
    document.getElementById('sentMeta').textContent =
      `读 ${item.repeat} 遍 · ${shown.replace(/\s/g, '').length} 字`;
    const cells = stage.querySelectorAll('.cell');
    const need = Math.min(cells.length, Math.ceil(shown.replace(/\s/g, '').length));
    cells.forEach((c, i) => c.classList.toggle('now', i === need - 1));
    return cells[Math.max(0, need - 1)];
  }

  /** Play the sentence at S.index.
      No longer touches S.awaitingStart: that flag exists only for the intro
      gesture gate, which start() arms once. Leaving it here made every manual
      sentence re-arm the gate, so the button read "开始第一句" forever and never
      actually played anything. */
  async function playCurrent() {
    const item = currentItem();
    if (!item) return finish(true);
    /* Claim this reading. Everything below re-checks `mine` after each await: a
       prev()/skip()/pause() that happened while we were awaiting has bumped it,
       and the stale reading must not touch the stats, the stage or the flow. */
    const mine = ++S.playId;
    S.waiting = false;
    S.awaitingStart = false;
    S.running = true;
    renderControls();
    buildStage(item);
    updateProgress();

    // First play after a tap: make sure a Chinese voice is resolved first.
    if (!Synth.voice && Synth.supported) {
      try { await Synth.init(); } catch (e) { /* fall back to default */ }
      if (mine !== S.playId) return;
      document.documentElement.dataset.wpm = State.settings.wpm;
    }

    if (State.settings.mode === 'silent') {
      S.running = true;
      await runItem(item, true, mine);
      if (mine !== S.playId || S.paused) return;
      S.waiting = true;
      markWaiting();
      renderControls();
      setTimeout(() => {
        if (mine === S.playId && S.waiting && !S.paused) next();
      }, Math.max(1200, Number(State.settings.gap) * 1000 * 2));
      return;
    }

    S.running = true;
    await runItem(item, false, mine);
    if (mine !== S.playId || S.paused) return;

    if (State.settings.mode === 'auto') {
      S.waiting = true;
      markWaiting();
      const r = await Synth.silence(Math.max(0.6, Number(State.settings.gap) || 0));
      if (!r.ok || S.paused || mine !== S.playId) return;
      next();
      return;
    }

    // manual: wait for the user
    S.running = false;
    S.waiting = true;
    markWaiting();
    renderControls();

    // Last sentence in manual mode: don't strand the reader on a dead "下一句"
    // button. Give them the gap to finish writing, then go to the summary by
    // themselves. Skipped if they hit 上一句 / 下一句 / 暂停 in the meantime.
    if (S.index === S.queue.length - 1) {
      S.finishing = true;
      renderControls();   // flip 下一句 -> 完成 now that the last line is read
      const linger = Math.max(1500, Number(State.settings.gap) * 1000 * 2);
      S.finishTimer = setTimeout(() => {
        if (S.finishing && S.waiting && !S.paused && State.article) {
          S.finishing = false;
          finish(true);
        }
      }, linger);
    }
  }

  /** Cancel a pending auto-finish (any user action should win over it). */
  function cancelAutoFinish() {
    S.finishing = false;
    if (S.finishTimer) { clearTimeout(S.finishTimer); S.finishTimer = 0; }
  }

  async function resumePlay() {
    if (!S.queue.length) return;
    S.paused = false;
    S.awaitingStart = false;
    await playCurrent();
  }

  function markWaiting() {
    const meta = document.getElementById('sentMeta');
    if (!meta) return;
    meta.textContent = isLast()
      ? '最后一句 · 写好后稍等就会进入完成页'
      : '已读完 · 写好后按 → 进入下一句';
  }

  /** Play one sentence `item.repeat` times, back to back.

      speak() resolves ok:false for two very different reasons: the engine could
      not speak (stop -- the sentence is unreadable), or the reading was
      interrupted (stop -- but it was interrupted by the reader, so of course we
      don't restart). Either way this loop's caller has to tell whether the
      interruption means "somebody else is playing now". That is what `mine` is
      for: it is the playId of the playCurrent() that started this run. */
  async function runItem(item, silent, mine) {
    const gap = Math.max(0, Number(State.settings.gap) || 0);
    const meta = document.getElementById('sentMeta');
    S.stats.plays += item.repeat;
    for (let i = 0; i < item.repeat; i++) {
      if (S.paused || mine !== S.playId) return;
      if (meta) meta.innerHTML = ratioBar(i + 1, item.repeat, '遍');
      const r = silent
        ? await Synth.silence(Math.max(1.4, (item.plain || item.text).length * 0.55))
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

  /* Remember where the reader stopped, so the card can offer "上次写到第 N 句".
     lastPos is 1-based (the sentence number on screen); S.index is 0-based, so
     the conversion has to happen exactly here and nowhere else. Missing the +1
     made resume-from-N land on N-1 every time the reader quit without advancing. */
  function remember() {
    const article = State.article;
    if (!article || !S.sentenceCount) return;
    const pos = Math.min(S.index + 1, S.sentenceCount);
    savePosition(article.id, pos, State.book ? State.book.file : '');
  }

  function skip() {
    if (!S.queue.length) return;
    cancelAutoFinish();
    /* Retire the reading in flight before anything else: Synth.cancel() makes its
       speak() resolve ok:false, and playCurrent() must see a new playId by then so
       the old loop stays dead instead of restarting the sentence. */
    S.playId += 1;
    Synth.cancel();
    S.paused = false;
    next();
  }

  /** Step back one sentence and read it again. On the first sentence there is
      nowhere to go, so it just replays that one. */
  function prev() {
    if (!S.queue.length) return;
    cancelAutoFinish();
    S.playId += 1;
    Synth.cancel();
    S.paused = false;
    if (S.index > 0) {
      S.index -= 1;
      S.stats.sentences = Math.max(S.stats.sentences, S.sentenceCount - S.index);
      updateProgress();
      remember();      // stepping back is the new resume point
    }
    playCurrent();
  }

  function pause() {
    cancelAutoFinish();
    S.playId += 1;
    Synth.cancel();
    S.paused = true;
    S.running = false;
    renderControls();
  }

  /** Called by 继续. On the last sentence this re-arms the auto-finish, otherwise
      a reader who paused to finish writing would be stuck forever. */
  async function resume() {
    if (!S.queue.length) return;
    resumePlay();
  }

  /* ---------------- lifecycle ---------------- */
  function introCard(article, from, total) {
    const wrap = document.createElement('div');
    wrap.className = 'grid-paper intro';
    const startAt = Math.max(1, Number(from) || 1);
    const end = total || window.AppState.estimate(article).sentences;
    const remaining = Math.max(1, end - startAt + 1);
    const est = window.AppState.estimate(article);
    wrap.innerHTML = `
      <div class="mark">听</div>
      <h3></h3>
      <p>屏幕上不会出现原文。听清一句，再在田字格里写下来；句子越长，读的遍数越多。</p>
      <div class="meta">
        <div><b>${remaining}</b>${startAt > 1 ? ' 句待写' : '句子'}</div>
        <div><b>${startAt > 1 ? `第 ${startAt}` : '第 1'}</b>句开始</div>
        <div><b>${est.seconds < 90 ? '<2' : Math.round(est.seconds / 60)}</b>分钟</div>
      </div>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button class="btn btn-primary" id="introGo" type="button">${startAt > 1 ? `从第 ${startAt} 句开始` : '开始第一句'}</button>
        <button class="btn btn-quiet" id="introTune" type="button">调整参数</button>
      </div>
      <p class="touch-hint">点底部的「暂停 / 上一句 / 下一句」即可操作，无需键盘。</p>`;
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

  async function start(article, opts = {}) {
    State.running = true;
    S.playId += 1;      // any reading left over from the previous lesson is stale now
    // finish()/remember() read the lesson back off State, so it has to be the
    // source of truth here too -- otherwise progress is never recorded.
    State.article = article;
    const sentences = splitSentences(article.text);
    S.sentenceCount = sentences.length;
    /* Say vs show: the speech layer needs the hint-annotated line, the screen
       needs the plain one, and the repeat count must follow the visible length
       or 血（xiě） would read as three more characters. */
    const readings = window.Readings;
    S.queue = sentences.map((text) => {
      const r = readings ? readings.say(text) : { say: text, plain: text };
      return { type: 'sentence', text: r.say, plain: r.plain, repeat: repeatCount(r.plain) };
    });
    // opts.from is a 1-based sentence number; clamp so a stale record from a
    // shorter version of the text can never index past the end.
    const from = Math.max(1, Math.min(sentences.length, Number(opts.from) || 1));
    S.index = from - 1;
    S.paused = false;
    S.running = true;
    cancelAutoFinish();
    S.stats = { sentences: S.sentenceCount - S.index, plays: 0 };
    S.startedAt = Date.now();
    document.documentElement.dataset.wpm = State.settings.wpm;
    sessLesson.textContent = article.title;
    sessBook.textContent = `${State.book.grade} 年级${State.book.volume}册 · 共 ${sentences.length} 句`
      + (S.index > 0 ? ` · 从第 ${from} 句开始` : '');
    window.Views.show(window.Views.viewSession);
    updateProgress();

    // Render the gesture gate first: iOS only allows speech from a user gesture,
    // so the intro button must be tappable without waiting on voice discovery.
    stage.replaceChildren(introCard(article, from, sentences.length));
    document.getElementById('introGo').addEventListener('click', () => playCurrent(false));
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
    cancelAutoFinish();
    S.playId += 1;
    Synth.cancel();
    S.running = false;
    /* State.running gates 练习记录 and the 课文列表 back button. backToLibrary()
       clears it, but ending at the summary does not go through there, so
       without this the two top-bar buttons stayed dead after every lesson. */
    State.running = false;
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
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      prev();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      skip();
    } else if (e.key === 'Escape') {
      finish(false);
    }
  }

  document.addEventListener('keydown', handleKey);
  wireTune();

  window.Session = {
    start, finish, prev, skip, pause, resume,
    // Live state, read at call time. `state: S` handed out the object itself,
    // and any future reassignment of S would silently desync every consumer.
    get state() { return S; },
  };
})();
