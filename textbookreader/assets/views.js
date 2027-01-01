/* Views: library, lesson text, settings, summary, answer */
(function () {
  const { State, formatSentences, estimate, doneCount, getEntry, loadProgress, progressSummary, clearProgress, hanziOnly } = window.AppState;
  const viewLibrary = document.getElementById('viewLibrary');
  const viewText = document.getElementById('viewText');
  const viewSettings = document.getElementById('viewSettings');
  const viewSummary = document.getElementById('viewSummary');
  const viewProgress = document.getElementById('viewProgress');
  const viewAnswer = document.getElementById('viewAnswer');
  const viewSessionEl = document.getElementById('viewSession');
  const grid = document.getElementById('articleGrid');
  const gradeTabs = document.getElementById('gradeTabs');
  const volumeTabs = document.getElementById('volumeTabs');
  const searchInput = document.getElementById('searchInput');
  const volumeTitle = document.getElementById('volumeTitle');
  const volumeInfo = document.getElementById('volumeInfo');
  const btnBack = document.getElementById('btnBack');
  const search = { q: '' };

  const GRADES = [4, 5, 6, 7, 8];
  const VOLS = ['上', '下'];

  function currentBook(grade, volume) {
    return State.books.find((b) => b.grade === grade && b.volume === volume);
  }

  function show(view) {
    // viewSessionEl must be in this list: without it the dictation screen stayed
    // on the page and the summary simply stacked 800-odd px below it, so 结束
    // looked like a no-op until you scrolled down.
    [viewLibrary, viewText, viewSummary, viewProgress, viewAnswer, viewSessionEl]
      .forEach((v) => { if (v) v.classList.add('hidden'); });
    view.classList.remove('hidden');
    if (view === viewProgress || view === viewAnswer) btnBack.classList.add('hidden');
    else btnBack.classList.toggle('hidden', view !== viewText);
    document.body.classList.toggle('in-session', view === viewSessionEl);
    document.body.classList.toggle('in-answer', view === viewAnswer);
    // Jump, don't glide: the body's overflow flips back on in this same frame,
    // and a smooth scroll started here is frequently dropped entirely.
    if (view !== viewSessionEl) {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    }
  }

  function fmtTime(sec) {
    if (sec < 90) return '<1';
    return String(Math.round(sec / 60));
  }

  function renderTabs() {
    gradeTabs.replaceChildren();
    GRADES.forEach((g) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `${g} 年级`;
      b.setAttribute('aria-pressed', String(State.grade === g));
      b.addEventListener('click', () => {
        State.grade = g;
        if (!currentBook(g, State.volume)) State.volume = '上';
        renderTabs();
        loadCurrent();
      });
      gradeTabs.append(b);
    });
    volumeTabs.replaceChildren();
    VOLS.forEach((v) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = v === '上' ? '上册' : '下册';
      b.setAttribute('aria-pressed', String(State.volume === v));
      b.addEventListener('click', () => {
        State.volume = v;
        renderTabs();
        loadCurrent();
      });
      volumeTabs.append(b);
    });
  }

  let loadSeq = 0;
  async function loadCurrent() {
    if (!State.books || !State.books.length) return;
    let book = currentBook(State.grade, State.volume);
    if (!book) {
      book = State.books[0];
      State.grade = book.grade;
      State.volume = book.volume;
      renderTabs();
    }
    const seq = ++loadSeq;
    if (!book) { grid.innerHTML = '<p class="note">该册暂无内容。</p>'; return; }
    volumeTitle.textContent = `${State.grade} 年级${State.volume === '上' ? '上册' : '下册'}`;
    volumeInfo.textContent = `共 ${book.count} 课`;
    grid.replaceChildren();
    for (let i = 0; i < 4; i++) {
      const sk = document.createElement('div');
      sk.style.cssText = 'height:132px;border-radius:12px;background:var(--paper-2);border:1px solid var(--line);opacity:.55';
      grid.append(sk);
    }
    try {
      const arts = await window.AppState.loadArticles(book);
      if (seq !== loadSeq) return;
      renderGrid(arts);
      fillVolumeDone(book);
    } catch (e) {
      grid.innerHTML = `<p class="note">课文加载失败：${e.message}</p>`;
    }
  }

  /** "已练 12 / 33 课" under the volume title. Appended in one place so repeated
      renders (tab switch, reload after a session) never stack duplicates.
      The ratio is drawn as a bar followed by the same numbers, in a fixed shape:
      ——— 5/33 课 */
  function fillVolumeDone(book) {
    const prev = volumeInfo.querySelector('.vol-done');
    if (prev) prev.remove();
    const arts = State.articles || [];
    const done = arts.filter((a) => doneCount(a.id, book.file)).length;
    if (!done) return;
    const span = document.createElement('span');
    span.className = 'vol-done';
    span.innerHTML = ` · 已练 ${progressBar(done, arts.length, '课')}`;
    volumeInfo.append(span);
  }

  /** A thin inline bar followed by its own figures: "——— 5/33 课".
      One shape everywhere: bar, the numbers, then the unit. The unit is optional
      only because some places have no natural one. */
  function progressBar(done, total, unit) {
    const pct = total ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
    const text = `${done}/${total}${unit ? ' ' + unit : ''}`;
    return `<span class="ratio" role="img" aria-label="${text}" title="${text}">`
      + `<span class="ratio-bar"><i style="width:${pct}%"></i></span>`
      + `<span class="ratio-num">${text}</span></span>`;
  }

  function renderGrid(arts) {
    grid.replaceChildren();
    const bookFile = State.book ? State.book.file : '';
    const q = search.q.trim();
    const list = q
      ? arts.filter((a) => a.title.includes(q) || (a.author || '').includes(q) || a.text.includes(q))
      : arts;
    if (!list.length) {
      grid.innerHTML = '<p class="note" style="color:var(--ink-3)">没有找到匹配的课文。</p>';
      return;
    }
    list.forEach((a) => {
      const n = arts.indexOf(a) + 1;
      const sents = formatSentences(a.text).length;
      const entry = getEntry(a.id, bookFile);
      const done = entry ? entry.n : 0;
      // lastPos is the sentence we were on, 1-based; anything past the end means finished.
      const resume = entry && entry.lastPos && entry.lastPos < sents ? entry.lastPos : 0;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'card' + (done ? ' done' : '');
      card.innerHTML = `
        <span class="no">第 ${String(n).padStart(2, '0')} 课</span>
        <span class="t"></span>
        <span class="a"></span>
        <span class="foot">
          <span>${sents} 句</span>
          <span>·</span>
          <span>${hanziOnly(a.text).length} 字</span>
          ${done
            ? `<span style="margin-left:auto" class="done">✓ 已练 ${done} 次</span>`
            : ''}
        </span>
        ${resume ? `<span class="resume">上次写到第 ${resume} 句</span>` : ''}`;
      card.querySelector('.t').textContent = a.title;
      card.querySelector('.a').textContent = a.author || '';
      card.addEventListener('click', () => openText(a, n));
      grid.append(card);
    });
  }

  /* ---------------- Progress ---------------- */
  const BOOK_ORDER = () => (State.books || []).slice();

  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return sec + ' 秒';
    const m = Math.round(sec / 60);
    if (m < 60) return m + ' 分钟';
    const h = Math.floor(m / 60);
    return `${h} 小时 ${m % 60} 分`;
  }

  function fmtAgo(ts) {
    if (!ts) return '—';
    const d = Math.floor((Date.now() - ts) / 86400000);
    if (d <= 0) return '今天';
    if (d === 1) return '昨天';
    if (d < 7) return d + ' 天前';
    const t = new Date(ts);
    return `${t.getMonth() + 1} 月 ${t.getDate()} 日`;
  }

  /** Cached title lookups so the record view does not need to reload every volume. */
  const titleCache = new Map();
  async function titlesFor(book) {
    if (titleCache.has(book.file)) return titleCache.get(book.file);
    let data = [];
    try {
      const res = await fetch(`data/${encodeURIComponent(book.file)}`, { cache: 'force-cache' });
      if (res.ok) data = await res.json();
    } catch (e) { /* offline: fall back to the id */ }
    const map = {};
    data.forEach((a, i) => { map[a.id] = { title: a.title, n: i + 1 }; });
    titleCache.set(book.file, map);
    return map;
  }

  function bookKeyFor(key) {
    // records key off "<book file>/<article id>"; the book file maps straight back.
    const file = String(key || '').split('/')[0];
    return BOOK_ORDER().find((b) => b.file === file) || null;
  }

  async function renderProgress() {
    const prog = loadProgress();
    // Pre-migration bare-id records are folded into their "<file>/<id>" twin below.
    const keys = Object.keys(prog).filter((k) => k.includes('/'));
    const stats = progressSummary();
    const books = BOOK_ORDER();
    const totalLessons = books.reduce((s, b) => s + (b.count || 0), 0);

    document.getElementById('pgLessons').textContent = stats.lessons;
    document.getElementById('pgSessions').textContent = stats.sessions;
    document.getElementById('pgTime').textContent = stats.seconds ? fmtClock(stats.seconds) : '—';
    document.getElementById('pgLast').textContent = fmtAgo(stats.last);
    document.getElementById('pgSub').textContent = keys.length
      ? `共练过 ${stats.lessons} 课（全书 ${totalLessons} 课），完成 ${stats.sessions} 次听写`
      : '还没有练习记录';
    document.getElementById('btnProgressClear').classList.toggle('hidden', !keys.length);

    const host = document.getElementById('pgBooks');
    host.replaceChildren();

    if (!keys.length) {
      const empty = document.createElement('div');
      empty.className = 'pg-empty';
      empty.innerHTML = '<p>还没有开始练习。</p><span>任选一篇课文开始听写，完成的记录会出现在这里。</span>';
      host.append(empty);
      return;
    }

    // Bucket records by volume; anything with an unrecognised prefix still gets
    // an entry so a record is never silently lost.
    const buckets = new Map();
    keys.forEach((key) => {
      const book = bookKeyFor(key);
      const id = key.slice(String(key).indexOf('/') + 1);
      const bkey = book ? book.file : '__unknown';
      if (!buckets.has(bkey)) buckets.set(bkey, { book, items: [] });
      buckets.get(bkey).items.push({ id, entry: prog[key] });
    });

    const orderedKeys = [
      ...books.filter((b) => buckets.has(b.file)).map((b) => b.file),
      ...(buckets.has('__unknown') ? ['__unknown'] : []),
    ];

    for (const key of orderedKeys) {
      const { book, items } = buckets.get(key);
      const titles = book ? await titlesFor(book) : {};
      items.sort((x, y) => (y.entry.last || 0) - (x.entry.last || 0));

      const sec = document.createElement('section');
      sec.className = 'pg-book';
      const doneN = items.length;
      const total = book ? book.count : doneN;
      const pct = total ? Math.round((doneN / total) * 100) : 0;
      sec.innerHTML = `
        <div class="pg-book-head">
          <h3>${book ? `${book.grade} 年级${book.volume === '上' ? '上册' : '下册'}` : '其他记录'}</h3>
          <span class="pg-book-meta">${progressBar(doneN, total, '课')}</span>
          <div class="pg-bar"><i style="width:${pct}%"></i></div>
        </div>`;

      const rows = document.createElement('div');
      rows.className = 'pg-rows';
      items.forEach(({ id, entry }) => {
        const meta = titles[id] || { title: id, n: 0 };
        const row = document.createElement('div');
        row.className = 'pg-row';
        row.innerHTML = `
          <span class="no">${meta.n ? String(meta.n).padStart(2, '0') : '—'}</span>
          <span class="t"></span>
          <span class="pg-tags">
            ${entry.n
              ? `<span class="tag"><em>完成</em><b>${entry.n}</b> 次</span>`
              : '<span class="tag tag-none">未完成</span>'}
            <span class="tag"><em>最好</em>${entry.best ? fmtClock(entry.best) : '—'}</span>
            <span class="tag tag-when"><em>最近</em>${fmtAgo(entry.last)}</span>
          </span>`;
        row.querySelector('.t').textContent = meta.title;
        row.addEventListener('click', () => pickArticle(book, id));
        rows.append(row);
      });
      sec.append(rows);
      host.append(sec);
    }
  }

  /** Jump from a record straight into that lesson's setup sheet. */
  async function pickArticle(book, articleId) {
    if (!book) return;
    if (State.book !== book || !State.articles || !State.articles.some((a) => a.id === articleId)) {
      State.grade = book.grade;
      State.volume = book.volume;
      renderTabs();
      await window.AppState.loadArticles(book);
    }
    const art = (State.articles || []).find((a) => a.id === articleId);
    if (!art) return;
    openText(art, State.articles.indexOf(art) + 1);
  }

  function openProgress() {
    show(viewProgress);
    renderProgress();
  }

  /* ---------------- Lesson text & settings ---------------- */
  const s = State.settings;
  const els = {
    book: document.getElementById('txtBook'),
    title: document.getElementById('txtTitle'),
    sub: document.getElementById('txtSub'),
    body: document.getElementById('txtBody'),
    preview: document.getElementById('setupPreview'),
  };

  /* Settings -> DOM wiring. Each row is [key, rangeId, numberId, valueId];
     min/max/step all come from AppState.LIMITS so the two inputs can never
     disagree (they used to: the slider capped at 240 while the box allowed 400). */
  const sliders = [
    ['wpm', 'rWpm', 'nWpm', 'vWpm'],
    ['minCount', 'rMin', 'nMin', 'vMin'],
    ['factor', 'rFactor', 'nFactor', 'vFactor'],
    ['gap', 'rGap', 'nGap', 'vGap'],
    ['perRow', 'rChars', 'nChars', 'vChars'],
  ];

  function paintRange(input) {
    const min = Number(input.min), max = Number(input.max), val = Number(input.value);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--fill', Math.max(0, Math.min(100, pct)) + '%');
  }

  function fmtSetting(key, value) {
    const lim = window.AppState.LIMITS[key];
    const d = lim ? lim.decimals : 0;
    return key === 'gap' ? `${Number(value).toFixed(d)} 秒` : Number(value).toFixed(d);
  }

  /** Push one clamped value into State + both inputs + the readout. */
  function syncSlider(key, raw) {
    const { clampSetting } = window.AppState;
    const [, rId, nId, vId] = sliders.find((x) => x[0] === key);
    const r = document.getElementById(rId), n = document.getElementById(nId), v = document.getElementById(vId);
    const value = clampSetting(key, raw);
    r.value = String(value);
    n.value = String(value);
    paintRange(r);
    v.textContent = fmtSetting(key, value);
    s[key] = value;
    window.AppState.saveSettings();
    document.documentElement.dataset.wpm = s.wpm;
    updateSetupInfo();
    return value;
  }

  /** Mirror the canonical limits onto the actual input attributes. */
  function applyLimits() {
    for (const [key, rId, nId] of sliders) {
      const lim = window.AppState.LIMITS[key];
      if (!lim) continue;
      for (const id of [rId, nId]) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.min = lim.min;
        el.max = lim.max;
        el.step = lim.step;
      }
    }
  }

  function wireSliders() {
    applyLimits();
    for (const [key, rId, nId] of sliders) {
      const r = document.getElementById(rId), n = document.getElementById(nId);
      if (!r || !n) continue;
      // While dragging, follow the slider exactly -- no re-snap, so it never fights the thumb.
      r.addEventListener('input', () => {
        const value = window.AppState.clampSetting(key, r.value);
        const v = document.getElementById(sliders.find((x) => x[0] === key)[3]);
        n.value = String(value);          // keep the number box in step with the thumb
        paintRange(r);
        v.textContent = fmtSetting(key, value);
        s[key] = value;
        window.AppState.saveSettings();
        document.documentElement.dataset.wpm = s.wpm;
        updateSetupInfo();
      });
      r.addEventListener('change', () => syncSlider(key, r.value));

      // Typing is free-form until committed, so a half-typed "1" is not
      // rewritten under the cursor; Enter/blur then clamps and snaps.
      n.addEventListener('input', () => {
        const v = Number(n.value);
        if (n.value === '' || !Number.isFinite(v)) return;
        const { clampSetting } = window.AppState;
        const lim = window.AppState.LIMITS[key];
        // still inside range: preview live; outside: wait for commit
        if (v >= lim.min && v <= lim.max) syncSlider(key, v);
      });
      n.addEventListener('blur', () => syncSlider(key, n.value));
      n.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); n.blur(); }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const lim = window.AppState.LIMITS[key];
          const delta = (e.key === 'ArrowUp' ? 1 : -1) * lim.step * (e.shiftKey ? 10 : 1);
          syncSlider(key, Number(n.value || s[key]) + delta);
        }
      });
    }
  }
  wireSliders();

  document.querySelectorAll('#modeSeg button').forEach((b) => {
    b.addEventListener('click', () => {
      s.mode = b.dataset.mode;
      document.querySelectorAll('#modeSeg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      window.AppState.saveSettings();
      updateSetupInfo();
    });
  });

  function updateSetupInfo() {
    const modeText = s.mode === 'auto' ? '自动连读' : s.mode === 'manual' ? '每句手动开始' : '静音计时（不使用语音）';
    els.preview.innerHTML =
      `每句至少读 <b>${s.minCount}</b> 遍，并按句长追加（每字 <b>${Number(s.factor).toFixed(2)}</b> 遍）；` +
      `语速 <b>${s.wpm}</b> 字/分，遍与遍之间停 <b>${Number(s.gap).toFixed(1)}</b> 秒。` +
      `<br>方式：<b>${modeText}</b>；每行 <b>${s.perRow}</b> 个田字格；改动立即生效。`;
    const hint = document.getElementById('voiceHint');
    hint.textContent = s.mode === 'silent'
      ? '静音模式：按节奏停顿，供你默写'
      : (window.Synth && window.Synth.supported ? (window.Synth.voice ? `语音：${window.Synth.voice.name}` : '使用系统中文语音') : '此浏览器不支持语音，将按节奏静音计时');
  }

  /* ---- 起始句 ---- */
  const startEl = () => document.getElementById('nStart');

  /** Last recorded position for the lesson on screen, as a 1-based sentence. */
  function resumePoint() {
    if (!State.article) return 0;
    const entry = getEntry(State.article.id, State.book ? State.book.file : '');
    const total = estimate(State.article).sentences;
    const pos = entry && entry.lastPos ? Number(entry.lastPos) : 0;
    // lastPos is the sentence the reader was on; anything past the end means done.
    return pos && pos < total ? pos : 0;
  }

  /** Clamp and reflect the start-sentence input, and enable/disable 续读. */
  function syncStartField() {
    const input = startEl();
    if (!input || !State.article) return;
    const total = estimate(State.article).sentences;
    input.max = String(total);
    const raw = Number(input.value) || 1;
    const value = Math.max(1, Math.min(total || 1, Math.round(raw)));
    input.value = String(value);
    document.getElementById('startTotal').textContent = `共 ${total} 句`;
    const resume = resumePoint();
    const hint = document.getElementById('startHint');
    hint.innerHTML = resume ? `上次写到第 <b>${resume}</b> 句` : '从头开始';
    const btnR = document.getElementById('btnStartResume');
    btnR.disabled = !resume;
    btnR.textContent = resume ? `续读第 ${resume} 句` : '续读';
    return value;
  }

  /** Sentence number the next dictation should begin at. */
  function startSentence() {
    const input = startEl();
    if (!input || !State.article) return 1;
    const total = estimate(State.article).sentences;
    return Math.max(1, Math.min(total || 1, Math.round(Number(input.value) || 1)));
  }

  (function wireStartField() {
    const input = startEl();
    if (!input) return;
    input.addEventListener('blur', syncStartField);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        input.value = String((Number(input.value) || 1) + (e.key === 'ArrowUp' ? 1 : -1));
        syncStartField();
      }
    });
    document.getElementById('btnStartResume').addEventListener('click', () => {
      const p = resumePoint();
      if (!p) return;
      input.value = String(p);
      syncStartField();
    });
    document.getElementById('btnStartFirst').addEventListener('click', () => {
      input.value = '1';
      syncStartField();
    });
  })();

  /** Step 1 of the flow: read the lesson text before dictation begins. */
  function openText(article, n) {
    State.article = article;
    document.documentElement.dataset.wpm = s.wpm;
    const est = estimate(article);
    els.book.textContent = `${State.grade} 年级${State.volume === '上' ? '上册' : '下册'} · 第 ${String(n).padStart(2, '0')} 课`;
    els.title.textContent = article.title;
    els.sub.textContent = `${article.author ? article.author + ' · ' : ''}共 ${est.sentences} 句 · ${est.chars} 个不同的字 · 预计 ${fmtTime(est.seconds)} 分钟`;
    // One line per dictation sentence so the preview matches what will be dictated.
    els.body.textContent = formatSentences(article.text || '').join('\n');
    // Default the start sentence to the recorded position, so "继续" is one click.
    const input = startEl();
    if (input) input.value = String(resumePoint() || 1);
    syncStartField();
    sliders.forEach(([key]) => syncSlider(key, s[key]));
    document.querySelectorAll('#modeSeg button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.mode === s.mode)));
    updateSetupInfo();
    show(viewText);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** All reading-speed and writing controls live here, reachable from any step. */
  function openSettings() {
    sliders.forEach(([key]) => syncSlider(key, s[key]));
    document.querySelectorAll('#modeSeg button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.mode === s.mode)));
    updateSetupInfo();
    viewSettings.classList.remove('hidden');
  }

  function closeSettings() {
    viewSettings.classList.add('hidden');
    document.documentElement.dataset.wpm = s.wpm;
  }

  /* ---------------- Summary ---------------- */
  let summaryArticle = null; // lesson the current summary belongs to, for 对答案

  function showSummary(summary) {
    document.getElementById('sumTitle').textContent = summary.title || '听写完成';
    document.getElementById('sumSub').textContent = `${summary.article} · ${summary.book}`;
    document.getElementById('sumSent').textContent = summary.sentences;
    document.getElementById('sumChars').textContent = summary.record && summary.record.entry ? summary.record.entry.n : '—';
    document.getElementById('sumPlays').textContent = summary.plays;
    document.getElementById('sumTime').textContent = summary.seconds < 90 ? '<2′' : `${Math.round(summary.seconds / 60)}′`;

    const xpEl = document.getElementById('sumXp');
    const xp = window.NCGD ? window.NCGD.getXP() : null;
    if (xp && (summary.xpGained > 0 || xp.total > 0)) {
      xpEl.classList.remove('hidden');
      xpEl.innerHTML = `本次获得 <b>+${summary.xpGained || 0} XP</b>`
        + `<span>累计 ${xp.total} XP · Lv.${xp.level} ${window.NCGD.getLevel(xp.total).name}</span>`;
    } else {
      xpEl.classList.add('hidden');
    }

    const stamp = document.getElementById('sumStamp');
    stamp.style.cssText = '';
    stamp.textContent = summary.title && summary.title.indexOf('完成') >= 0 ? '成' : '止';
    stamp.classList.toggle('aborted', !(summary.title && summary.title.indexOf('完成') >= 0));

    const rec = document.getElementById('sumRecord');
    const r = summary.record;
    rec.replaceChildren();
    if (r && r.entry) {
      const bits = [];
      bits.push(`这是第 <b>${r.entry.n}</b> 次练习这篇课文`);
      if (r.best && r.entry.best) bits.push(`<b>最快</b>一次`);
      else if (r.entry.best) bits.push(`最好用时 <b>${fmtClock(r.entry.best)}</b>`);
      if (!(summary.title || '').includes('完成')) bits.push('本次未记入完成次数');
      const p = document.createElement('p');
      p.className = 'sum-record' + (r.best ? ' best' : '');
      p.innerHTML = bits.join(' · ');
      rec.append(p);
    }

    renderAnswerSheet(summary.articleData);
    show(viewSummary);
  }

  /** The summary only needs to know which lesson to open; 对答案 renders on demand. */
  function renderAnswerSheet(article) {
    summaryArticle = article || null;
    const toggle = document.getElementById('btnAnswer');
    toggle.disabled = !summaryArticle;
    toggle.classList.toggle('hidden', !summaryArticle);
  }

  /* ---------------- Answer view (对答案) ----------------
     One line per sentence. Two levels of self-marking:
       - tap a single character to flag that character as written wrong;
       - tap the line number (or the line's blank area) to flag the whole sentence.
     Marks are self-checking only -- nothing is persisted, so reopening a lesson
     always starts from "everything correct". */
  const ans = { article: null, lines: [], wrongChars: new Set(), wrongLines: new Set() };

  const isHan = (ch) => /[\u3400-\u9fff\uf900-\ufaff]/.test(ch);
  const lineKey = (li, ci) => `${li}:${ci}`;

  function openAnswer(article) {
    if (!article) return;
    ans.article = article;
    ans.lines = formatSentences(article.text || '');
    ans.wrongChars = new Set();
    ans.wrongLines = new Set();
    document.getElementById('ansTitle').textContent = article.title || '';
    document.getElementById('ansSub').textContent = `${ans.lines.length} 句`;
    renderAnswerBody();
    updateAnswerTally();
    show(viewAnswer);
  }

  function renderAnswerBody() {
    const host = document.getElementById('ansBody');
    host.replaceChildren();
    if (!ans.article) return;

    const list = document.createElement('ol');
    list.className = 'ans-list';
    ans.lines.forEach((text, i) => {
      const li = document.createElement('li');
      li.className = 'ans-line';
      li.dataset.i = String(i);

      // The number doubles as the whole-sentence toggle, so a line can still be
      // written off in one tap without hunting character by character.
      const no = document.createElement('button');
      no.type = 'button';
      no.className = 'no';
      no.textContent = String(i + 1).padStart(2, '0');
      no.title = '整句写错';
      no.setAttribute('aria-pressed', 'false');
      no.setAttribute('aria-label', `第 ${i + 1} 句整句写错`);
      no.addEventListener('click', (e) => { e.stopPropagation(); toggleAnswerLine(i); });

      const txt = document.createElement('span');
      txt.className = 'txt';
      // one span per character so each can be flagged on its own
      Array.from(text).forEach((ch, ci) => {
        const s = document.createElement('span');
        s.className = 'ch' + (isHan(ch) ? ' han' : '');
        s.textContent = ch;
        s.dataset.ci = String(ci);
        if (isHan(ch)) {
          s.tabIndex = 0;
          s.setAttribute('role', 'button');
          s.setAttribute('aria-pressed', 'false');
          s.setAttribute('aria-label', `第 ${i + 1} 句第 ${ci + 1} 个字「${ch}」写错`);
          s.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleAnswerChar(i, ci);
          });
          s.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              toggleAnswerChar(i, ci);
            }
          });
        }
        txt.append(s);
      });

      // Tapping the line's own padding also flags the whole sentence.
      li.addEventListener('click', (e) => {
        if (e.target === li) toggleAnswerLine(i);
      });

      li.append(no, txt);
      list.append(li);
    });
    host.append(list);
  }

  function toggleAnswerChar(li, ci) {
    const key = lineKey(li, ci);
    if (ans.wrongChars.has(key)) ans.wrongChars.delete(key);
    else ans.wrongChars.add(key);
    const el = document.querySelector(`.ans-line[data-i="${li}"] .ch[data-ci="${ci}"]`);
    if (el) {
      const bad = ans.wrongChars.has(key);
      el.classList.toggle('bad', bad);
      el.setAttribute('aria-pressed', String(bad));
    }
    updateAnswerTally();
  }

  function toggleAnswerLine(i) {
    if (ans.wrongLines.has(i)) ans.wrongLines.delete(i);
    else ans.wrongLines.add(i);
    const li = document.querySelector(`.ans-line[data-i="${i}"]`);
    if (li) {
      const bad = ans.wrongLines.has(i);
      li.classList.toggle('wrong', bad);
      const no = li.querySelector('.no');
      if (no) no.setAttribute('aria-pressed', String(bad));
    }
    updateAnswerTally();
  }

  /* A sentence counts as correct only if neither it nor any of its characters
     is flagged, so the two marking levels agree with each other. */
  function sentenceWrong(i) {
    if (ans.wrongLines.has(i)) return true;
    const prefix = i + ':';
    for (const k of ans.wrongChars) if (k.startsWith(prefix)) return true;
    return false;
  }

  function updateAnswerTally() {
    const total = ans.lines.length;
    let right = 0;
    for (let i = 0; i < total; i++) if (!sentenceWrong(i)) right++;
    document.getElementById('ansRight').textContent = String(right);
    document.getElementById('ansTotal').textContent = String(total);
    const pct = total ? Math.round((right / total) * 100) : 0;
    const meter = document.getElementById('ansMeter');
    meter.style.width = pct + '%';
    meter.classList.toggle('perfect', total > 0 && right === total);
    meter.classList.toggle('low', total > 0 && pct < 60);

    const nChars = ans.wrongChars.size;
    const nLines = Array.from(ans.wrongLines).filter((i) => !hasWrongChars(i, ans.wrongChars)).length;
    const detail = [];
    if (nChars) detail.push(`${nChars} 个字`);
    if (nLines) detail.push(`${nLines} 整句`);
    document.getElementById('ansMarked').textContent = detail.length ? `已标：${detail.join(' · ')}` : '';
  }

  function hasWrongChars(i, set) {
    const prefix = i + ':';
    for (const k of set) if (k.startsWith(prefix)) return true;
    return false;
  }

  /** Clear every mark (the button reads 全部标为正确). */
  function setAllAnswerLines(ok) {
    if (ok) {
      ans.wrongChars = new Set();
      ans.wrongLines = new Set();
    } else {
      ans.wrongChars = new Set();
      ans.wrongLines = new Set(ans.lines.map((_, i) => i));
    }
    document.querySelectorAll('.ans-line').forEach((li) => {
      const i = Number(li.dataset.i);
      const bad = ans.wrongLines.has(i);
      li.classList.toggle('wrong', bad);
      const no = li.querySelector('.no');
      if (no) no.setAttribute('aria-pressed', String(bad));
      li.querySelectorAll('.ch.bad').forEach((c) => {
        c.classList.remove('bad');
        c.setAttribute('aria-pressed', 'false');
      });
    });
    updateAnswerTally();
  }

  function closeAnswer() {
    show(viewSummary);
  }

  searchInput.addEventListener('input', () => {
    search.q = searchInput.value;
    if (State.articles) renderGrid(State.articles);
  });

  function backToLibrary() {
    State.running = false;
    window.Synth.cancel();
    show(viewLibrary);
  }

  window.Views = {
    show, viewSession: viewSessionEl, renderTabs, loadCurrent, backToLibrary, showSummary,
    openText, openSettings, closeSettings, updateSetupInfo, startSentence,
    openProgress, renderProgress, renderGrid, clearProgress,
    openAnswer, closeAnswer, toggleAnswerChar, toggleAnswerLine, setAllAnswerLines, answerState: ans,
    viewLibrary, viewText, viewSettings, viewSummary, viewProgress, viewAnswer,
  };
})();
