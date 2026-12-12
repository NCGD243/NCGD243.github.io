/* Bootstrap */
(function () {
  const { State, loadSettings, loadBooks } = window.AppState;
  const $ = (id) => document.getElementById(id);

  function toast(msg, ms = 2400) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), ms);
  }

  async function main() {
    loadSettings();
    window.Views.show(window.Views.viewLibrary);
    try {
      await loadBooks();
      window.Views.renderTabs();
      await window.Views.loadCurrent();
    } catch (e) {
      $('articleGrid').innerHTML = `<p class="note">加载失败：${e.message}</p>`;
    }

    $('btnCloseSetup').addEventListener('click', () => window.Views.backToLibrary());
    $('btnBack').addEventListener('click', () => {
      if (State.running) return;
      window.Views.backToLibrary();
    });
    $('btnStart').addEventListener('click', () => {
      if (!State.article) return;
      window.Session.start(State.article, { from: window.Views.startSentence() });
    });
    $('btnPreviewVoice').addEventListener('click', async () => {
      await window.Synth.init();
      window.Synth.cancel();
      window.Synth.speak('秋天到了，树叶黄了。', { gap: 0 });
    });
    $('btnQuit').addEventListener('click', () => window.Session.finish(false));
    $('btnProgress').addEventListener('click', () => {
      if (State.running) return;
      window.Views.openProgress();
    });
    $('btnCloseProgress').addEventListener('click', () => window.Views.backToLibrary());
    $('btnProgressClear').addEventListener('click', () => {
      if (!confirm('清空全部练习记录？已完成的次数、用时和上次写到的位置都会删除，无法恢复。')) return;
      window.Views.clearProgress();
      window.Views.renderProgress();
      toast('练习记录已清空');
    });
    // 对答案: opens its own full screen, built from the lesson just practised.
    $('btnAnswer').addEventListener('click', () => {
      if (State.article) window.Views.openAnswer(State.article);
    });
    $('btnAnsBack').addEventListener('click', () => window.Views.closeAnswer());
    $('btnAnsClose').addEventListener('click', () => window.Views.closeAnswer());
    $('btnAnsReset').addEventListener('click', () => window.Views.setAllAnswerLines(true));
    $('btnAgain').addEventListener('click', () => {
      if (State.article) window.Views.openSetup(State.article, 1);
    });
    $('btnToLibrary').addEventListener('click', () => {
      window.Views.backToLibrary();
      window.Views.loadCurrent();
    });
    $('btnHelp').addEventListener('click', () => {
      toast('选课文 → 设语速与遍数 → 开始；空格暂停/继续，← 上一句，→ 下一句', 6000);
    });
    document.documentElement.dataset.wpm = State.settings.wpm;

    // Deep link: ?progress=1 opens the record view (handy for bookmarks/testing).
    if (new URLSearchParams(location.search).get('progress') === '1') {
      window.Views.openProgress();
    }
  }

  main();
})();
