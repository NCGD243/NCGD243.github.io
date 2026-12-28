/* Session engine: sentence dictation -> summary */
(function () {
  const { State, splitSentences, repeatCount, markDone, savePosition, unitLabel } = window.AppState;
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
    /* 重复读 is a second, optional pass. The first one is compulsory -- the
       reader has to hear the line its full repeat count before the button
       unlocks, otherwise "am I on pass 1 or 2?" becomes guesswork. passive =
       an extra pass is running: the auto-advance is held back until it ends. */
    extra: 0,           // repeats of the passive pass still to speak (0 = not in one)
    extraTotal: 0,      // what 重复读 asked for, for the readout
    passive: false,
    passiveAuto: true,  // come out of the passive pass on my own (auto/silent mode)
    silenceTimer: 0,    // silent mode: the pending "one reading takes N ms" timer
    silenceResolve: null,
    stats: { sentences: 0, plays: 0 },
  };

  /* ---------------- stage builders ---------------- */
  function cellSize(perRow, rows) {
    const avail = Math.min(window.innerWidth, 1280) - (window.innerWidth < 760 ? 60 : 120);
    const stageH = Math.max(280, window.innerHeight - 230);
    const byW = Math.floor((Math.min(avail, 560) - 44) / perRow) - 6;
    const byH = Math.floor(stageH / (rows || 3)) - 10;
    return Math.max(22, Math.min(74, byW, byH));
  }

  function buildCells(count, opts = {}) {
    const cells = document.createElement('div');
    cells.className = 'cells';
    cells.id = 'cells';
    const perRow = opts.perRow || Math.max(3, Math.min(16, Number(State.settings.perRow) || 8));
    const size = opts.size || cellSize(perRow, opts.rows);
    cells.style.gridTemplateColumns = `repeat(${perRow}, ${size}px)`;
    cells.style.setProperty('--cell', size + 'px');
    for (let i = 0; i < count; i++) {
      const c = document.createElement('div');
      c.className = 'cell';
      cells.append(c);
    }
    return cells;
  }

  function sentencePanel(chars) {
    const wrap = document.createElement('div');
    wrap.className = 'grid-paper';
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:16px;font-size:12px;color:var(--ink-3);letter-spacing:.1em';
    head.innerHTML = `<span id="sentLabel">第 1 ${unitLabel()}</span><span id="sentMeta" style="letter-spacing:.04em"></span>`;
    const perRow = Math.max(3, Math.min(16, Number(State.settings.perRow) || 8));
    // A grouped 段 can be longer than the old fixed three rows: add rows as
    // needed and shrink the cells to keep the whole sheet inside the stage.
    const rows = Math.max(3, Math.ceil((chars || 0) / perRow));
    const cells = buildCells(perRow * rows, { rows });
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
      mk(isLast() ? `▶ 开始最后${unitLabel()}` : '▶', 'seal', () => playCurrent(), 'Space');
      mk('调整参数', '', () => document.getElementById('btnTune').click());
      spacer();
      mk('结束', '', () => finish(false), 'Esc');
      return;
    }
    /* 重复读 sits right after the sentence steppers, where the reader looks for
       it. It stays on screen (greyed out) instead of appearing halfway through
       the lesson: a control that pops into existence moves its neighbours. */
    const repeatBtn = () => mk('重复读', '', () => repeatExtra(), 'R', !canRepeat());
    const fwdBtn = () => mk(isLast() ? '完成' : `下一${unitLabel()}`, isLast() ? 'seal' : '', () => skip(), '→',
      S.extra > 0);
    if (!S.running) {
      mk('▶', 'seal', () => resume(), 'Space');
      mk(`上一${unitLabel()}`, '', () => prev(), '←', !canPrev());
      repeatBtn();
      fwdBtn();
      spacer();
      mk('结束听写', '', () => finish(false), 'Esc');
      return;
    }
    mk('❙❙ 暂停', 'primary', () => pause(), 'Space');
    mk(`上一${unitLabel()}`, '', () => prev(), '←', !canPrev());
    repeatBtn();
    fwdBtn();
    spacer();
    mk('结束', '', () => finish(false), 'Esc');
  }

  /** True while the sentence has a reading in flight -- either a compulsory
      pass or the extra one. Nothing may be re-queued on top of that. */
  function busy() {
    return S.running || S.awaitingStart || S.extra > 0;
  }

  /** True when 重复读 may be pressed: the compulsory pass has been heard in
      full, and no other reading is in flight. */
  function canRepeat() {
    return !!S.queue.length && !busy() && S.extraTotal === 0;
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

  /** Where the sentence being read starts its numbering: the compulsory pass is
      1..N, 重复读 continues N+1.. . Shared by the label, the waiting hint and the
      idle readout so all three always agree. */
  function passCount() {
    const item = currentItem();
    return (item ? item.repeat : 0) + S.extraTotal;
  }
  function passNo() {
    const item = currentItem();
    if (!item) return 0;
    return S.extra > 0 ? item.repeat + (S.extraTotal - S.extra) + 1 : item.repeat;
  }

  function buildStage(item) {
    /* item.text is what gets spoken; item.plain is the same line without the
       pronunciation hints, which is what the reader sees and counts. */
    const shown = item.plain || item.text;
    stage.replaceChildren(sentencePanel(shown.replace(/\s/g, '').length));
    const no = Math.min(S.index + 1, S.sentenceCount);
    document.getElementById('sentLabel').innerHTML = ratioBar(no, S.sentenceCount, unitLabel());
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
    /* A new sentence starts a clean slate: whatever 重复读 asked for on the
       previous line belonged to that line. */
    S.extra = 0;
    S.extraTotal = 0;
    S.passive = false;
    S.passiveAuto = true;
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
      S.running = false;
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
      S.running = false;
      S.waiting = true;
      markWaiting();
      renderControls();   // this is where 重复读 unlocks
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
    autoFinishLast();
  }

  /** Manual mode, last sentence: don't strand the reader on a dead 下一句
      button. Give them the gap to finish writing, then go to the summary by
      themselves. Skipped if they hit 上一句 / 下一句 / 暂停 in the meantime, and
      held off entirely while a 重复读 pass is queued -- it would cut it short. */
  function autoFinishLast() {
    if (State.settings.mode !== 'manual') return;
    if (S.index !== S.queue.length - 1) return;
    S.finishing = true;
    renderControls();   // flip 下一句 -> 完成 now that the last line is read
    const linger = Math.max(1500, Number(State.settings.gap) * 1000 * 2);
    S.finishTimer = setTimeout(() => {
      if (S.finishing && S.waiting && !S.paused && S.extra === 0 && State.article) {
        S.finishing = false;
        finish(true);
      }
    }, linger);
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
    const done = `读 ${passCount()} 遍`;
    if (!canRepeat()) {
      meta.textContent = done + (isLast()
        ? ' · 写好后稍等就会进入完成页'
        : ` · 写好后按 → 进入下一${unitLabel()}`);
      return;
    }
    /* Unlocked: say so in place of the instruction. R would be easier to type
       but a phone has no keyboard, and this is exactly the moment the reader
       is looking at this line. */
    meta.textContent = done + ' · 想再听一遍可按「重复读」';
  }

  /** Silent mode's stand-in for a reading: the time a sentence takes to speak,
      scaled by the reader's speed. Was `Math.max(1.4, len * 0.55)` -- a floor of
      1.4 s per repeat regardless of length. */
  function silentMs(item) {
    const chars = (item.plain || item.text).replace(/\s/g, '').length;
    const wpm = Number(State.settings.wpm) || 120;
    return Math.max(1400, (chars * 60000) / (wpm * 1.6));
  }

  /** Wait out one silent reading. Pausing must cut this short: Synth.silence()
      resolves ok:false when its timer is cancelled, which the caller reads as
      "interrupted" and stops on -- correct, but the promise stays pending until
      the timer would have fired, so 重复读 kept reading `running` for a whole
      minute after the reader had paused the short silence of the first floor. */
  function silentWait(item) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        S.silenceTimer = 0;
        S.silenceResolve = null;   // nothing left to cut
        resolve(true);
      }, silentMs(item));
      S.silenceTimer = timer;
      S.silenceResolve = () => { S.silenceResolve = null; resolve(false); };
    });
  }

  function cutSilence() {
    if (!S.silenceTimer) return;
    clearTimeout(S.silenceTimer);
    S.silenceTimer = 0;
    const done = S.silenceResolve;
    S.silenceResolve = null;
    if (done) done();
  }

  /** Play the sentence at S.index its compulsory `item.repeat` times, back to
      back.

      speak() resolves ok:false for two very different reasons: the engine could
      not speak (stop -- the sentence is unreadable), or the reading was
      interrupted (stop -- but it was interrupted by the reader, so of course we
      don't restart). Either way this loop's caller has to tell whether the
      interruption means "somebody else is playing now". That is what `mine` is
      for: it is the playId of the playCurrent() that started this run.

      Returns true only when the whole count was actually spoken. That return
      value is what keeps 重复读 locked: pressing it halfway through pass 2 of 3
      is exactly the confusion it exists to prevent. */
  async function runItem(item, silent, mine) {
    const gap = Math.max(0, Number(State.settings.gap) || 0);
    const meta = document.getElementById('sentMeta');
    S.stats.plays += item.repeat;
    for (let i = 0; i < item.repeat; i++) {
      if (S.paused || mine !== S.playId) return false;
      if (meta) meta.innerHTML = ratioBar(i + 1, item.repeat, '遍');
      const ok = silent
        ? await silentWait(item)
        : (await Synth.speak(item.text, { gap: i === item.repeat - 1 ? gap : Math.max(0.35, gap * 0.6) })).ok;
      if (!ok) return false;
    }
    return true;
  }

  /** 重复读: one more full pass over the compulsory repetitions, spoken while
      the reader keeps waiting on the same sentence. Numbering continues
      (compulsory 3 -> 4/4), so "which pass am I hearing" stays unambiguous.
      Only reachable when canRepeat() says the compulsory pass is done. */
  async function repeatExtra() {
    if (!canRepeat()) return;
    const item = currentItem();
    if (!item) return;

    S.playId += 1;          // any stale reading is no longer ours
    Synth.cancel();
    const mine = S.playId;
    cancelAutoFinish();     // it would close the summary mid-pass on the last line

    S.extra = item.repeat;
    S.extraTotal = item.repeat;
    S.passive = true;
    S.passiveAuto = State.settings.mode !== 'manual';
    S.paused = false;
    S.waiting = false;
    S.running = true;
    S.stats.plays += item.repeat;
    renderControls();       // 下一句 off, 重复读 back to locked
    paintPassive(item.repeat);   // show 4/4 from the first syllable, not after it
    await runPassive();
  }

  /** Speak the repeats 重复读 still owes (S.extra), then hand control back.
      Shared by 重复读 and by 继续 after a pause during the pass. */
  async function runPassive() {
    const item = currentItem();
    if (!item || !S.passive) return;
    const silent = State.settings.mode === 'silent';
    const gap = Math.max(0, Number(State.settings.gap) || 0);
    const meta = document.getElementById('sentMeta');
    const count = S.extraTotal;
    const mine = S.playId;

    while (S.extra > 0) {
      if (S.paused || mine !== S.playId || !S.passive) return;
      const i = count - S.extra;           // 0-based within the passive pass
      if (meta) meta.innerHTML = ratioBar(item.repeat + i + 1, item.repeat + count, '遍');
      const ok = silent
        ? await silentWait(item)
        : (await Synth.speak(item.text, { gap: S.extra === 1 ? gap : Math.max(0.35, gap * 0.6) })).ok;
      if (!ok) return;
      S.extra = Math.max(0, S.extra - 1);
    }
    /* Stop now rather than wait to be bumped: the reader may press 暂停 the
       instant the last syllable ends, and a late playId bump would throw that
       pause away. */
    S.playId += 1;
    endPassive();
  }

  /** Show the passive pass as a locked state: the reader can see it is still
      reading, the controls they could otherwise mash are greyed out. */
  function paintPassive(prevCount) {
    const meta = document.getElementById('sentMeta');
    if (meta) meta.innerHTML = ratioBar(prevCount + 1, prevCount + S.extraTotal, '遍');
    renderControls();
  }

  /** Come out of 重复读: back to "read, write, press →" with both buttons live.
      In auto mode the reader had already lost the auto-advance to the pass, so
      give it back; on the last line manual mode re-arms its auto-finish. */
  function endPassive() {
    S.extra = 0;
    S.passive = false;
    S.running = false;
    S.waiting = true;
    markWaiting();
    renderControls();
    if (S.passiveAuto && State.settings.mode === 'auto' && !S.paused) {
      S.passiveAuto = false;
      next();
      return;
    }
    S.passiveAuto = true;
    autoFinishLast();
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
    /* 下一句 is greyed out during the passive pass, but the → key and a fast
       double-tap can still get here. Leaving first keeps it from cutting in. */
    if (S.passive) endPassive();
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
    S.extra = 0;        // the extra pass belonged to the sentence we are leaving
    S.extraTotal = 0;
    S.passive = false;
    S.passiveAuto = true;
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
    cutSilence();     // otherwise the silent reading runs out its full length first
    /* Pausing holds the rest of the passive pass, it doesn't throw it away:
     继续 speaks the remaining repeats, then hands back the normal waiting
     state with 重复读 unlocked. */
    if (S.passive) {
      S.playId += 1;
      Synth.cancel();
      S.paused = true;
      S.running = false;
      S.waiting = false;
      renderControls();
      return;
    }
    S.playId += 1;
    Synth.cancel();
    S.paused = true;
    S.running = false;
    renderControls();
  }

  /** Called by 继续. Three different pauses resume differently: mid-sentence,
      mid-passive (finish the repeats), or on the last sentence (re-arm the
      auto-finish, or a reader who paused to finish writing would be stuck). */
  async function resume() {
    if (!S.queue.length) return;
    if (S.passive && S.extra > 0) {
      S.paused = false;
      paintPassive(S.extraTotal - S.extra);
      await runPassive();
      return;
    }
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
      <p>屏幕上不会出现原文。听清${unitLabel()}，再在田字格里写下来；内容越长，读的遍数越多。</p>
      <div class="meta">
        <div><b>${remaining}</b>${startAt > 1 ? ` ${unitLabel()}待写` : (unitLabel() === '句' ? '句子' : '段')}</div>
        <div><b>${startAt > 1 ? `第 ${startAt}` : '第 1'}</b>${unitLabel()}开始</div>
        <div><b>${est.seconds < 90 ? '<2' : Math.round(est.seconds / 60)}</b>分钟</div>
      </div>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button class="btn btn-primary" id="introGo" type="button">${startAt > 1 ? `从第 ${startAt} ${unitLabel()}开始` : `开始第一${unitLabel()}`}</button>
        <button class="btn btn-quiet" id="introTune" type="button">调整参数</button>
      </div>
      <p class="touch-hint">点底部的「暂停 / 上一${unitLabel()} / 下一${unitLabel()}」即可操作，无需键盘。</p>`;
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
    S.extra = 0;
    S.extraTotal = 0;
    S.passive = false;
    S.passiveAuto = true;
    cancelAutoFinish();
    cutSilence();   // a silent reading left over from the previous lesson
    S.stats = { sentences: S.sentenceCount - S.index, plays: 0 };
    S.startedAt = Date.now();
    document.documentElement.dataset.wpm = State.settings.wpm;
    sessLesson.textContent = article.title;
    sessBook.textContent = `${State.book.grade} 年级${State.book.volume}册 · 共 ${sentences.length} ${unitLabel()}`
      + (S.index > 0 ? ` · 从第 ${from} ${unitLabel()}开始` : '');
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
    cutSilence();   // ending mid-reading: don't let its timer call endPassive() later
    S.playId += 1;
    Synth.cancel();
    S.running = false;
    /* State.running gates 练习记录 and the 课文列表 back button. backToLibrary()
       clears it, but ending at the summary does not go through there, so
       without this the two top-bar buttons stayed dead after every lesson. */
    State.running = false;
    S.paused = false;
    S.awaitingStart = false;
    S.extra = 0;
    S.extraTotal = 0;
    S.passive = false;
    S.passiveAuto = true;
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
    } else if (e.key === 'r' || e.key === 'R') {
      /* Only once the compulsory pass is done (canRepeat lets repeatExtra
         no-op otherwise). The same word doubles as the button's key badge. */
      e.preventDefault();
      repeatExtra();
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
