import { POEMS, loadPoem } from "../data/poem.js";
import {
  REPO,
  IS_LOCAL,
  GitHubError,
  loadJsonFile,
  saveJsonFile,
  loadPoemIndex,
  savePoemIndex,
  deletePoemData,
  fileUrl
} from "../editor/github.js";
import {
  QUESTION_TYPES,
  createQuestion,
  coordinateOptions,
  parseCoordinate,
  validateQuestion,
  renumberQuestions,
  cloneData,
  normalizeSections,
  createSection,
  createLesson,
  validateLessons
} from "../editor/editorData.js";
import { escapeHtml } from "../utils/html.js";
import { numbersToTone, convertInputInPlace } from "../editor/pinyin.js";
import { bindShortcuts, SHORTCUTS, isEditingField } from "../editor/shortcuts.js";

/**
 * 题库编辑器。
 *
 * 数据流：GitHub Contents API → 内存草稿 → 校验 → 回写 exercise.json。
 * 所有改动都停留在内存里，只有点「保存并提交」才发请求；
 * 离开时若有未保存改动会二次确认，避免误丢。
 */
export class EditorView {
  constructor(root, { session, onExit, onSessionLost }) {
    this.root = root;
    this.session = session;
    this.onExit = onExit;
    this.onSessionLost = onSessionLost;

    this.poemEntries = [...POEMS];
    this.poemQuery = "";
    this.selected = POEMS[0] ?? null;

    /** { entry, poem, sha, sections, dirty, path } */
    this.draft = null;
    this.loading = false;
    this.loadError = "";
    this.saving = false;
    this.transferDialogOpen = false;
    this.transferImportText = "";
    this.transferStatus = "";
    this.transferStatusTone = "";
    /** 诗篇索引（poems.json）编辑窗口状态；json / gui 两个窗口共用同一份草稿 */
    this.indexDialogOpen = false;
    this.indexMode = "json";
    this.indexGuiData = [];
    this.indexGuiFilter = "";
    this.indexLoading = false;
    this.indexSaving = false;
    this.indexDraftText = "";
    this.indexSha = null;
    this.indexDirty = false;
    this.indexStatus = "";
    this.indexStatusTone = "";
    this.indexLoadVersion = 0;
    this.selectedSectionId = null;
    this.selectedLessonIndex = 0;
    this.selectedQuestionIndex = null;
    /**
     * 详情区当前在看什么：
     *   "question" —— 某道题的编辑表单（默认）
     *   "lesson"   —— 课程设置（名称 / 随机出题 / 题目数）
     *   "section"  —— 阶段设置（名称）
     * 点课程名、课程工具栏里的「课程设置」、或阶段标签上的齿轮都会切过去。
     */
    this.detailMode = "question";
    /**
     * 右键菜单状态：{ kind: "section" | "lesson", sectionId, lessonIndex, x, y } 或 null。
     * 阶段/课程上原先那些「设置 / 删除」小按钮已收进右键菜单，
     * 左栏只留标题本身，避免每行塞四五个按钮。
     */
    this.menu = null;
    this.toast = null;
    this.toastTimer = null;
  }

  /** 顶部显示的身份：本地模式标明改的是磁盘，线上模式显示 GitHub 账号 */
  userLabel() {
    return this.session?.local ? "本地文件" : `@${this.session?.login ?? ""}`;
  }

  userTooltip() {
    if (this.session?.local) return `${REPO.dataPath} · 直接写入磁盘`;
    return `@${this.session?.login ?? ""} · ${REPO.owner}/${REPO.repo}@${REPO.branch}`;
  }

  /* ---------------------------------------------------------------- */
  /* 渲染                                                              */
  /* ---------------------------------------------------------------- */

  /**
   * 重绘前记下各滚动容器的位置，重绘后接回去。
   *
   * 编辑器每次增删题目、切题型都会重建 DOM，浏览器会把滚动位置归零，
   * 用户编辑靠后的题目时会被弹回顶部。这里统一兜住，所有重绘路径都受益。
   */
  /** 快捷键说明面板：默认收起，点顶部「⌨ 快捷键」展开 */
  renderShortcutPanel() {
    const rows = SHORTCUTS
      // 同一个动作可能有多个键位，合并显示
      .reduce((list, item) => {
        const hit = list.find(x => x.desc === item.desc);
        if (hit) hit.keys.push(item.label);
        else list.push({ desc: item.desc, keys: [item.label] });
        return list;
      }, [])
      .map(({ desc, keys }) => `
        <li>
          <span>${escapeHtml(desc)}</span>
          <span class="editor-shortcut-keys">
            ${keys.map(k => `<kbd>${escapeHtml(k)}</kbd>`).join(" / ")}
          </span>
        </li>
      `).join("");

    return `
      <div class="editor-shortcuts" hidden>
        <div class="editor-shortcuts-card" role="dialog" aria-label="快捷键">
          <div class="editor-shortcuts-head">
            <h2>快捷键</h2>
            <button class="text-button editor-shortcuts-close" type="button" aria-label="关闭">✕</button>
          </div>
          <ul class="editor-shortcuts-list">${rows}</ul>
          <p class="editor-field-hint">
            <b>右键</b>阶段标签或课程标题，可打开设置、新建、复制、删除等操作<br />
            在输入框里时，<kbd>Alt</kbd> / <kbd>Delete</kbd> 类快捷键不生效，避免误删。
          </p>
        </div>
      </div>
    `;
  }

  toggleShortcutPanel(force) {
    const panel = this.root.querySelector(".editor-shortcuts");
    const toggle = this.root.querySelector(".editor-shortcuts-toggle");
    if (!panel) return;
    const next = force ?? panel.hidden;
    panel.hidden = !next;
    toggle?.setAttribute("aria-expanded", String(next));
    if (next) panel.querySelector(".editor-shortcuts-close")?.focus();
    else toggle?.focus();
  }

  captureScroll() {
    const pick = selector => {
      const el = this.root.querySelector(selector);
      return el ? { top: el.scrollTop, left: el.scrollLeft } : null;
    };
    return {
      detail: pick(".editor-detail"),
      sidebar: pick(".editor-sidebar"),
      lessons: pick(".editor-lesson-list")
    };
  }

  restoreScroll(snapshot) {
    if (!snapshot) return;
    const apply = (selector, state) => {
      if (!state) return;
      const el = this.root.querySelector(selector);
      if (!el) return;
      if (state.top) el.scrollTop = state.top;
      if (state.left) el.scrollLeft = state.left;
    };
    apply(".editor-detail", snapshot.detail);
    apply(".editor-sidebar", snapshot.sidebar);
    apply(".editor-lesson-list", snapshot.lessons);
  }

  render() {
    const scroll = this.captureScroll();
    this.root.innerHTML = `
      <div class="editor-shell">
        <header class="editor-header">
          <div class="editor-header-main">
            <p class="eyebrow">题库编辑</p>
            <h1>编辑题目</h1>
          </div>
          <div class="editor-header-actions">
            <span class="editor-user" title="${escapeHtml(this.userTooltip())}">
              ${this.session.avatarUrl
                ? `<img class="editor-user-avatar" src="${escapeHtml(this.session.avatarUrl)}" alt="" referrerpolicy="no-referrer" />`
                : ""}
              <span class="editor-user-name">${escapeHtml(this.userLabel())}</span>
            </span>
            ${this.session.local
              ? ""
              : `<button class="secondary-button editor-logout" type="button">退出登录</button>`}
            <button class="text-button editor-shortcuts-toggle" type="button"
              aria-expanded="false" title="查看快捷键">⌨ 快捷键</button>
            <button class="secondary-button editor-index-open" type="button"
              title="以 JSON 编辑诗篇索引 poems.json">诗篇索引</button>
            <button class="secondary-button editor-index-gui-open" type="button"
              title="以可视化表格编辑诗篇索引 poems.json">索引可视化</button>
            <button class="text-button editor-back" type="button">← 返回选诗</button>
          </div>
          ${this.renderShortcutPanel()}
        </header>
        <div class="editor-body">
          <nav class="editor-sidebar" aria-label="选择要编辑的诗">
            <div class="editor-poem-sidebar-head">
              <h2 class="editor-sidebar-title">选择诗篇</h2>
              <button class="text-button editor-add-poem" type="button" title="新增诗篇">＋ 新增诗</button>
            </div>
            <label class="editor-poem-search">
              <span class="editor-field-hint">搜索诗名、年级或类型</span>
              <input class="editor-input editor-poem-search-input" type="search"
                value="${escapeHtml(this.poemQuery)}" placeholder="例如：静夜思、唐诗、一年级" autocomplete="off">
            </label>
            <button class="text-button editor-remove-poem" type="button"
              ${this.selected ? "" : "disabled"}>删除当前诗</button>
            <div class="editor-poem-list">
              ${this.renderPoemList()}
            </div>
          </nav>
          <main class="editor-main">
            ${this.renderMain()}
          </main>
        </div>
        <div class="editor-toast" role="status" aria-live="polite" hidden></div>
        ${this.renderMenu()}
        ${this.renderTransferDialog()}
        ${this.renderIndexDialog()}
        ${this.renderIndexGuiDialog()}
      </div>
    `;

    this.bindShellEvents();
    this.restoreScroll(scroll);
    if (this.selected && (!this.draft || this.draft.entry.name !== this.selected.name ||
        this.draft.entry.level !== this.selected.level)) {
      this.loadSelected();
    }
    this.renderToast();
    return this;
  }

  renderPoemList() {
    const query = String(this.poemQuery ?? "").trim().toLowerCase();
    const entries = this.poemEntries.filter(entry => !query ||
      [entry.name, entry.level, entry.type].some(text =>
        String(text ?? "").toLowerCase().includes(query)));
    if (!entries.length) {
      return `<p class="editor-empty">没有匹配的诗篇。</p>`;
    }
    const groups = new Map();
    entries.forEach(entry => {
      if (!groups.has(entry.level)) groups.set(entry.level, []);
      groups.get(entry.level).push(entry);
    });
    return [...groups.entries()].map(([level, entries]) => `
      <div class="editor-poem-group">
        <p class="editor-poem-group-title">${escapeHtml(level)}</p>
        ${entries.map(entry => {
          const active = this.selected && this.selected.level === entry.level &&
            this.selected.name === entry.name;
          return `
            <button class="editor-poem-item${active ? " is-active" : ""}" type="button"
              data-level="${escapeHtml(entry.level)}" data-poem="${escapeHtml(entry.name)}"
              aria-current="${active ? "true" : "false"}">
              ${escapeHtml(entry.name)}
            </button>
          `;
        }).join("")}
      </div>
    `).join("");
  }

  renderMain() {
    if (this.loading) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">⏳</p>
          <p>正在从 GitHub 读取题库…</p>
        </div>
      `;
    }

    if (this.loadError) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">⚠️</p>
          <p class="editor-placeholder-text">${escapeHtml(this.loadError)}</p>
          <button class="secondary-button editor-retry" type="button">重试</button>
        </div>
      `;
    }
    if (!this.draft) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">👈</p>
          <p>从左侧选一首诗开始编辑。</p>
        </div>
      `;
    }
    return `
      ${this.renderToolbar()}
      <div class="editor-workspace">
        ${this.renderLessonList()}
        <section class="editor-detail" aria-label="题目详情" tabindex="-1">
          ${this.renderDetail()}
        </section>
      </div>
    `;
  }

  renderTransferDialog() {
    const data = this.draft ? JSON.stringify({ sections: this.draft.sections }, null, 2) : "";
    return `
      <div class="editor-transfer-backdrop" ${this.transferDialogOpen ? "" : "hidden"}>
        <section class="editor-transfer-dialog" role="dialog" aria-modal="true"
          aria-labelledby="editor-transfer-title">
          <header class="editor-transfer-header">
            <div>
              <p class="eyebrow">JSON</p>
              <h2 id="editor-transfer-title">题库导入 / 导出</h2>
              <p class="editor-field-hint">当前诗篇《${escapeHtml(this.draft?.entry.name ?? "")}》的题库数据</p>
            </div>
            <button class="text-button editor-transfer-close" type="button" aria-label="关闭">✕</button>
          </header>
          <div class="editor-transfer-content">
            <label class="editor-field">
              <span class="editor-field-label">导出 JSON</span>
              <textarea class="editor-input editor-transfer-export" readonly spellcheck="false">${escapeHtml(data)}</textarea>
            </label>
            <div class="editor-transfer-actions">
              <button class="secondary-button editor-transfer-copy" type="button">复制 JSON 文本</button>
              <button class="secondary-button editor-transfer-download" type="button">下载 JSON 文件</button>
            </div>
            <label class="editor-field">
              <span class="editor-field-label">导入 JSON</span>
              <textarea class="editor-input editor-transfer-import" spellcheck="false"
                placeholder="粘贴导出的 JSON 内容，或选择电脑上的 .json 文件">${escapeHtml(this.transferImportText)}</textarea>
            </label>
            <label class="editor-transfer-file">
              <span>选择电脑上的 JSON 文件</span>
              <input class="editor-transfer-file-input" type="file" accept=".json,application/json">
            </label>
            <p class="editor-transfer-status${this.transferStatusTone ? ` is-${this.transferStatusTone}` : ""}"
              role="status" aria-live="polite">${escapeHtml(this.transferStatus)}</p>
          </div>
          <footer class="editor-transfer-footer">
            <button class="secondary-button editor-transfer-close" type="button">关闭</button>
            <button class="primary-button editor-transfer-apply" type="button">导入并替换当前题库</button>
          </footer>
        </section>
      </div>
    `;
  }

  /** 两个索引窗口共用的校验提示内容 */
  renderIndexValidationMarkup(validation) {
    return validation.errors.length
      ? `<ul>${validation.errors.map(error => `<li>${escapeHtml(error)}</li>`).join("")}</ul>`
      : `<p>✓ 索引格式正确：${validation.stats.levels} 个年级、${validation.stats.poems} 篇${
          validation.warnings.length
            ? `；${validation.warnings.slice(0, 3).map(escapeHtml).join("；")}${
                validation.warnings.length > 3
                  ? `（另有 ${validation.warnings.length - 3} 条提示）`
                  : ""}`
            : ""}</p>`;
  }

  renderIndexHeader(title) {
    const validation = this.validatePoemIndex(this.indexDraftText);
    return `
      <header class="editor-transfer-header">
        <div>
          <p class="eyebrow">poems.json · 诗篇索引</p>
          <h2 id="editor-index-title">${escapeHtml(title)}</h2>
          <p class="editor-field-hint editor-index-hint">
            索引文件：${escapeHtml(`${REPO.dataPath}/poems.json`)}
            · <span class="editor-index-stats">${validation.stats.levels} 个年级 / ${validation.stats.poems} 篇</span>
            ${this.indexLoading ? " · 正在读取…" : ""}
            ${this.indexDirty ? `<span class="editor-dirty editor-index-dirty">● 未保存</span>` : ""}
          </p>
        </div>
        <button class="text-button editor-transfer-close editor-index-close" type="button" aria-label="关闭">✕</button>
      </header>
    `;
  }

  /** 导入 / 导出 / 重新读取等共用工具条；switchButton 用来在 JSON 与 GUI 窗口间切换 */
  renderIndexToolbar(switchButton) {
    return `
      <div class="editor-index-toolbar">
        ${switchButton}
        <button class="secondary-button editor-index-reload" type="button"
          ${this.indexLoading || this.indexSaving ? "disabled" : ""}>重新读取</button>
        <button class="secondary-button editor-index-copy" type="button">复制 JSON</button>
        <button class="secondary-button editor-index-download" type="button">下载 poems.json</button>
        <label class="editor-transfer-file editor-index-file">
          <span>从文件导入</span>
          <input class="editor-index-file-input" type="file" accept=".json,application/json">
        </label>
      </div>
    `;
  }

  renderIndexValidation(validation) {
    return `
      <div class="editor-index-validation${validation.errors.length ? " is-error" : ""}"
        role="status" aria-live="polite">${this.renderIndexValidationMarkup(validation)}</div>
      <p class="editor-transfer-status editor-index-status${this.indexStatusTone ? ` is-${this.indexStatusTone}` : ""}"
        role="status" aria-live="polite">${escapeHtml(this.indexStatus)}</p>
    `;
  }

  renderIndexFooter(validation) {
    return `
      <footer class="editor-transfer-footer">
        <button class="secondary-button editor-index-close" type="button">取消</button>
        <button class="primary-button editor-index-save" type="button"
          ${this.indexLoading || this.indexSaving || validation.errors.length ? "disabled" : ""}>
          ${this.indexSaving ? "保存中…" : IS_LOCAL ? "保存到本地" : "保存并提交"}
        </button>
      </footer>
    `;
  }

  /** 诗篇索引 poems.json 的 JSON 编辑窗口：直接改 JSON，或导入 / 导出整个索引 */
  renderIndexDialog() {
    const validation = this.validatePoemIndex(this.indexDraftText);
    return `
      <div class="editor-transfer-backdrop editor-index-backdrop" ${this.indexDialogOpen && this.indexMode === "json" ? "" : "hidden"}>
        <section class="editor-transfer-dialog editor-index-dialog" role="dialog" aria-modal="true"
          aria-labelledby="editor-index-title">
          ${this.renderIndexHeader("编辑诗篇索引")}
          <div class="editor-transfer-content">
            ${this.renderIndexToolbar(
              `<button class="secondary-button editor-index-switch-gui" type="button">可视化编辑</button>`
            )}
            <label class="editor-field">
              <span class="editor-field-label">索引 JSON（可直接编辑，也可粘贴导入）</span>
              <textarea class="editor-input editor-index-textarea" spellcheck="false"
                placeholder='[{"level":"一年级","poem":[{"name":"静夜思","type":"诗词"}]}]'
                ${this.indexLoading ? "disabled" : ""}>${escapeHtml(this.indexDraftText)}</textarea>
            </label>
            ${this.renderIndexValidation(validation)}
          </div>
          ${this.renderIndexFooter(validation)}
        </section>
      </div>
    `;
  }

  /** 诗篇索引的可视化（GUI）编辑窗口：按年级分组增删改诗篇，仍支持导入导出 */
  renderIndexGuiDialog() {
    const validation = this.validatePoemIndex(this.indexDraftText);
    return `
      <div class="editor-transfer-backdrop editor-index-backdrop" ${this.indexDialogOpen && this.indexMode === "gui" ? "" : "hidden"}>
        <section class="editor-transfer-dialog editor-index-dialog editor-index-gui-dialog"
          role="dialog" aria-modal="true" aria-labelledby="editor-index-gui-title">
          <header class="editor-transfer-header">
            <div>
              <p class="eyebrow">poems.json · 诗篇索引</p>
              <h2 id="editor-index-gui-title">可视化编辑诗篇索引</h2>
              <p class="editor-field-hint editor-index-hint">
                索引文件：${escapeHtml(`${REPO.dataPath}/poems.json`)}
                · <span class="editor-index-stats">${validation.stats.levels} 个年级 / ${validation.stats.poems} 篇</span>
                ${this.indexLoading ? " · 正在读取…" : ""}
                ${this.indexDirty ? `<span class="editor-dirty editor-index-dirty">● 未保存</span>` : ""}
              </p>
            </div>
            <button class="text-button editor-transfer-close editor-index-close" type="button" aria-label="关闭">✕</button>
          </header>
          <div class="editor-transfer-content">
            ${this.renderIndexToolbar(
              `<button class="secondary-button editor-index-switch-json" type="button">JSON 编辑</button>`
            )}
            <datalist id="editor-index-gui-types">
              <option value="诗词"></option>
              <option value="古文"></option>
            </datalist>
            <div class="editor-index-gui-body">
              <label class="editor-index-gui-filter">
                <span class="editor-field-label">筛选</span>
                <input class="editor-input editor-index-gui-filter-input" type="search"
                  placeholder="输入年级或诗名筛选（只影响显示，不会删除条目）"
                  value="${escapeHtml(this.indexGuiFilter)}">
              </label>
              <div class="editor-index-gui-groups">${this.renderIndexGuiGroups()}</div>
              <div class="editor-index-gui-add-level">
                <input class="editor-input editor-index-gui-new-level" type="text"
                  placeholder="新年级名称，例如 一年级" data-gui-new-level>
                <button class="secondary-button" type="button" data-gui-action="add-level">+ 新增年级</button>
              </div>
            </div>
            ${this.renderIndexValidation(validation)}
          </div>
          ${this.renderIndexFooter(validation)}
        </section>
      </div>
    `;
  }

  /** 按当前筛选条件渲染年级分组与诗篇行 */
  renderIndexGuiGroups() {
    const query = this.indexGuiFilter.trim().toLowerCase();
    const visible = (this.indexGuiData ?? []).map((group, g) => {
      const levelMatch = String(group?.level ?? "").toLowerCase().includes(query);
      const rows = (group?.poem ?? []).map((item, p) => ({ p, item }))
        .filter(({ item }) => !query || levelMatch ||
          String(item?.name ?? "").toLowerCase().includes(query) ||
          String(item?.type ?? "").toLowerCase().includes(query));
      return !query || levelMatch || rows.length ? { g, group, rows } : null;
    }).filter(Boolean);

    if (!visible.length) {
      return `<p class="editor-index-gui-empty">${query ? "没有匹配的年级或诗篇。" : "还没有年级，点下方「+ 新增年级」开始编辑。"}</p>`;
    }

    return visible.map(({ g, group, rows }) => `
      <div class="editor-index-gui-group" data-g="${g}">
        <div class="editor-index-gui-group-head">
          <input class="editor-input editor-index-gui-level-input" type="text"
            data-gui-field="level" data-gui-level="${g}" value="${escapeHtml(group.level ?? "")}"
            placeholder="年级" aria-label="年级名称">
          <span class="editor-index-gui-group-count">${(group.poem ?? []).length} 篇</span>
          <div class="editor-index-gui-group-actions">
            <button class="text-button" type="button" data-gui-action="move-level" data-g="${g}" data-dir="-1"
              title="上移年级" ${g === 0 ? "disabled" : ""}>↑</button>
            <button class="text-button" type="button" data-gui-action="move-level" data-g="${g}" data-dir="1"
              title="下移年级" ${g === this.indexGuiData.length - 1 ? "disabled" : ""}>↓</button>
            <button class="text-button" type="button" data-gui-action="remove-level" data-g="${g}"
              title="删除年级">✕ 删除年级</button>
          </div>
        </div>
        <div class="editor-index-gui-rows">
          ${rows.length ? rows.map(({ p, item }) => `
            <div class="editor-index-gui-row" data-g="${g}" data-p="${p}">
              <span class="editor-index-gui-order">${p + 1}</span>
              <input class="editor-input" type="text" data-gui-field="name"
                data-gui-level="${g}" data-gui-poem="${p}" value="${escapeHtml(item?.name ?? "")}"
                placeholder="诗名" aria-label="诗名">
              <input class="editor-input" type="text" list="editor-index-gui-types" data-gui-field="type"
                data-gui-level="${g}" data-gui-poem="${p}" value="${escapeHtml(item?.type ?? "")}"
                placeholder="类型" aria-label="类型">
              <div class="editor-index-gui-row-actions">
                <button class="text-button" type="button" data-gui-action="move-poem"
                  data-g="${g}" data-p="${p}" data-dir="-1" title="上移" ${p === 0 ? "disabled" : ""}>↑</button>
                <button class="text-button" type="button" data-gui-action="move-poem"
                  data-g="${g}" data-p="${p}" data-dir="1" title="下移"
                  ${p === (group.poem ?? []).length - 1 ? "disabled" : ""}>↓</button>
                <button class="text-button" type="button" data-gui-action="remove-poem"
                  data-g="${g}" data-p="${p}" title="移除索引">✕</button>
              </div>
            </div>
          `).join("") : `<p class="editor-index-gui-empty">此年级下暂无诗篇。</p>`}
        </div>
        <div class="editor-index-gui-add-row">
          <input class="editor-input editor-index-gui-new-name" type="text" data-gui-new-poem="${g}"
            placeholder="新诗名，回车添加">
          <input class="editor-input editor-index-gui-new-type" type="text" list="editor-index-gui-types"
            data-gui-new-poem-type="${g}" value="诗词" placeholder="类型">
          <button class="secondary-button" type="button" data-gui-action="add-poem" data-g="${g}">+ 添加诗篇</button>
        </div>
      </div>
    `).join("");
  }

  renderToolbar() {
    const { entry, poem, dirty } = this.draft;
    return `
      <div class="editor-toolbar">
        <div class="editor-toolbar-title">
          <h2>《${escapeHtml(poem.title || entry.name)}》</h2>
          <p class="editor-toolbar-meta">
            ${escapeHtml(entry.level)} · ${poem.author.map(escapeHtml).join(" · ")}
            · ${poem.couplets.length} 联 ${poem.couplets.reduce((sum, c) => sum + c.length, 0)} 句
            ${dirty ? `<span class="editor-dirty">● 未保存</span>` : ""}
          </p>
        </div>
        <div class="editor-toolbar-actions">
          <button class="secondary-button editor-transfer-open" type="button">JSON 导入/导出</button>
          ${REPO?.owner && REPO?.repo ? `
            <a class="editor-link" href="${escapeHtml(fileUrl(entry, 'exercise.json'))}"
              target="_blank" rel="noopener">${IS_LOCAL ? "在本机打开" : "在 GitHub 查看"}</a>
          ` : ""}
          <button class="secondary-button editor-reload" type="button"
            ${dirty ? "disabled" : ""}>重新加载</button>
          <button class="primary-button editor-save" type="button"
            ${this.saving ? "disabled" : ""}>
            ${this.saving ? "提交中…" : IS_LOCAL ? "保存到本地" : "保存并提交"}
          </button>
        </div>
      </div>
    `;
  }

  renderLessonList() {
    const { sections, poem } = this.draft;
    const sectionIds = Object.keys(sections);
    if (!sectionIds.length) {
      return `<aside class="editor-lesson-list"><p class="editor-empty">这首诗还没有题库。</p></aside>`;
    }
    const activeSectionId = this.selectedSectionId && sections[this.selectedSectionId]
      ? this.selectedSectionId
      : sectionIds[0];

    // 延迟到事件里再同步，避免在渲染期改 state
    queueMicrotask(() => {
      if (!this.draft) return;
      this.selectedSectionId = activeSectionId;
      const lessons = sections[activeSectionId]?.lessons ?? [];
      if (!lessons[this.selectedLessonIndex]) {
        this.selectedLessonIndex = 0;
        this.selectedQuestionIndex = null;
      }
    });

    return `
      <aside class="editor-lesson-list" aria-label="阶段与课程">
        <div class="editor-section-tabs" role="tablist" aria-label="阶段">
          ${sectionIds.map(id => {
            const section = sections[id];
            const questionCount = section.lessons
              .reduce((sum, lesson) => sum + (lesson.questions?.length ?? 0), 0);
            const active = id === activeSectionId;
            return `
              <button class="editor-section-tab${active ? " is-active" : ""}" type="button"
                data-section="${escapeHtml(id)}" role="tab" aria-selected="${active}"
                title="右键：阶段设置 / 新建课程 / 删除阶段">
                <span class="editor-section-tab-name">${escapeHtml(section.name || id)}</span>
                <span class="editor-section-tab-count">${questionCount} 题</span>
              </button>
            `;
          }).join("")}
          <button class="editor-section-tab editor-section-add" type="button"
            title="新增阶段">+</button>
        </div>
        <div class="editor-lessons">
          ${this.renderLessons(activeSectionId)}
        </div>
      </aside>
    `;
  }

  renderLessons(sectionId) {
    const lessons = this.draft.sections[sectionId]?.lessons ?? [];
    if (!lessons.length) {
      return `
        <p class="editor-empty">这个阶段还没有课程。</p>
        <button class="secondary-button editor-add-lesson" type="button"
          data-section="${escapeHtml(sectionId)}">+ 新建课程</button>
      `;
    }
    return lessons.map((lesson, lessonIndex) => {
      const open = lessonIndex === this.selectedLessonIndex;
      const questions = lesson.questions ?? [];
      // 课程设置视图下，也给对应那一行加个高亮，让「正在编辑哪门课」一眼可见
      const inspecting = open && this.detailMode === "lesson";
      return `
        <div class="editor-lesson${open ? " is-open" : ""}${inspecting ? " is-inspecting" : ""}">
          <div class="editor-lesson-head-row">
            <button class="editor-lesson-head" type="button"
              data-lesson="${lessonIndex}" aria-expanded="${open}"
              title="右键：课程设置 / 复制 / 删除课程">
              <span class="editor-lesson-index">${lessonIndex + 1}</span>
              <span class="editor-lesson-name">${escapeHtml(lesson.name || lesson.id)}</span>
              <span class="editor-lesson-count">${questions.length} 题</span>
              <span class="editor-lesson-caret" aria-hidden="true">${open ? "▾" : "▸"}</span>
            </button>
          </div>
          ${open ? `
            <div class="editor-lesson-meta">
              <label class="editor-checkbox editor-checkbox-inline" title="开启后每轮随机打乱题目顺序">
                <input type="checkbox" data-lesson-shuffle="${lessonIndex}"
                  ${lesson.shuffle ? "checked" : ""} />
                <span>随机出题</span>
              </label>
              <span class="editor-lesson-id">${escapeHtml(lesson.id || "")}</span>
            </div>
            <ol class="editor-question-list">
              ${questions.map((question, questionIndex) => {
                const active = questionIndex === this.selectedQuestionIndex &&
                  this.detailMode === "question";
                const typeLabel = QUESTION_TYPES
                  .find(item => item.value === question.type)?.label ?? question.type;
                return `
                  <li>
                    <button class="editor-question-item${active ? " is-active" : ""}" type="button"
                      data-question="${questionIndex}">
                      <span class="editor-question-type">${escapeHtml(typeLabel)}</span>
                      <span class="editor-question-text">${escapeHtml(this.questionSummary(question))}</span>
                    </button>
                  </li>
                `;
              }).join("") || `<li class="editor-empty">这节还没有题目。</li>`}
            </ol>
            <div class="editor-lesson-actions">
              <button class="text-button editor-add-question" type="button"
                data-lesson="${lessonIndex}">+ 新建题目</button>
            </div>
          ` : ""}
        </div>
      `;
    }).join("") + `
      <button class="secondary-button editor-add-lesson" type="button"
        data-section="${escapeHtml(sectionId)}">+ 新建课程</button>
    `;
  }

  /* ---------------------------------------------------------------- */
  /* 右键菜单                                                          */
  /* ---------------------------------------------------------------- */

  /**
   * 右键菜单的条目定义。渲染和键盘/点击执行都用这一份，
   * 加一个操作只要在对应数组里加一项，不用改三处。
   * hidden 为真时不渲染（比如「在设置里已经看着这门课」时）。
   */
  sectionMenuItems(sectionId) {
    const section = this.draft?.sections?.[sectionId];
    if (!section) return [];
    const lessons = section.lessons ?? [];
    const questionCount = lessons.reduce((sum, l) => sum + (l.questions?.length ?? 0), 0);
    return [
      { icon: "✎", label: "阶段设置", hint: "改名", action: () => this.openSectionSettings(sectionId) },
      {
        icon: "＋", label: "新建课程", hint: `${lessons.length} 门现有`,
        action: () => this.addLesson(sectionId)
      },
      {
        icon: "⌫", label: "删除阶段", danger: true,
        hint: questionCount ? `${lessons.length} 门课 ${questionCount} 题` : "空阶段",
        action: () => this.removeSection(sectionId)
      }
    ];
  }

  lessonMenuItems(sectionId, lessonIndex) {
    const lesson = this.draft?.sections?.[sectionId]?.lessons?.[lessonIndex];
    if (!lesson) return [];
    const questions = lesson.questions ?? [];
    return [
      { icon: "✎", label: "课程设置", hint: "名称 / 随机出题", action: () => this.openLessonSettings(sectionId, lessonIndex) },
      {
        icon: "⇄", label: lesson.shuffle ? "关闭随机出题" : "开启随机出题",
        action: () => this.toggleLessonShuffle(sectionId, lessonIndex)
      },
      { icon: "＋", label: "新建题目", action: () => this.addQuestion(sectionId, lessonIndex) },
      {
        icon: "⧉", label: "复制课程", hint: `${questions.length} 题`,
        action: () => this.duplicateLesson(sectionId, lessonIndex)
      },
      {
        icon: "⌫", label: "删除课程", danger: true,
        hint: questions.length ? `${questions.length} 题` : "空课程",
        action: () => this.removeLesson(sectionId, lessonIndex)
      }
    ];
  }

  currentMenuItems() {
    if (!this.menu) return [];
    return this.menu.kind === "section"
      ? this.sectionMenuItems(this.menu.sectionId)
      : this.lessonMenuItems(this.menu.sectionId, this.menu.lessonIndex);
  }

  /** 菜单面板。定位靠内联 left/top（已做边界收敛），样式在 CSS 里 */
  renderMenu() {
    if (!this.menu) return "";
    const items = this.currentMenuItems();
    if (!items.length) return "";
    const title = this.menu.kind === "section"
      ? this.draft?.sections?.[this.menu.sectionId]?.name || this.menu.sectionId
      : this.currentLessonOf(this.menu)?.name || "课程";
    return `
      <div class="editor-menu-layer" data-menu-layer>
        <div class="editor-menu" role="menu" aria-label="操作菜单"
          style="left:${this.menu.x}px; top:${this.menu.y}px" data-menu>
          <p class="editor-menu-title">${escapeHtml(title)}</p>
          ${items.map((item, index) => `
            <button class="editor-menu-item${item.danger ? " is-danger" : ""}" type="button"
              role="menuitem" data-menu-index="${index}">
              <span class="editor-menu-icon" aria-hidden="true">${item.icon}</span>
              <span class="editor-menu-label">${escapeHtml(item.label)}</span>
              ${item.hint ? `<span class="editor-menu-hint">${escapeHtml(item.hint)}</span>` : ""}
            </button>
          `).join("")}
        </div>
      </div>
    `;
  }

  /** 菜单所在的那门课（右键时记录的位置，不受后续选中变化影响） */
  currentLessonOf(menu) {
    return this.draft?.sections?.[menu.sectionId]?.lessons?.[menu.lessonIndex] ?? null;
  }

  /**
   * 在鼠标位置打开菜单。
   * 菜单是固定定位，必须按视口收敛，否则在靠近右下角的那一行右键时菜单会跑出屏幕。
   * 宽度固定（CSS 里 232px），高度随条目数变，所以先按估算位置画出来，再量真实尺寸回正 ——
   * 硬编码一个高度在「课程菜单比阶段菜单多两项」时就会算错。
   */
  openMenu(menu, event) {
    const PAD = 8;
    const MENU_W = 232;
    this.menu = {
      ...menu,
      x: Math.max(PAD, Math.min(event.clientX, window.innerWidth - MENU_W - PAD)),
      y: Math.max(PAD, event.clientY)
    };
    this.render();

    // 量一下真实高度，放不下就整体上移
    const panel = this.root.querySelector("[data-menu]");
    if (panel) {
      const height = panel.getBoundingClientRect().height;
      const maxY = window.innerHeight - height - PAD;
      if (this.menu && this.menu.y > maxY) {
        this.menu.y = Math.max(PAD, maxY);
        panel.style.top = `${this.menu.y}px`;
      }
    }
    this.root.querySelector(".editor-menu-item")?.focus();
  }

  closeMenu() {
    if (!this.menu) return;
    this.menu = null;
    this.render();
  }

  /** 执行菜单第 index 项，然后关掉菜单 */
  runMenuAction(index) {
    const item = this.currentMenuItems()[index];
    if (!item) return;
    const action = item.action;
    // 先关菜单再执行：删除类操作会弹 confirm，带着遮罩层会很怪
    this.menu = null;
    this.render();
    action();
  }

  /** 键盘操作菜单：上下移动焦点、Enter 执行、Esc 关闭 */
  handleMenuKeydown(event) {
    if (!this.menu) return false;
    const buttons = [...this.root.querySelectorAll(".editor-menu-item")];
    if (!buttons.length) return false;
    const index = buttons.indexOf(document.activeElement);

    if (event.key === "Escape") {
      event.preventDefault();
      this.closeMenu();
      return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = (index + delta + buttons.length) % buttons.length;
      buttons[next]?.focus();
      return true;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      (buttons[index >= 0 ? index : 0])?.click();
      return true;
    }
    return false;
  }

  /* ---------------------------------------------------------------- */
  /* 详情面板                                                          */
  /* ---------------------------------------------------------------- */

  questionSummary(question) {
    const info = question.otherInfo ?? {};
    if (question.type === "read") return info.line || "（空）";
    if (question.type === "option") return info.content || info.prompt || "（空）";
    if (question.type === "spell") return `${info.content ?? ""} → ${info.answer ?? ""}`;
    if (question.type === "order") return (info.lines ?? []).join(" / ");
    return question.type;
  }

  currentLesson() {
    if (!this.draft) return null;
    return this.draft.sections[this.selectedSectionId]?.lessons[this.selectedLessonIndex] ?? null;
  }

  currentQuestion() {
    const lesson = this.currentLesson();
    if (!lesson || this.selectedQuestionIndex === null) return null;
    return lesson.questions[this.selectedQuestionIndex] ?? null;
  }

  renderDetail() {
    // 阶段设置：只依赖 section，不需要选中某门课
    if (this.detailMode === "section") {
      const sectionId = this.selectedSectionId;
      const section = this.draft?.sections?.[sectionId];
      if (!section) return this.renderEmptyDetail();
      return this.renderSectionSettings(section, sectionId);
    }

    const lesson = this.currentLesson();
    if (!lesson) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">📝</p>
          <p>从左边的课程里选一题开始编辑。</p>
        </div>
      `;
    }

    // 课程设置
    if (this.detailMode === "lesson") return this.renderLessonSettings(lesson);

    const question = this.currentQuestion();
    if (!question) {
      return `
        <div class="editor-placeholder">
          <p class="editor-placeholder-icon">👆</p>
          <p>点击左侧题目查看和修改。</p>
          <button class="secondary-button editor-add-question" type="button"
            data-lesson="${this.selectedLessonIndex}">+ 新建题目</button>
        </div>
      `;
    }
    return this.renderQuestionForm(question);
  }

  /* ---------------------------------------------------------------- */
  /* 课程设置 / 阶段设置                                                */
  /* ---------------------------------------------------------------- */

  /** 没有可编辑对象时的占位（阶段被删掉、诗没有题库等） */
  renderEmptyDetail(message = "左侧选一首诗、一个阶段开始编辑。") {
    return `
      <div class="editor-placeholder">
        <p class="editor-placeholder-icon">📝</p>
        <p>${escapeHtml(message)}</p>
      </div>
    `;
  }

  /** 课程设置：名称、随机出题、题目列表（可增删）。等价于 lesson 的全部字段。 */
  renderLessonSettings(lesson) {
    const questions = lesson.questions ?? [];
    return `
      <div class="editor-form" data-lesson-form>
        <div class="editor-form-head">
          <div>
            <p class="editor-form-id">${escapeHtml(lesson.id || "课程")}</p>
            <h3>课程设置</h3>
          </div>
          <div class="editor-form-head-actions">
            <button class="text-button editor-lesson-done" type="button">完成</button>
            <button class="text-button editor-remove-lesson" type="button"
              data-lesson="${this.selectedLessonIndex}">删除课程</button>
          </div>
        </div>

        <div class="editor-form-grid">
          <label class="editor-field">
            <span class="editor-field-label">课程名称 name</span>
            <input class="editor-input" type="text" data-lesson-field="name"
              value="${escapeHtml(lesson.name ?? "")}" placeholder="例如：选词义" />
            <span class="editor-field-hint">显示在课程卡片标题上，同一阶段内不要重名。</span>
          </label>

          <div class="editor-field">
            <label class="editor-checkbox">
              <input type="checkbox" data-lesson-field="shuffle" ${lesson.shuffle ? "checked" : ""} />
              <span>随机出题 shuffle</span>
            </label>
            <span class="editor-field-hint">
              开启后每轮把题目顺序打乱；需要固定顺序的课程（如滑动窗口排序）应关掉。
            </span>
          </div>
        </div>

        <div class="editor-form-grid">
          <label class="editor-field">
            <span class="editor-field-label">课程 id（自动生成，只读）</span>
            <input class="editor-input" type="text" value="${escapeHtml(lesson.id ?? "")}" readonly />
            <span class="editor-field-hint">由「阶段序号 + 课程序号」决定，删改课程后会自动重排。</span>
          </label>

          <div class="editor-field">
            <span class="editor-field-label">题目 questions（${questions.length} 道）</span>
            <div class="editor-lesson-question-links">
              ${questions.map((question, index) => `
                <button class="text-button editor-open-question" type="button" data-question="${index}">
                  ${index + 1}. ${escapeHtml(this.questionSummary(question))}
                </button>
              `).join("") || `<p class="editor-empty">还没有题目。</p>`}
            </div>
            <button class="text-button editor-add-question" type="button"
              data-lesson="${this.selectedLessonIndex}">+ 新建题目</button>
          </div>
        </div>
      </div>
    `;
  }

  /** 阶段设置：名称 + 课程一览。阶段名下只有 name 和 lessons 两个字段。 */
  renderSectionSettings(section, sectionId) {
    const lessons = section.lessons ?? [];
    const questionCount = lessons.reduce((sum, l) => sum + (l.questions?.length ?? 0), 0);
    return `
      <div class="editor-form" data-section-form>
        <div class="editor-form-head">
          <div>
            <p class="editor-form-id">${escapeHtml(sectionId)}</p>
            <h3>阶段设置</h3>
          </div>
          <div class="editor-form-head-actions">
            <button class="text-button editor-section-done" type="button">完成</button>
          </div>
        </div>

        <div class="editor-form-grid">
          <label class="editor-field">
            <span class="editor-field-label">阶段名称 name</span>
            <input class="editor-input" type="text" data-section-field="name"
              value="${escapeHtml(section.name ?? "")}" />
            <span class="editor-field-hint">显示在左侧阶段标签上，例如：感知 / 理解 / 字形 / 默写。</span>
          </label>

          <div class="editor-field">
            <span class="editor-field-label">阶段 id（自动生成，只读）</span>
            <input class="editor-input" type="text" value="${escapeHtml(sectionId)}" readonly />
            <span class="editor-field-hint">删除阶段后，后面的阶段会自动前移重新编号。</span>
          </div>
        </div>

        <div class="editor-field">
          <span class="editor-field-label">课程 lessons（${lessons.length} 门，共 ${questionCount} 题）</span>
          <div class="editor-lesson-question-links">
            ${lessons.map((lesson, index) => `
              <button class="text-button editor-open-lesson" type="button" data-lesson="${index}">
                ${index + 1}. ${escapeHtml(lesson.name || lesson.id)}
                <span class="editor-muted">· ${(lesson.questions ?? []).length} 题${lesson.shuffle ? " · 随机" : ""}</span>
              </button>
            `).join("") || `<p class="editor-empty">还没有课程。</p>`}
          </div>
          <button class="text-button editor-add-lesson" type="button"
            data-section="${escapeHtml(sectionId)}">+ 新建课程</button>
        </div>
      </div>
    `;
  }

  renderQuestionForm(question) {
    const info = question.otherInfo ?? {};
    const pinyin = question.pinyinInfo ?? { show: false };
    const currentType = QUESTION_TYPES.find(item => item.value === question.type);
    const errors = validateQuestion(this.draft ? this.normalizeForValidation(question) : question,
      this.draft?.poem ?? { couplets: [] });

    return `
      <div class="editor-form" data-question-form>
        <div class="editor-form-head">
          <div>
            <p class="editor-form-id">${escapeHtml(question.id || "新题目")}</p>
            <h3>${escapeHtml(this.currentLesson()?.name ?? "")} · 第 ${
              (this.selectedQuestionIndex ?? 0) + 1} 题</h3>
          </div>
          <div class="editor-form-head-actions">
            <button class="text-button editor-duplicate" type="button">复制</button>
            <button class="text-button editor-delete" type="button">删除</button>
          </div>
        </div>

        <div class="editor-form-grid">
          <label class="editor-field">
            <span class="editor-field-label">题型</span>
            <select class="editor-input" data-field="type">
              ${QUESTION_TYPES.map(item => `
                <option value="${escapeHtml(item.value)}"
                  ${item.value === question.type ? "selected" : ""}>${escapeHtml(item.label)}</option>
              `).join("")}
            </select>
            <span class="editor-field-hint">${escapeHtml(currentType?.hint ?? "")}</span>
          </label>

          <label class="editor-field">
            <span class="editor-field-label">题干提示 prompt</span>
            <input class="editor-input" type="text" data-field="prompt"
              value="${escapeHtml(question.prompt ?? "")}" />
          </label>
        </div>

        ${this.renderTypeFields(question)}

        <div class="editor-form-grid">
          <div class="editor-field">
            <span class="editor-field-label">高亮诗句 highlighted</span>
            <div class="editor-coord-list" data-list="highlighted">
              ${this.renderCoordinateRows("highlighted", question.highlighted ?? [])}
            </div>
            <button class="editor-add-coord" type="button" data-list="highlighted">+ 添加高亮</button>
          </div>
          <div class="editor-field">
            <span class="editor-field-label">覆盖诗句 covered</span>
            <div class="editor-coord-list" data-list="covered">
              ${this.renderCoordinateRows("covered", question.covered ?? [])}
            </div>
            <button class="editor-add-coord" type="button" data-list="covered">+ 添加覆盖</button>
          </div>
        </div>

        ${errors.length ? `
          <ul class="editor-errors" role="alert">
            ${errors.map(error => `<li>${escapeHtml(error)}</li>`).join("")}
          </ul>
        ` : `<p class="editor-ok">✓ 这道题通过校验</p>`}
      </div>
    `;
  }

  normalizeForValidation(question) {
    // 表单里坐标可能是字符串，校验前统一成数字对
    const fix = list => (list ?? [])
      .map(item => Array.isArray(item) ? item : parseCoordinate(item))
      .filter(Boolean);
    return {
      ...question,
      covered: fix(question.covered),
      highlighted: fix(question.highlighted)
    };
  }

  renderTypeFields(question) {
    const info = question.otherInfo ?? {};
    const pinyinInfo = question.pinyinInfo ?? { show: false };

    if (question.type === "read") {
      return `
        <div class="editor-form-grid">
          <label class="editor-field">
            <span class="editor-field-label">朗读内容 line（纯汉字）</span>
            <input class="editor-input" type="text" data-field="otherInfo.line"
              value="${escapeHtml(info.line ?? "")}" />
          </label>
          <div class="editor-field">
            <label class="editor-checkbox">
              <input type="checkbox" data-field="pinyinInfo.show"
                ${pinyinInfo.show ? "checked" : ""} />
              <span>显示拼音</span>
            </label>
            <input class="editor-input" type="text" data-field="pinyinInfo.pinyin"
              data-pinyin="tone" autocomplete="off" spellcheck="false"
              placeholder="chuang2 qian2 → chuáng qián"
              value="${escapeHtml(pinyinInfo.pinyin ?? "")}"
              ${pinyinInfo.show ? "" : "disabled"} />
            <p class="editor-field-hint">用数字标声调：<code>ma1</code>→mā、<code>ma2</code>→má、
              <code>ma3</code>→mǎ、<code>ma4</code>→mà，轻声不加数字；<code>v</code> 可当 <code>ü</code>。</p>
          </div>
        </div>
      `;
    }

    if (question.type === "spell") {
      return `
        <div class="editor-form-grid">
          <label class="editor-field">
            <span class="editor-field-label">题干 content（用 __ 表示空位）</span>
            <input class="editor-input" type="text" data-field="otherInfo.content"
              value="${escapeHtml(info.content ?? "")}" />
          </label>
          <label class="editor-field">
            <span class="editor-field-label">答案 answer</span>
            <input class="editor-input" type="text" data-field="otherInfo.answer"
              value="${escapeHtml(info.answer ?? "")}" />
          </label>
        </div>
        <div class="editor-form-grid">
          <div class="editor-field">
            <label class="editor-checkbox">
              <input type="checkbox" data-field="pinyinInfo.show"
                ${pinyinInfo.show ? "checked" : ""} />
              <span>显示拼音</span>
            </label>
          </div>
          <label class="editor-field">
            <span class="editor-field-label">拼音</span>
            <input class="editor-input" type="text" data-field="pinyinInfo.pinyin"
              data-pinyin="tone" autocomplete="off" spellcheck="false"
              placeholder="lv4 → lǜ"
              value="${escapeHtml(pinyinInfo.pinyin ?? "")}"
              ${pinyinInfo.show ? "" : "disabled"} />
            <p class="editor-field-hint">用数字标声调：<code>lv4</code>→lǜ、<code>nv3</code>→nǚ，
              <code>v</code> 等同于 <code>ü</code>。</p>
          </label>
        </div>
      `;
    }

    if (question.type === "option") {
      const options = Array.isArray(info.options) && info.options.length
        ? info.options
        : ["", ""];
      return `
        <label class="editor-field">
          <span class="editor-field-label">题干 content</span>
          <input class="editor-input" type="text" data-field="otherInfo.content"
            value="${escapeHtml(info.content ?? "")}" />
        </label>
        <div class="editor-field">
          <span class="editor-field-label">选项（第一项为正确答案）</span>
          <div class="editor-option-list" data-list="options">
            ${options.map((option, index) => `
              <div class="editor-option-row">
                <span class="editor-option-index${index === 0 ? " is-correct" : ""}">
                  ${index === 0 ? "✓" : String.fromCharCode(65 + index)}
                </span>
                <input class="editor-input" type="text" data-option="${index}"
                  value="${escapeHtml(option)}" />
                <button class="editor-icon-button editor-option-up" type="button"
                  data-option="${index}" aria-label="上移" ${index === 0 ? "disabled" : ""}>↑</button>
                <button class="editor-icon-button editor-option-remove" type="button"
                  data-option="${index}" aria-label="删除选项"
                  ${options.length <= 2 ? "disabled" : ""}>×</button>
              </div>
            `).join("")}
          </div>
          <button class="editor-add-coord" type="button" data-list="options">+ 添加选项</button>
        </div>
      `;
    }

    if (question.type === "order") {
      const lines = Array.isArray(info.lines) ? info.lines : [];
      return `
        <div class="editor-field">
          <span class="editor-field-label">待排序句子 lines（顺序即正确答案）</span>
          <div class="editor-option-list" data-list="lines">
            ${lines.map((line, index) => `
              <div class="editor-option-row">
                <span class="editor-option-index is-correct">${index + 1}</span>
                <input class="editor-input" type="text" data-line="${index}"
                  value="${escapeHtml(line)}" />
                <button class="editor-icon-button editor-line-up" type="button"
                  data-line="${index}" aria-label="上移" ${index === 0 ? "disabled" : ""}>↑</button>
                <button class="editor-icon-button editor-line-remove" type="button"
                  data-line="${index}" aria-label="删除句子"
                  ${lines.length <= 2 ? "disabled" : ""}>×</button>
              </div>
            `).join("")}
          </div>
          <button class="editor-add-coord" type="button" data-list="lines">+ 添加句子</button>
        </div>
      `;
    }

    return "";
  }

  renderCoordinateRows(listName, coordinates) {
    const options = coordinateOptions(this.draft.poem);
    if (!coordinates.length) {
      return `<p class="editor-field-hint">暂无</p>`;
    }
    return coordinates.map((coordinate, index) => `
      <div class="editor-coord-row">
        <select class="editor-input" data-coord="${listName}" data-index="${index}">
          <option value="">选择诗句…</option>
          ${options.map(option => `
            <option value="${escapeHtml(option.value)}"
              ${Array.isArray(coordinate) && option.value === `${coordinate[0]},${coordinate[1]}`
                ? "selected" : ""}>${escapeHtml(option.label)}</option>
          `).join("")}
        </select>
        <button class="editor-icon-button editor-coord-remove" type="button"
          data-coord-remove="${listName}" data-index="${index}" aria-label="删除">×</button>
      </div>
    `).join("");
  }

  /* ---------------------------------------------------------------- */
  /* 数据：增减诗 / 加载 / 提交                                        */
  /* ---------------------------------------------------------------- */

  buildPoemIndex() {
    const groups = new Map();
    this.poemEntries.forEach(entry => {
      if (!groups.has(entry.level)) groups.set(entry.level, []);
      groups.get(entry.level).push({ name: entry.name, type: entry.type || "诗词" });
    });
    return [...groups.entries()].map(([level, poem]) => ({ level, poem }));
  }

  fallbackPoemId(entry) {
    let hash = 0;
    const seed = `${entry.level}/${entry.name}`;
    for (let i = 0; i < seed.length; i += 1) {
      hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
    }
    return `poem_${Math.abs(hash).toString(16).padStart(8, "0")}`;
  }

  async addPoem() {
    const level = window.prompt("年级（例如：一年级）", this.selected?.level || "一年级");
    if (level == null) return;
    const name = window.prompt("诗名");
    if (name == null) return;
    const type = window.prompt("类型（诗词 / 文言文 / 古诗）", "诗词");
    if (type == null) return;
    const authorText = window.prompt("作者（可留空）", "佚名");
    if (authorText == null) return;
    const text = window.prompt("诗句：每行输入一句诗，可用换行分成相邻两句或多联");
    if (text == null) return;

    const cleanLevel = level.trim();
    const cleanName = name.trim();
    if (!cleanLevel || !cleanName) {
      this.toast = { tone: "error", text: "年级和诗名不能为空。" };
      this.paint();
      this.renderToast();
      return;
    }
    if (this.poemEntries.some(entry => entry.level === cleanLevel && entry.name === cleanName)) {
      this.toast = { tone: "error", text: `《${cleanName}》已经存在于 ${cleanLevel}。` };
      this.paint();
      this.renderToast();
      return;
    }
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!lines.length) {
      this.toast = { tone: "error", text: "至少需要输入一句诗。" };
      this.paint();
      this.renderToast();
      return;
    }

    const entry = { level: cleanLevel, name: cleanName, type: type.trim() || "诗词" };
    const couplets = [];
    for (let i = 0; i < lines.length; i += 2) couplets.push(lines.slice(i, i + 2));
    const authorParts = authorText.trim() ? authorText.trim().split(/[·\s]+/).filter(Boolean) : ["佚名"];
    const poem = {
      id: this.fallbackPoemId(entry),
      title: cleanName,
      author: authorParts,
      couplets
    };
    const sections = {};
    for (let i = 0; i < 4; i += 1) sections[`s${i + 1}`] = createSection(i);

    try {
      await Promise.all([
        saveJsonFile(this.session?.token, entry, "poem.json", poem, null,
          `feat(题库): 新增《${cleanName}》诗文`),
        saveJsonFile(this.session?.token, entry, "exercise.json", { sections }, null,
          `feat(题库): 新增《${cleanName}》题库框架`)
      ]);
      const index = await loadPoemIndex(this.session?.token);
      await savePoemIndex(this.session?.token, this.buildPoemIndexAfterAdd(entry), index.sha,
        `feat(题库): 收录《${cleanName}》`);
      this.poemEntries.push(entry);
      this.selected = entry;
      this.poemQuery = "";
      this.render();
      this.toast = { tone: "success", text: `已新增《${cleanName}》，请继续编辑题目。` };
      this.renderToast();
    } catch (error) {
      this.toast = { tone: "error", text: error?.message || "新增诗失败，请重试。" };
      this.paint();
      this.renderToast();
    }
  }

  buildPoemIndexAfterAdd(entry) {
    const entries = [...this.poemEntries, entry];
    const groups = new Map();
    entries.forEach(item => {
      if (!groups.has(item.level)) groups.set(item.level, []);
      groups.get(item.level).push({ name: item.name, type: item.type || "诗词" });
    });
    return [...groups.entries()].map(([level, poem]) => ({ level, poem }));
  }

  async removePoem() {
    if (!this.selected) return;
    const entry = this.selected;
    if (this.draft?.dirty && !confirm("当前诗篇还有未提交的修改，确定删除？")) return;
    if (!confirm(`确定删除《${entry.name}》及其全部题目吗？此操作不可撤销。`)) return;

    try {
      await deletePoemData(this.session?.token, entry);
      const index = await loadPoemIndex(this.session?.token);
      const entries = this.poemEntries.filter(item =>
        !(item.level === entry.level && item.name === entry.name));
      this.poemEntries = entries;
      await savePoemIndex(this.session?.token, this.buildPoemIndex(), index.sha,
        `chore(题库): 删除《${entry.name}》`);
      this.poemEntries = entries;
      this.selected = entries[0] ?? null;
      this.draft = null;
      this.poemQuery = "";
      this.render();
      this.toast = { tone: "success", text: `已删除《${entry.name}》。` };
      this.renderToast();
    } catch (error) {
      this.toast = { tone: "error", text: error?.message || "删除诗失败，请重试。" };
      this.paint();
      this.renderToast();
    }
  }

  async loadSelected() {
    if (!this.selected) return;
    this.loading = true;
    this.loadError = "";
    this.draft = null;
    this.selectedSectionId = null;
    this.selectedLessonIndex = 0;
    this.selectedQuestionIndex = null;
    this.paint();

    const entry = this.selected;
    try {
      const [poem, file] = await Promise.all([
        loadPoem(entry),
        loadJsonFile(this.session?.token, entry, "exercise.json")
      ]);
      // 防止用户在等待期间又点了别的诗
      if (this.selected !== entry) return;

      const sections = renumberQuestions(cloneData(file.data.sections ?? {}));
      this.draft = {
        entry,
        poem,
        sha: file.sha,
        sections,
        dirty: false,
        path: file.path
      };
      const firstSection = Object.keys(sections)[0] ?? null;
      this.selectedSectionId = firstSection;
      const firstLesson = firstSection ? sections[firstSection].lessons?.[0] : null;
      this.selectedLessonIndex = 0;
      this.selectedQuestionIndex = firstLesson?.questions?.length ? 0 : null;
      // 换诗时详情区回到题目表单，别停在上一首的「课程设置」上
      this.detailMode = "question";
    } catch (error) {
      if (this.selected !== entry) return;
      if (error instanceof GitHubError && error.code === "unauthorized") {
        this.onSessionLost?.(error.message);
        return;
      }
      this.loadError = error?.message || "读取题库失败。";
    } finally {
      this.loading = false;
      this.paint();
    }
  }

  markDirty() {
    if (this.draft) this.draft.dirty = true;
    this.paint();
  }

  async save() {
    if (!this.draft || this.saving) return;
    const { entry, sections } = this.draft;

    // 提交前全量校验，避免把会崩掉页面的题目推上线
    const problems = [];
    renumberQuestions(sections);
    // 结构层先查一遍：空名课程、没有课程的阶段这些会直接让前端渲染出错
    validateLessons(sections).forEach(problem => {
      const sectionName = sections[problem.sectionId]?.name || problem.sectionId;
      const lesson = sections[problem.sectionId]?.lessons?.[problem.lessonIndex];
      const where = problem.lessonIndex < 0
        ? sectionName
        : `${sectionName} · ${lesson?.name || lesson?.id || `第 ${problem.lessonIndex + 1} 个课程`}`;
      problems.push(`${where}：${problem.errors.join("；")}`);
    });
    Object.entries(sections).forEach(([sectionId, section]) => {
      (section.lessons ?? []).forEach((lesson, lessonIndex) => {
        (lesson.questions ?? []).forEach((question, questionIndex) => {
          const errors = validateQuestion(this.normalizeForValidation(question), this.draft.poem);
          if (errors.length) {
            problems.push(
              `${section.name || sectionId} · ${lesson.name || lesson.id} · 第 ${questionIndex + 1} 题：` +
              errors.join("；")
            );
          }
        });
      });
    });
    if (problems.length) {
      this.toast = {
        tone: "error",
        text: `有 ${problems.length} 处需要修正，未提交：${problems.slice(0, 3).join(" ／ ")}` +
          (problems.length > 3 ? " …" : "")
      };
      this.paint();
      this.renderToast();
      return;
    }

    this.saving = true;
    this.paint();
    try {
      const result = await saveJsonFile(
        this.session?.token,
        entry,
        "exercise.json",
        { sections },
        this.draft.sha,
        `chore(题库): 手动编辑《${entry.name}》题目`
      );
      this.draft.sha = result.sha ?? this.draft.sha;
      this.draft.dirty = false;
      this.toast = {
        tone: "success",
        text: result.mode === "local"
          ? `已写入本地 ${result.path}${result.staged ? "，并已 git add（可在 Git 面板检查后提交）" : ""}。`
          : `已提交到 ${REPO.branch}，GitHub Pages 约 1 分钟后生效。`
      };
    } catch (error) {
      if (error instanceof GitHubError && error.code === "unauthorized") {
        this.saving = false;
        this.onSessionLost?.(error.message);
        return;
      }
      this.toast = { tone: "error", text: error?.message || "提交失败，请重试。" };
    } finally {
      this.saving = false;
      this.paint();
      if (this.toast) this.renderToast();
    }
  }

  /* ---------------------------------------------------------------- */
  /* 交互：事件委托                                                    */
  /* ---------------------------------------------------------------- */

  paint() {
    // 视图已被卸载（登出 / 返回首页）时，晚到的异步回调不要再往别处写字
    if (this.destroyed) return;
    const main = this.root.querySelector(".editor-main");
    if (!main) return this.render();

    // innerHTML 重建会销毁滚动容器，滚动位置随之归零 —— 接回去
    const scroll = this.captureScroll();
    main.innerHTML = this.renderMain();
    this.restoreScroll(scroll);
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.toastTimer);
    this.unbindKeyboard?.();
    this.unbindKeyboard = null;
  }

  renderToast() {
    const toast = this.root.querySelector(".editor-toast");
    if (!toast) return;
    clearTimeout(this.toastTimer);
    if (!this.toast) {
      toast.hidden = true;
      toast.textContent = "";
      return;
    }
    toast.hidden = false;
    toast.className = `editor-toast is-${this.toast.tone}`;
    toast.textContent = this.toast.text;
    this.toastTimer = window.setTimeout(() => {
      this.toast = null;
      this.renderToast();
    }, 6000);
  }

  /** 题库导入导出弹窗（与诗篇索引弹窗区分开，避免共用类名串扰） */
  get transferDialog() {
    return this.root.querySelector(".editor-transfer-backdrop:not(.editor-index-backdrop)");
  }

  openTransferDialog() {
    if (!this.draft) return;
    this.transferImportText = "";
    this.transferStatus = "";
    this.transferStatusTone = "";
    this.transferDialogOpen = true;
    this.render();
    this.transferDialog?.querySelector(".editor-transfer-export")?.focus();
  }

  closeTransferDialog() {
    this.transferDialogOpen = false;
    this.transferDialog?.setAttribute("hidden", "");
    this.root.querySelector(".editor-transfer-open")?.focus();
  }

  setTransferStatus(message, tone = "") {
    this.transferStatus = message;
    this.transferStatusTone = tone;
    const status = this.transferDialog?.querySelector(".editor-transfer-status");
    if (!status) return;
    status.textContent = message;
    status.className = `editor-transfer-status${tone ? ` is-${tone}` : ""}`;
  }

  async copyTransferJson() {
    const text = this.transferDialog?.querySelector(".editor-transfer-export")?.value;
    if (typeof text !== "string" || !text) {
      this.setTransferStatus("没有可复制的题库数据。", "error");
      return;
    }
    if (!navigator.clipboard?.writeText) {
      this.transferDialog?.querySelector(".editor-transfer-export")?.select();
      this.setTransferStatus("浏览器不支持自动复制，已选中 JSON 文本，请按 Ctrl+C 复制。", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      this.setTransferStatus("JSON 文本已复制。", "success");
    } catch (error) {
      this.transferDialog?.querySelector(".editor-transfer-export")?.select();
      this.setTransferStatus(error?.message || "自动复制失败，请选中文本后按 Ctrl+C。", "error");
    }
  }

  downloadTransferJson() {
    if (!this.draft) return;
    const text = this.transferDialog?.querySelector(".editor-transfer-export")?.value;
    if (typeof text !== "string" || !text) {
      this.setTransferStatus("没有可下载的题库数据。", "error");
      return;
    }
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const safeName = this.draft.entry.name.replace(/[\\/:*?"<>|]/g, "_");
    anchor.href = url;
    anchor.download = `${safeName}-题库.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.setTransferStatus("JSON 文件已开始下载。", "success");
  }

  async readTransferFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      this.transferImportText = await file.text();
      const input = this.transferDialog?.querySelector(".editor-transfer-import");
      if (input) input.value = this.transferImportText;
      this.setTransferStatus(`已读取文件：${file.name}`, "success");
    } catch (error) {
      this.setTransferStatus(error?.message || "读取文件失败。", "error");
    } finally {
      event.target.value = "";
    }
  }

  importTransferJson() {
    if (!this.draft) return;
    let imported;
    try {
      imported = JSON.parse(this.transferImportText);
    } catch (error) {
      this.setTransferStatus(`JSON 格式错误：${error.message}`, "error");
      return;
    }
    const source = imported && typeof imported === "object" && !Array.isArray(imported)
      ? imported.sections
      : null;
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      this.setTransferStatus("JSON 顶层必须包含 sections 对象。", "error");
      return;
    }
    for (const [sectionId, section] of Object.entries(source)) {
      if (!section || typeof section !== "object" || Array.isArray(section) ||
          !Array.isArray(section.lessons)) {
        this.setTransferStatus(`${sectionId} 阶段数据格式错误：lessons 必须是数组。`, "error");
        return;
      }
      for (const [lessonIndex, lesson] of section.lessons.entries()) {
        if (!lesson || typeof lesson !== "object" || Array.isArray(lesson) ||
            !Array.isArray(lesson.questions)) {
          this.setTransferStatus(`${sectionId} 第 ${lessonIndex + 1} 门课程格式错误：questions 必须是数组。`, "error");
          return;
        }
        for (const [questionIndex, question] of lesson.questions.entries()) {
          if (!question || typeof question !== "object" || Array.isArray(question) ||
              !Array.isArray(question.covered) || !Array.isArray(question.highlighted) ||
              !question.otherInfo || typeof question.otherInfo !== "object" ||
              Array.isArray(question.otherInfo)) {
            this.setTransferStatus(
              `${sectionId} 第 ${lessonIndex + 1} 门课程第 ${questionIndex + 1} 题的数据格式错误。`,
              "error"
            );
            return;
          }
        }
      }
    }

    const sections = normalizeSections(cloneData(source));
    const problems = [];
    validateLessons(sections).forEach(problem => {
      const sectionName = sections[problem.sectionId]?.name || problem.sectionId;
      const lesson = sections[problem.sectionId]?.lessons?.[problem.lessonIndex];
      const where = problem.lessonIndex < 0
        ? sectionName
        : `${sectionName} · ${lesson?.name || `第 ${problem.lessonIndex + 1} 个课程`}`;
      problems.push(`${where}：${problem.errors.join("；")}`);
    });
    Object.entries(sections).forEach(([sectionId, section]) => {
      section.lessons.forEach((lesson, lessonIndex) => {
        lesson.questions.forEach((question, questionIndex) => {
          const errors = validateQuestion(question, this.draft.poem);
          if (errors.length) {
            problems.push(
              `${section.name || sectionId} · ${lesson.name} · 第 ${questionIndex + 1} 题：` +
              errors.join("；")
            );
          }
        });
      });
    });
    if (problems.length) {
      this.setTransferStatus(
        `导入数据未通过校验：${problems.slice(0, 3).join(" ／ ")}` +
          (problems.length > 3 ? `（另有 ${problems.length - 3} 处）` : ""),
        "error"
      );
      return;
    }
    if (!confirm("导入会替换当前诗篇的整个题库草稿，继续吗？")) return;

    this.draft.sections = sections;
    this.selectedSectionId = Object.keys(sections)[0] ?? null;
    this.selectedLessonIndex = 0;
    this.selectedQuestionIndex = sections[this.selectedSectionId]?.lessons?.[0]?.questions?.length ? 0 : null;
    this.detailMode = "question";
    this.transferImportText = "";
    this.transferStatus = "";
    this.transferStatusTone = "";
    this.markDirty();
    this.closeTransferDialog();
    this.toast = { tone: "success", text: "题库 JSON 已导入到当前草稿；保存后才会写入题库。" };
    this.renderToast();
  }

  /* ---------------------------------------------------------------- */
  /* 诗篇索引 poems.json 编辑窗口                                        */
  /* ---------------------------------------------------------------- */

  /** 校验 poems.json 结构：顶层数组、年级分组、诗名/类型、重复项 */
  validatePoemIndex(text) {
    const errors = [];
    const warnings = [];
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      return {
        errors: [`JSON 语法错误：${error.message}`],
        warnings,
        stats: { levels: 0, poems: 0 }
      };
    }
    if (!Array.isArray(data)) {
      return {
        errors: ["索引顶层必须是数组，例如 [{\"level\":\"一年级\",\"poem\":[{\"name\":\"静夜思\",\"type\":\"诗词\"}]}]"],
        warnings,
        stats: { levels: 0, poems: 0 }
      };
    }

    const seenLevels = new Set();
    const seenEntries = new Set();
    const nextEntries = new Set();
    const known = new Set(this.poemEntries.map(entry => `${entry.level}/${entry.name}`));

    data.forEach((group, groupIndex) => {
      const tag = `第 ${groupIndex + 1} 组`;
      if (!group || typeof group !== "object" || Array.isArray(group)) {
        errors.push(`${tag}必须是对象`);
        return;
      }
      const level = String(group.level ?? "").trim();
      if (!level) {
        errors.push(`${tag}缺少 level（年级）`);
      } else if (seenLevels.has(level)) {
        errors.push(`${tag}的年级「${level}」重复`);
      } else {
        seenLevels.add(level);
      }
      if (!Array.isArray(group.poem)) {
        errors.push(`${tag}（${level || "未命名"}）的 poem 必须是数组`);
        return;
      }
      group.poem.forEach((item, itemIndex) => {
        const itemTag = `${tag}（${level || "未命名"}）第 ${itemIndex + 1} 篇`;
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          errors.push(`${itemTag}必须是对象`);
          return;
        }
        const name = String(item.name ?? "").trim();
        if (!name) errors.push(`${itemTag}缺少 name（诗名）`);
        if (item.type !== undefined && typeof item.type !== "string") {
          errors.push(`${itemTag}的 type 必须是字符串`);
        }
        if (level && name) {
          const key = `${level}/${name}`;
          if (seenEntries.has(key)) errors.push(`${itemTag}与前面的「${key}」重复`);
          seenEntries.add(key);
          nextEntries.add(key);
          if (!known.has(key)) {
            warnings.push(`新增「${key}」，请确认对应 poem.json 与 exercise.json 已存在`);
          }
        }
      });
    });

    const removed = [...known].filter(key => !nextEntries.has(key));
    if (removed.length) {
      warnings.push(`将移除 ${removed.length} 条索引（磁盘上的诗文与题库文件不会删除）`);
    }
    return {
      data: errors.length ? null : data,
      errors,
      warnings,
      stats: { levels: seenLevels.size, poems: seenEntries.size }
    };
  }

  /** 当前显示的索引窗口（JSON 或 GUI）；两个窗口共用类名，查询必须限定在可见窗口内 */
  get activeIndexDialog() {
    return this.root.querySelector(".editor-index-backdrop:not([hidden]) .editor-index-dialog")
      || this.root.querySelector(".editor-index-dialog");
  }

  /** 只刷新校验区、统计和保存按钮，不重建弹窗（避免丢失输入焦点） */
  refreshIndexValidation() {
    const validation = this.validatePoemIndex(this.indexDraftText);
    const dialog = this.activeIndexDialog;
    const box = dialog?.querySelector(".editor-index-validation");
    if (box) {
      box.className = `editor-index-validation${validation.errors.length ? " is-error" : ""}`;
      box.innerHTML = this.renderIndexValidationMarkup(validation);
    }
    const stats = dialog?.querySelector(".editor-index-stats");
    if (stats) stats.textContent = `${validation.stats.levels} 个年级 / ${validation.stats.poems} 篇`;
    const save = dialog?.querySelector(".editor-index-save");
    if (save) {
      save.disabled = this.indexLoading || this.indexSaving || validation.errors.length > 0;
    }
    const dirty = dialog?.querySelector(".editor-index-dirty");
    if (dirty && !this.indexDirty) dirty.remove();
    else if (!dirty && this.indexDirty) {
      dialog?.querySelector(".editor-index-hint")?.insertAdjacentHTML(
        "beforeend", `<span class="editor-dirty editor-index-dirty">● 未保存</span>`
      );
    }
  }

  setIndexStatus(message, tone = "") {
    this.indexStatus = message;
    this.indexStatusTone = tone;
    const status = this.activeIndexDialog?.querySelector(".editor-index-status");
    if (!status) return;
    status.textContent = message;
    status.className = `editor-transfer-status editor-index-status${tone ? ` is-${tone}` : ""}`;
  }

  /** JSON / GUI 两个索引窗口共用同一份草稿，切换窗口不会丢修改 */
  syncIndexGuiFromText() {
    const validation = this.validatePoemIndex(this.indexDraftText);
    this.indexGuiData = validation.data ? cloneData(validation.data) : [];
  }

  syncIndexTextFromGui() {
    this.indexDraftText = JSON.stringify(this.indexGuiData, null, 2) + "\n";
    this.indexDirty = true;
  }

  focusIndexEditor() {
    if (this.indexMode === "gui") {
      this.root.querySelector(".editor-index-gui-filter-input")?.focus();
    } else {
      this.root.querySelector(".editor-index-textarea")?.focus();
    }
  }

  openIndexDialog(mode = "json") {
    if (this.indexDialogOpen) {
      if (this.indexMode === mode) return;
      this.indexMode = mode;
      this.syncIndexGuiFromText();
      this.render();
      this.focusIndexEditor();
      return;
    }
    this.indexMode = mode;
    this.indexDialogOpen = true;
    this.indexDirty = false;
    this.indexDraftText = JSON.stringify(this.buildPoemIndex(), null, 2) + "\n";
    this.syncIndexGuiFromText();
    this.render();
    this.focusIndexEditor();
    this.loadIndexIntoDialog();
  }

  closeIndexDialog() {
    if (this.indexDialogOpen && this.indexDirty &&
        !confirm("诗篇索引还有未保存的修改，确定关闭？")) return;
    this.indexDialogOpen = false;
    this.root.querySelectorAll(".editor-index-backdrop").forEach(node => node.setAttribute("hidden", ""));
    this.root.querySelector(this.indexMode === "gui" ? ".editor-index-gui-open" : ".editor-index-open")?.focus();
  }

  /** 从磁盘 / GitHub 读取最新的 poems.json 填进编辑窗口 */
  async loadIndexIntoDialog() {
    this.indexLoading = true;
    this.indexStatus = "";
    this.indexStatusTone = "";
    const version = ++this.indexLoadVersion;
    this.render();
    try {
      const index = await loadPoemIndex(this.session?.token);
      if (!this.indexDialogOpen || version !== this.indexLoadVersion) return;
      this.indexSha = index.sha;
      if (this.indexDirty) {
        // 读取期间用户已经开始编辑：保留草稿，避免把刚打的内容冲掉
        this.indexStatus = "已读到最新索引，但当前有未保存修改，已保留你的编辑；点「重新读取」可覆盖。";
        this.indexStatusTone = "";
      } else {
        this.indexDraftText = JSON.stringify(index.data, null, 2) + "\n";
        this.syncIndexGuiFromText();
        this.setIndexStatus("已读取最新的 poems.json。", "success");
      }
    } catch (error) {
      if (!this.indexDialogOpen || version !== this.indexLoadVersion) return;
      if (error instanceof GitHubError && error.code === "unauthorized") {
        this.onSessionLost?.(error.message);
        return;
      }
      this.indexStatus = error?.message || "读取 poems.json 失败。";
      this.indexStatusTone = "error";
    } finally {
      if (version === this.indexLoadVersion) {
        this.indexLoading = false;
        if (this.indexDialogOpen) {
          this.render();
          this.focusIndexEditor();
        }
      }
    }
  }

  handleIndexInput(event) {
    this.indexDraftText = event.target.value;
    this.indexDirty = true;
    this.syncIndexGuiFromText();
    this.refreshIndexValidation();
  }

  async readIndexFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      this.indexDraftText = await file.text();
      this.syncIndexGuiFromText();
      this.indexDirty = true;
      this.setIndexStatus(`已读取文件：${file.name}，检查无误后点「保存」写入 poems.json。`, "success");
      this.render();
    } catch (error) {
      this.setIndexStatus(error?.message || "读取文件失败。", "error");
    } finally {
      event.target.value = "";
    }
  }

  async copyIndexJson() {
    const text = this.indexDraftText;
    if (typeof text !== "string" || !text) {
      this.setIndexStatus("没有可复制的索引内容。", "error");
      return;
    }
    if (!navigator.clipboard?.writeText) {
      this.root.querySelector(".editor-index-textarea")?.select();
      this.setIndexStatus("浏览器不支持自动复制，切到「JSON 编辑」选中文本后按 Ctrl+C 复制。", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      this.setIndexStatus("索引 JSON 已复制。", "success");
    } catch (error) {
      this.root.querySelector(".editor-index-textarea")?.select();
      this.setIndexStatus(error?.message || "自动复制失败，切到「JSON 编辑」选中文本后按 Ctrl+C。", "error");
    }
  }

  downloadIndexJson() {
    const text = this.indexDraftText;
    if (typeof text !== "string" || !text) {
      this.setIndexStatus("没有可下载的索引内容。", "error");
      return;
    }
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "poems.json";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.setIndexStatus("poems.json 已开始下载。", "success");
  }

  /** GUI 窗口：输入年级名、诗名或类型时只改内存与草稿文本，不重建列表（保住焦点） */
  handleIndexGuiInput(event) {
    const target = event.target;
    if (target.matches(".editor-index-gui-filter-input")) {
      this.indexGuiFilter = target.value;
      const container = this.root.querySelector(".editor-index-gui-groups");
      if (container) container.innerHTML = this.renderIndexGuiGroups();
      return;
    }
    const field = target.dataset.guiField;
    if (!field) return;
    const g = Number(target.dataset.guiLevel);
    const p = Number(target.dataset.guiPoem);
    const group = this.indexGuiData[g];
    if (!group) return;
    if (field === "level") {
      group.level = target.value;
    } else if (field === "name" || field === "type") {
      const item = group.poem?.[p];
      if (!item) return;
      item[field] = target.value;
    } else return;
    this.syncIndexTextFromGui();
    this.refreshIndexValidation();
  }

  /** GUI 窗口：新增 / 删除 / 上移下移年级与诗篇 */
  handleIndexGuiClick(event) {
    const button = event.target.closest("[data-gui-action]");
    if (!button) return;
    const action = button.dataset.guiAction;
    const g = Number(button.dataset.g);
    const p = Number(button.dataset.p);
    const dir = Number(button.dataset.dir || 0);
    const groups = this.indexGuiData;
    let status = "";

    if (action === "add-level") {
      const input = this.root.querySelector(".editor-index-gui-new-level");
      const level = String(input?.value ?? "").trim();
      if (!level) { this.setIndexStatus("请先填写新年级名称。", "error"); return; }
      if (groups.some(item => String(item.level).trim() === level)) {
        this.setIndexStatus(`年级「${level}」已存在。`, "error");
        return;
      }
      groups.push({ level, poem: [] });
      status = `已新增年级「${level}」。`;
    } else if (action === "add-poem") {
      const group = groups[g];
      if (!group) return;
      const nameInput = this.root.querySelector(`.editor-index-gui-new-name[data-gui-new-poem="${g}"]`);
      const typeInput = this.root.querySelector(`.editor-index-gui-new-type[data-gui-new-poem-type="${g}"]`);
      const name = String(nameInput?.value ?? "").trim();
      if (!name) { this.setIndexStatus("请先填写新诗名。", "error"); return; }
      group.poem ??= [];
      if (group.poem.some(item => String(item.name).trim() === name)) {
        this.setIndexStatus(`「${group.level}」下已存在《${name}》。`, "error");
        return;
      }
      group.poem.push({ name, type: String(typeInput?.value ?? "诗词").trim() || "诗词" });
      status = `已在「${group.level}」下新增《${name}》。`;
    } else if (action === "remove-level") {
      const group = groups[g];
      if (!group) return;
      if (!confirm(`删除年级「${group.level || "未命名"}」及其 ${(group.poem ?? []).length} 篇索引？（不会删除磁盘文件）`)) return;
      groups.splice(g, 1);
    } else if (action === "remove-poem") {
      const group = groups[g];
      const item = group?.poem?.[p];
      if (!item) return;
      if (!confirm(`从「${group.level}」中移除《${item.name || "未命名"}》的索引？（不会删除磁盘文件）`)) return;
      group.poem.splice(p, 1);
    } else if (action === "move-level") {
      const target = g + dir;
      if (target < 0 || target >= groups.length) return;
      [groups[g], groups[target]] = [groups[target], groups[g]];
    } else if (action === "move-poem") {
      const group = groups[g];
      const target = p + dir;
      if (!group?.poem || target < 0 || target >= group.poem.length) return;
      [group.poem[p], group.poem[target]] = [group.poem[target], group.poem[p]];
    } else return;

    this.syncIndexTextFromGui();
    this.setIndexStatus(status, status ? "success" : "");
    this.render();
    this.root.querySelector(".editor-index-gui-filter-input")?.focus();
  }

  /** 在新增年级 / 新增诗篇的输入框里按回车即可添加 */
  handleIndexGuiKeydown(event) {
    if (event.key !== "Enter") return;
    const target = event.target;
    let button = null;
    if (target.dataset.guiNewLevel !== undefined) {
      button = this.root.querySelector('.editor-index-gui-add-level [data-gui-action="add-level"]');
    } else if (target.dataset.guiNewPoem !== undefined) {
      button = this.root.querySelector(
        `[data-gui-action="add-poem"][data-g="${target.dataset.guiNewPoem}"]`
      );
    }
    if (button) {
      event.preventDefault();
      button.click();
    }
  }

  /** 把新索引同步给编辑器 sidebar 和首页 POEMS（就地修改，避免刷新页面） */
  applyPoemIndex(data) {
    const entries = (data ?? []).flatMap(({ level, poem }) =>
      (poem ?? []).map(({ name, type }) => ({ level, name, type }))
    );
    this.poemEntries = entries;
    // POEMS 是模块级常量数组，就地更新让返回选诗时立刻看到新目录
    POEMS.splice(0, POEMS.length, ...entries);
    if (this.selected && !entries.some(entry =>
        entry.level === this.selected.level && entry.name === this.selected.name)) {
      this.selected = entries[0] ?? null;
      this.draft = null;
    }
    this.poemQuery = "";
    this.selectedSectionId = null;
    this.selectedLessonIndex = 0;
    this.selectedQuestionIndex = null;
  }

  async saveIndex() {
    if (this.indexSaving || this.indexLoading) return;
    const validation = this.validatePoemIndex(this.indexDraftText);
    if (validation.errors.length) {
      this.setIndexStatus(validation.errors[0], "error");
      return;
    }
    if (!confirm("保存 poems.json 会更新首页的诗篇目录，确定继续吗？")) return;

    this.indexSaving = true;
    this.render();
    try {
      const result = await savePoemIndex(
        this.session?.token,
        validation.data,
        this.indexSha,
        "chore(题库): 编辑诗篇索引 poems.json"
      );
      this.indexSha = result.sha ?? this.indexSha;
      this.indexDraftText = JSON.stringify(validation.data, null, 2) + "\n";
      this.indexGuiData = cloneData(validation.data);
      this.indexDirty = false;
      this.applyPoemIndex(validation.data);
      this.indexStatus = result.mode === "local"
        ? `已写入本地 ${result.path}${result.staged ? "，并已 git add（可在 Git 面板检查后提交）" : ""}。`
        : `已提交到 ${REPO.branch}，GitHub Pages 约 1 分钟后生效。`;
      this.indexStatusTone = "success";
      this.toast = {
        tone: "success",
        text: `诗篇索引已保存：${validation.stats.levels} 个年级、${validation.stats.poems} 篇。`
      };
    } catch (error) {
      if (error instanceof GitHubError && error.code === "unauthorized") {
        this.indexSaving = false;
        this.onSessionLost?.(error.message);
        return;
      }
      this.indexStatus = error?.message || "保存 poems.json 失败，请重试。";
      this.indexStatusTone = "error";
    } finally {
      this.indexSaving = false;
      this.render();
      if (this.toast) this.renderToast();
    }
  }

  bindShellEvents() {
    this.root.querySelector(".editor-back")?.addEventListener("click", () => this.exit());
    const transferDialog = this.transferDialog;
    transferDialog?.querySelectorAll(".editor-transfer-close").forEach(button => {
      button.addEventListener("click", () => this.closeTransferDialog());
    });
    transferDialog?.addEventListener("click", event => {
      if (event.target === event.currentTarget) this.closeTransferDialog();
    });
    transferDialog?.querySelector(".editor-transfer-copy")
      ?.addEventListener("click", () => this.copyTransferJson());
    transferDialog?.querySelector(".editor-transfer-download")
      ?.addEventListener("click", () => this.downloadTransferJson());
    transferDialog?.querySelector(".editor-transfer-import")
      ?.addEventListener("input", event => {
        this.transferImportText = event.target.value;
        this.setTransferStatus("", "");
      });
    transferDialog?.querySelector(".editor-transfer-file-input")
      ?.addEventListener("change", event => this.readTransferFile(event));
    transferDialog?.querySelector(".editor-transfer-apply")
      ?.addEventListener("click", () => this.importTransferJson());
    // 诗篇索引编辑窗口（JSON / GUI 共用草稿、导入导出与保存）
    this.root.querySelector(".editor-index-open")
      ?.addEventListener("click", () => this.openIndexDialog("json"));
    this.root.querySelector(".editor-index-gui-open")
      ?.addEventListener("click", () => this.openIndexDialog("gui"));
    this.root.querySelector(".editor-index-switch-gui")
      ?.addEventListener("click", () => this.openIndexDialog("gui"));
    this.root.querySelector(".editor-index-switch-json")
      ?.addEventListener("click", () => this.openIndexDialog("json"));
    this.root.querySelectorAll(".editor-index-close").forEach(button => {
      button.addEventListener("click", () => this.closeIndexDialog());
    });
    this.root.querySelectorAll(".editor-index-backdrop").forEach(backdrop => {
      backdrop.addEventListener("click", event => {
        if (event.target === event.currentTarget) this.closeIndexDialog();
      });
    });
    const indexDialog = this.activeIndexDialog;
    indexDialog?.querySelector(".editor-index-reload")
      ?.addEventListener("click", () => this.loadIndexIntoDialog());
    indexDialog?.querySelector(".editor-index-copy")
      ?.addEventListener("click", () => this.copyIndexJson());
    indexDialog?.querySelector(".editor-index-download")
      ?.addEventListener("click", () => this.downloadIndexJson());
    indexDialog?.querySelector(".editor-index-file-input")
      ?.addEventListener("change", event => this.readIndexFile(event));
    indexDialog?.querySelector(".editor-index-textarea")
      ?.addEventListener("input", event => this.handleIndexInput(event));
    indexDialog?.querySelector(".editor-index-save")
      ?.addEventListener("click", () => this.saveIndex());
    const guiBody = indexDialog?.querySelector(".editor-index-gui-body");
    guiBody?.addEventListener("input", event => this.handleIndexGuiInput(event));
    guiBody?.addEventListener("change", event => this.handleIndexGuiInput(event));
    guiBody?.addEventListener("click", event => this.handleIndexGuiClick(event));
    guiBody?.addEventListener("keydown", event => this.handleIndexGuiKeydown(event));
    // 快捷键说明面板
    this.root.querySelector(".editor-shortcuts-toggle")
      ?.addEventListener("click", () => this.toggleShortcutPanel());
    this.root.querySelector(".editor-shortcuts-close")
      ?.addEventListener("click", () => this.toggleShortcutPanel(false));
    this.root.querySelector(".editor-shortcuts")
      ?.addEventListener("click", event => {
        // 点遮罩空白处关闭
        if (event.target.classList.contains("editor-shortcuts")) this.toggleShortcutPanel(false);
      });
    this.root.querySelector(".editor-logout")?.addEventListener("click", () => {
      if (this.draft?.dirty && !confirm("还有未提交的修改，确定退出登录？")) return;
      this.session = null;
      this.onSessionLost?.("已退出登录。");
    });

    this.root.querySelector(".editor-poem-search-input")
      ?.addEventListener("input", event => {
        this.poemQuery = event.target.value;
        const list = this.root.querySelector(".editor-poem-list");
        if (list) list.innerHTML = this.renderPoemList();
        this.bindPoemItemEvents();
      });
    this.root.querySelector(".editor-add-poem")
      ?.addEventListener("click", () => this.addPoem());
    this.root.querySelector(".editor-remove-poem")
      ?.addEventListener("click", () => this.removePoem());

    this.bindPoemItemEvents();

    this.root.querySelector(".editor-shell")
      ?.addEventListener("click", event => this.handleClick(event));
    this.root.addEventListener("contextmenu", event => this.handleContextMenu(event));
    this.root.addEventListener("mousedown", event => {
      if (!this.menu) return;
      if (event.target.closest("[data-menu]")) return;
      this.closeMenu();
    }, true);

    this.unbindMenuKeys?.();
    const onMenuKey = event => {
      if (!this.menu) return;
      if (this.handleMenuKeydown(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", onMenuKey, true);
    this.unbindMenuKeys = () => window.removeEventListener("keydown", onMenuKey, true);

    this.unbindMenuBlur?.();
    const onBlur = () => { if (this.menu) this.closeMenu(); };
    window.addEventListener("blur", onBlur);
    this.unbindMenuBlur = () => window.removeEventListener("blur", onBlur);

    const main = this.root.querySelector(".editor-main");
    main?.addEventListener("change", event => this.handleChange(event));
    main?.addEventListener("input", event => this.handleMainInput(event));
    main?.addEventListener("paste", event => this.handleMainPaste(event));

    this.bindKeyboard();
  }

  bindPoemItemEvents() {
    this.root.querySelectorAll(".editor-poem-item").forEach(button => {
      button.addEventListener("click", () => {
        const entry = {
          level: button.dataset.level,
          name: button.dataset.poem,
          type: button.dataset.type || this.poemEntries.find(item =>
            item.level === button.dataset.level && item.name === button.dataset.poem)?.type
        };
        if (this.selected && this.selected.level === entry.level &&
            this.selected.name === entry.name) return;
        if (this.draft?.dirty && !confirm("当前诗篇还有未提交的修改，确定切换？")) return;
        this.selected = entry;
        this.root.querySelectorAll(".editor-poem-item").forEach(item => {
          const active = item.dataset.level === entry.level && item.dataset.poem === entry.name;
          item.classList.toggle("is-active", active);
          item.setAttribute("aria-current", String(active));
        });
        this.loadSelected();
      });
    });
  }

  /** 挂快捷键。render() 会被反复调用，所以先解绑旧的，避免叠加。 */
  bindKeyboard() {
    this.unbindKeyboard?.();
    this.unbindKeyboard = bindShortcuts({
      save: () => this.indexDialogOpen ? this.saveIndex() : this.save(),
      nextQuestion: () => this.stepQuestion(1),
      prevQuestion: () => this.stepQuestion(-1),
      nextLesson: () => this.stepLesson(1),
      prevLesson: () => this.stepLesson(-1),
      duplicateQuestion: () => this.duplicateQuestion(),
      addQuestion: () => this.addQuestion(),
      deleteQuestion: () => this.deleteQuestion(),
      moveOptionUp: () => this.nudgeSelectedOption(-1),
      moveOptionDown: () => this.nudgeSelectedOption(1),
      exitQuestion: () => {
        if (this.indexDialogOpen && !this.transferDialogOpen) {
          this.closeIndexDialog();
          return;
        }
        this.exitQuestion();
      }
    });
  }

  /* ---------------------------------------------------------------- */
  /* 快捷键动作                                                        */
  /* ---------------------------------------------------------------- */

  /** 在题目列表里前后移动一题，跨小节时自动跳转 */
  stepQuestion(delta) {
    const lesson = this.currentLesson();
    if (!lesson?.questions?.length) return;
    const next = (this.selectedQuestionIndex ?? 0) + delta;
    if (next >= 0 && next < lesson.questions.length) {
      this.selectedQuestionIndex = next;
      this.render();
      this.focusQuestionItem();
      return;
    }
    // 越界了就去相邻小节
    this.stepLesson(delta, delta > 0 ? 0 : -1);
  }

  /** 切换小节；atEnd 指定落到第几题 */
  stepLesson(delta, atEnd) {
    if (!this.draft) return;
    const ids = Object.keys(this.draft.sections ?? {});
    const index = ids.indexOf(this.selectedSectionId);
    const target = ids[index + delta];
    if (!target) return;
    this.selectedSectionId = target;
    const lessons = this.draft.sections[target]?.lessons ?? [];
    this.selectedLessonIndex = 0;
    const count = lessons[0]?.questions?.length ?? 0;
    this.selectedQuestionIndex = count
      ? (atEnd === -1 ? count - 1 : 0)
      : null;
    this.detailMode = "question";
    this.render();
    this.focusQuestionItem();
  }

  /** 把键盘焦点放到当前题目上，方便连续操作 */
  focusQuestionItem() {
    const item = this.root.querySelector(".editor-question-item.is-active")
      ?? this.root.querySelector(".editor-question-item");
    item?.focus?.();
  }

  /** Delete：删除当前题目后把焦点挪到新选中的题 */
  deleteQuestion() {
    const lesson = this.currentLesson();
    const question = this.currentQuestion();
    if (!lesson || !question) return;
    if (!confirm("确定删除这道题？")) return;
    lesson.questions.splice(this.selectedQuestionIndex, 1);
    renumberQuestions(this.draft.sections);
    this.selectedQuestionIndex = lesson.questions.length
      ? Math.min(this.selectedQuestionIndex, lesson.questions.length - 1)
      : null;
    this.markDirty();
    this.focusQuestionItem();
  }

  /** Alt/Ctrl + 上下：移动当前选项 */
  nudgeSelectedOption(delta) {
    const options = this.currentQuestion()?.otherInfo?.options;
    if (!Array.isArray(options) || options.length < 2) return;
    // 用当前获得焦点的选项输入框定位；没焦点就动第一个
    const active = document.activeElement;
    const index = Number(active?.dataset?.option);
    const from = Number.isInteger(index) ? index : 0;
    const to = from + delta;
    if (to < 0 || to >= options.length) return;
    this.moveOption(from, delta);
  }

  /** Esc：先关快捷键面板；面板没开时收起到题目列表（同时把焦点从输入框里放出来） */
  exitQuestion() {
    const panel = this.root.querySelector(".editor-shortcuts");
    if (panel && !panel.hidden) {
      this.toggleShortcutPanel(false);
      return;
    }
    // 正在输入时，Esc 先只「离开输入框」——浏览器默认行为就是失焦，
    // 不拦着，用户可以接着按第二下 Esc 退回题目列表。
    if (isEditingField(document.activeElement)) return;
    if (this.selectedQuestionIndex === null) return;
    this.selectedQuestionIndex = null;
    this.render();
    this.root.querySelector(".editor-detail")?.focus?.();
  }

  handleMainPaste(event) {
    const target = event.target;
    if (target?.dataset?.pinyin !== "tone") return;
    const text = event.clipboardData?.getData("text");
    if (!text) return;
    const converted = numbersToTone(text);
    if (converted === text) return; // 没有数字声调，走浏览器默认粘贴
    event.preventDefault();
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? start;
    target.value = target.value.slice(0, start) + converted + target.value.slice(end);
    const pos = start + converted.length;
    target.setSelectionRange(pos, pos);
    // 复用 input 处理，把值同步进数据模型
    this.handleMainInput({ target });
  }

  /**
   * 右键：在阶段标签或课程标题上弹菜单。
   * 只拦这两处，其余地方保留浏览器原生菜单（方便复制文字、看链接）。
   */
  handleContextMenu(event) {
    if (!this.draft) return;

    const menuItem = event.target.closest("[data-menu]");
    if (menuItem) {
      // 菜单自己身上右键不重开
      event.preventDefault();
      return;
    }

    const sectionTab = event.target.closest(".editor-section-tab");
    if (sectionTab && !sectionTab.classList.contains("editor-section-add")) {
      event.preventDefault();
      // 右键也顺带选中，避免「菜单显示的是别的阶段」
      const sectionId = sectionTab.dataset.section;
      if (sectionId !== this.selectedSectionId) {
        this.selectedSectionId = sectionId;
        this.selectedLessonIndex = 0;
        this.selectedQuestionIndex = null;
        this.detailMode = "question";
      }
      this.openMenu({ kind: "section", sectionId }, event);
      return;
    }

    const lessonHead = event.target.closest(".editor-lesson-head");
    if (lessonHead) {
      event.preventDefault();
      this.openMenu({
        kind: "lesson",
        sectionId: this.selectedSectionId,
        lessonIndex: Number(lessonHead.dataset.lesson)
      }, event);
    }
  }

  handleClick(event) {
    const target = event.target;

    // 右键菜单里的条目（遮罩本体由 mousedown 负责关闭，这里只要不往下走）
    const menuItem = target.closest("[data-menu-index]");
    if (menuItem) return this.runMenuAction(Number(menuItem.dataset.menuIndex));
    if (target.closest("[data-menu-layer]")) return;

    if (target.closest(".editor-retry")) return this.loadSelected();
    if (target.closest(".editor-transfer-open")) return this.openTransferDialog();
    if (target.closest(".editor-save")) return this.save();
    if (target.closest(".editor-reload")) {
      if (this.draft?.dirty) return;
      return this.loadSelected();
    }

    const sectionTab = target.closest(".editor-section-tab");
    // 末尾那个「+」也是 .editor-section-tab，别让它走到「切阶段」分支
    if (sectionTab && !sectionTab.classList.contains("editor-section-add")) {
      this.selectedSectionId = sectionTab.dataset.section;
      this.selectedLessonIndex = 0;
      this.detailMode = "question";
      // 切阶段后直接落到第一节第一题，避免详情区只剩占位提示
      this.selectedQuestionIndex =
        this.draft?.sections[this.selectedSectionId]?.lessons?.[0]?.questions?.length ? 0 : null;
      this.render();
      return;
    }

    const lessonHead = target.closest(".editor-lesson-head");
    if (lessonHead) {
      const index = Number(lessonHead.dataset.lesson);
      if (index === this.selectedLessonIndex) {
        this.selectedLessonIndex = -1;
      } else {
        this.selectedLessonIndex = index;
        this.selectedQuestionIndex = 0;
      }
      this.detailMode = "question";
      this.render();
      return;
    }

    const questionItem = target.closest(".editor-question-item");
    if (questionItem) {
      this.selectedQuestionIndex = Number(questionItem.dataset.question);
      this.detailMode = "question";
      this.render();
      return;
    }

    /* ---- 阶段 ---- */
    const addSection = target.closest(".editor-section-add");
    if (addSection) return this.addSection();

    const sectionDone = target.closest(".editor-section-done");
    if (sectionDone) {
      this.detailMode = "question";
      this.render();
      return;
    }

    /* ---- 课程 ---- */
    const lessonDone = target.closest(".editor-lesson-done");
    if (lessonDone) {
      this.detailMode = "question";
      this.render();
      return;
    }

    // 课程设置里的题目 / 课程快速跳转
    const openQuestion = target.closest(".editor-open-question");
    if (openQuestion) {
      this.selectedQuestionIndex = Number(openQuestion.dataset.question);
      this.detailMode = "question";
      this.render();
      return;
    }

    const openLesson = target.closest(".editor-open-lesson");
    if (openLesson) {
      this.selectedLessonIndex = Number(openLesson.dataset.lesson);
      this.selectedQuestionIndex = null;
      this.detailMode = "lesson";
      this.render();
      return;
    }

    if (target.closest(".editor-add-lesson")) return this.addLesson();
    if (target.closest(".editor-remove-lesson")) return this.removeLesson();
    if (target.closest(".editor-add-question")) return this.addQuestion();
    if (target.closest(".editor-duplicate")) return this.duplicateQuestion();
    if (target.closest(".editor-delete")) return this.deleteQuestion();

    const addCoord = target.closest(".editor-add-coord");
    if (addCoord) return this.addListItem(addCoord.dataset.list);

    const removeCoord = target.closest(".editor-coord-remove");
    if (removeCoord) {
      return this.removeCoordinate(removeCoord.dataset.coordRemove,
        Number(removeCoord.dataset.index));
    }

    if (target.closest(".editor-option-remove")) {
      return this.removeOption(Number(target.closest(".editor-option-remove").dataset.option));
    }
    if (target.closest(".editor-option-up")) {
      return this.moveOption(Number(target.closest(".editor-option-up").dataset.option));
    }
    if (target.closest(".editor-line-remove")) {
      return this.removeOrderLine(Number(target.closest(".editor-line-remove").dataset.line));
    }
    if (target.closest(".editor-line-up")) {
      return this.moveOrderLine(Number(target.closest(".editor-line-up").dataset.line));
    }
  }

  handleMainInput(event) {
    const field = event.target.dataset.field;
    if (!field) return;
    const question = this.currentQuestion();
    if (!question) return;

    // 拼音框：边打边把 "chuang2" 变成 "chuáng"，省得用户自己找声调字符
    if (event.target.dataset.pinyin === "tone") {
      convertInputInPlace(event.target);
    }

    if (field === "prompt") {
      question.prompt = event.target.value;
    } else if (field === "otherInfo.line") {
      question.otherInfo.line = event.target.value;
    } else if (field === "otherInfo.content") {
      question.otherInfo.content = event.target.value;
    } else if (field === "otherInfo.answer") {
      question.otherInfo.answer = event.target.value;
    } else if (field === "pinyinInfo.pinyin") {
      question.pinyinInfo.pinyin = event.target.value;
    } else {
      return;
    }
    // 输入过程中不整页重绘（会丢焦点），只更新校验提示
    this.draft.dirty = true;
    this.refreshValidation();
  }

  /**
   * 详情区里所有 change 事件的唯一入口。
   * 以前是「每题字段」一个监听、课程设置又一个监听，两处都挂 change 容易漏；
   * 现在按带的数据属性分派，新增一类表单只要加一个分支。
   */
  handleChange(event) {
    const target = event.target;
    if (target.closest("[data-lesson-form]")) return this.handleLessonChange(target);
    if (target.closest("[data-section-form]")) return this.handleSectionChange(target);
    return this.handleMainChange(event);
  }

  /** 课程设置表单：名称 / 随机出题 */
  handleLessonChange(target) {
    const lesson = this.currentLesson();
    if (!lesson) return;

    // 左栏课程卡片上的「随机出题」快捷勾选
    if (target.dataset.lessonShuffle !== undefined) {
      lesson.shuffle = Boolean(target.checked);
      return this.markDirty();
    }

    const field = target.dataset.lessonField;
    if (field === "name") {
      lesson.name = target.value.trim();
      return this.markDirty();
    }
    if (field === "shuffle") {
      lesson.shuffle = Boolean(target.checked);
      return this.markDirty();
    }
  }

  /** 阶段设置表单：名称 */
  handleSectionChange(target) {
    const section = this.draft?.sections?.[this.selectedSectionId];
    if (!section) return;
    if (target.dataset.sectionField === "name") {
      section.name = target.value.trim();
      return this.markDirty();
    }
  }

  handleMainChange(event) {
    const target = event.target;
    const question = this.currentQuestion();
    if (!question) return;

    // 拼音框兜底：粘贴、输入法提交等路径不一定触发 input，
    // 失焦时再转一次，同时把结果写回数据模型。
    if (target.dataset.pinyin === "tone") {
      const converted = numbersToTone(target.value);
      if (converted !== target.value) target.value = converted;
      question.pinyinInfo.pinyin = converted;
      this.draft.dirty = true;
      this.refreshValidation();
    }

    if (target.dataset.field === "type") {
      const next = createQuestion(target.value, this.draft.poem);
      Object.assign(question, {
        type: next.type,
        prompt: next.prompt,
        otherInfo: next.otherInfo,
        pinyinInfo: next.pinyinInfo,
        highlighted: next.highlighted,
        covered: next.covered
      });
      return this.markDirty();
    }

    if (target.dataset.field === "pinyinInfo.show") {
      question.pinyinInfo.show = target.checked;
      question.pinyinInfo.pinyin ||= "";
      return this.markDirty();
    }

    if (target.dataset.coord) {
      const listName = target.dataset.coord;
      const index = Number(target.dataset.index);
      const parsed = parseCoordinate(target.value);
      question[listName][index] = parsed ?? [1, 1];
      return this.markDirty();
    }

    if (target.dataset.option !== undefined) {
      const index = Number(target.dataset.option);
      question.otherInfo.options[index] = target.value;
      return this.markDirty();
    }

    if (target.dataset.line !== undefined) {
      const index = Number(target.dataset.line);
      question.otherInfo.lines[index] = target.value;
      // 排序题的 covered 与 lines 一一对应，句子变了同步覆盖坐标
      return this.markDirty();
    }
  }

  /** 只重绘校验区，保持输入焦点 */
  refreshValidation() {
    const form = this.root.querySelector("[data-question-form]");
    const question = this.currentQuestion();
    if (!form || !question || !this.draft) return;
    const errors = validateQuestion(this.normalizeForValidation(question), this.draft.poem);
    const existing = form.querySelector(".editor-errors, .editor-ok");
    const markup = errors.length
      ? `<ul class="editor-errors" role="alert">
          ${errors.map(error => `<li>${escapeHtml(error)}</li>`).join("")}
        </ul>`
      : `<p class="editor-ok">✓ 这道题通过校验</p>`;
    if (existing) {
      existing.outerHTML = markup;
    } else {
      form.insertAdjacentHTML("beforeend", markup);
    }
    // 左侧列表的摘要同步更新
    const item = this.root.querySelector(
      `.editor-question-item[data-question="${this.selectedQuestionIndex}"] .editor-question-text`
    );
    if (item) item.textContent = this.questionSummary(question);
    const dirtyFlag = this.root.querySelector(".editor-dirty");
    if (!dirtyFlag && this.draft.dirty) {
      this.root.querySelector(".editor-toolbar-meta")?.insertAdjacentHTML(
        "beforeend", `<span class="editor-dirty">● 未保存</span>`
      );
    }
  }

  /* ---------------------------------------------------------------- */
  /* 增删改                                                            */
  /* ---------------------------------------------------------------- */

  /* ---------------------------------------------------------------- */
  /* 阶段 / 课程操作                                                    */
  /* 都接受显式参数：右键菜单作用在「被右键的那一行」，不一定是当前选中的 */
  /* ---------------------------------------------------------------- */

  /** 把选中状态挪到某一阶段 / 某门课，并切到指定视图 */
  select(sectionId, lessonIndex, { mode = "question", questionIndex = 0 } = {}) {
    if (sectionId && this.draft?.sections?.[sectionId]) this.selectedSectionId = sectionId;
    if (Number.isInteger(lessonIndex)) {
      const lessons = this.draft?.sections?.[this.selectedSectionId]?.lessons ?? [];
      this.selectedLessonIndex = Math.max(0, Math.min(lessonIndex, lessons.length - 1));
    }
    this.detailMode = mode;
    this.selectedQuestionIndex = mode === "question" ? questionIndex : null;
  }

  openSectionSettings(sectionId) {
    if (!this.draft?.sections?.[sectionId]) return;
    this.select(sectionId, null, { mode: "section" });
    this.render();
  }

  openLessonSettings(sectionId, lessonIndex) {
    this.select(sectionId, lessonIndex, { mode: "lesson" });
    this.render();
  }

  toggleLessonShuffle(sectionId, lessonIndex) {
    const lesson = this.draft?.sections?.[sectionId]?.lessons?.[lessonIndex];
    if (!lesson) return;
    lesson.shuffle = !lesson.shuffle;
    this.toast = { tone: "success", text: `「${lesson.name || lesson.id}」已${lesson.shuffle ? "开启" : "关闭"}随机出题` };
    this.markDirty();
    this.renderToast();
  }

  addLesson(sectionId = this.selectedSectionId) {
    const section = this.draft?.sections?.[sectionId];
    if (!section) return;
    section.lessons ??= [];
    section.lessons.push(createLesson(sectionId, section.lessons.length));
    renumberQuestions(this.draft.sections);
    // 新建后直接进课程设置，顺手把名字改掉
    this.select(sectionId, section.lessons.length - 1, { mode: "lesson" });
    this.markDirty();
  }

  removeLesson(sectionId = this.selectedSectionId, lessonIndex = this.selectedLessonIndex) {
    const section = this.draft?.sections?.[sectionId];
    const lesson = section?.lessons?.[lessonIndex];
    if (!lesson) return;
    const count = (lesson.questions ?? []).length;
    const message = count
      ? `删除课程「${lesson.name || lesson.id}」？其中 ${count} 道题会一并删除。`
      : `删除空课程「${lesson.name || lesson.id}」？`;
    if (!confirm(message)) return;
    section.lessons.splice(lessonIndex, 1);
    renumberQuestions(this.draft.sections);
    this.select(sectionId, Math.max(0, lessonIndex - 1), { mode: "question", questionIndex: null });
    this.markDirty();
  }

  duplicateLesson(sectionId, lessonIndex) {
    const section = this.draft?.sections?.[sectionId];
    const lesson = section?.lessons?.[lessonIndex];
    if (!lesson) return;
    const copy = cloneData(lesson);
    copy.name = `${lesson.name || lesson.id} 副本`;
    // 插到原课程后面，后面的一起后移；id 交给 renumberQuestions 重排
    section.lessons.splice(lessonIndex + 1, 0, copy);
    renumberQuestions(this.draft.sections);
    this.select(sectionId, lessonIndex + 1, { mode: "lesson" });
    this.markDirty();
  }

  addSection() {
    if (!this.draft) return;
    const count = Object.keys(this.draft.sections ?? {}).length;
    const added = createSection(count);
    this.draft.sections[`s${count + 1}`] = added;
    // createSection 里已经把课程 id 拼成了 s{n}l1，这里统一重排一遍更稳妥
    this.draft.sections = normalizeSections(this.draft.sections);
    this.selectedSectionId = `s${count + 1}`;
    this.selectedLessonIndex = 0;
    this.selectedQuestionIndex = null;
    // 新阶段的课程是空的，先去阶段设置改名字
    this.detailMode = "section";
    this.markDirty();
  }

  removeSection(sectionId) {
    if (!this.draft?.sections?.[sectionId]) return;
    const ids = Object.keys(this.draft.sections);
    if (ids.length <= 1) {
      this.toast = { tone: "error", text: "至少要保留一个阶段。" };
      this.renderToast();
      this.paint();
      return;
    }
    const section = this.draft.sections[sectionId];
    const questionCount = (section.lessons ?? []).reduce(
      (sum, lesson) => sum + (lesson.questions?.length ?? 0), 0
    );
    const lessonCount = (section.lessons ?? []).length;
    const message = questionCount
      ? `删除阶段「${section.name || sectionId}」？其中的 ${lessonCount} 门课程、${questionCount} 道题会一并删除。`
      : `删除阶段「${section.name || sectionId}」？`;
    if (!confirm(message)) return;

    // 删的是当前阶段就挪到第一个；删的是别的阶段就尽量留在原阶段上
    const wasSelected = sectionId === this.selectedSectionId;
    delete this.draft.sections[sectionId];
    // 阶段键 s1/s2/... 本身带序号，删中间那个必须把后面的前移，
    // 否则前端按 s1..s4 取目录时会撞上空洞。
    this.draft.sections = normalizeSections(this.draft.sections);
    const remaining = Object.keys(this.draft.sections);
    const keep = wasSelected ? remaining[0] : (this.selectedSectionId in this.draft.sections
      ? this.selectedSectionId : remaining[0]);
    this.selectedSectionId = keep;
    this.selectedLessonIndex = 0;
    const firstLesson = this.draft.sections[keep]?.lessons?.[0];
    this.selectedQuestionIndex = firstLesson?.questions?.length ? 0 : null;
    this.detailMode = "question";
    this.markDirty();
  }

  addQuestion(sectionId, lessonIndex) {
    const lesson = Number.isInteger(lessonIndex)
      ? this.draft?.sections?.[sectionId]?.lessons?.[lessonIndex]
      : this.currentLesson();
    if (!lesson) return;
    // 右键别的课程时，把选中一并挪过去，否则新题会加进「看着是 A 实际是 B」的课程
    if (Number.isInteger(lessonIndex)) this.select(sectionId, lessonIndex, { mode: "question" });
    lesson.questions ??= [];
    const question = createQuestion("option", this.draft.poem);
    lesson.questions.push(question);
    renumberQuestions(this.draft.sections);
    this.selectedQuestionIndex = lesson.questions.length - 1;
    this.markDirty();
  }

  duplicateQuestion() {
    const lesson = this.currentLesson();
    const question = this.currentQuestion();
    if (!lesson || !question) return;
    const copy = cloneData(question);
    lesson.questions.splice(this.selectedQuestionIndex + 1, 0, copy);
    renumberQuestions(this.draft.sections);
    this.selectedQuestionIndex += 1;
    this.markDirty();
  }

  addListItem(listName) {
    const question = this.currentQuestion();
    if (!question) return;
    if (listName === "options") {
      question.otherInfo.options ??= [];
      question.otherInfo.options.push("");
    } else if (listName === "lines") {
      question.otherInfo.lines ??= [];
      question.otherInfo.lines.push("");
      // 新句子需要对应一个覆盖坐标，否则校验会报数量不一致
      question.covered ??= [];
      const options = coordinateOptions(this.draft.poem);
      const used = new Set(question.covered.map(([c, l]) => `${c},${l}`));
      const free = options.find(option => !used.has(option.value));
      question.covered.push(free ? parseCoordinate(free.value) : null);
      question.covered = question.covered.filter(Boolean);
    } else if (listName === "highlighted" || listName === "covered") {
      question[listName] ??= [];
      const parsed = parseCoordinate(coordinateOptions(this.draft.poem)[0]?.value ?? "1,1");
      question[listName].push(parsed ?? [1, 1]);
    }
    this.markDirty();
  }

  removeCoordinate(listName, index) {
    const question = this.currentQuestion();
    if (!question || !Array.isArray(question[listName])) return;
    question[listName].splice(index, 1);
    // 排序题删句子时同步删坐标，保持一一对应
    if (listName === "covered" && question.type === "order" &&
        question.otherInfo.lines?.length > index) {
      question.otherInfo.lines.splice(index, 1);
    }
    this.markDirty();
  }

  removeOption(index) {
    const question = this.currentQuestion();
    const options = question?.otherInfo?.options;
    if (!Array.isArray(options) || options.length <= 2) return;
    options.splice(index, 1);
    this.markDirty();
  }

  /** 把第 index 个选项上移或下移一位。direction < 0 上移，> 0 下移 */
  moveOption(index, direction = -1) {
    const question = this.currentQuestion();
    const options = question?.otherInfo?.options;
    if (!Array.isArray(options)) return;
    const target = index + (direction < 0 ? -1 : 1);
    if (target < 0 || target >= options.length) return;
    [options[index], options[target]] = [options[target], options[index]];
    this.markDirty();
  }

  removeOrderLine(index) {
    const question = this.currentQuestion();
    const lines = question?.otherInfo?.lines;
    if (!Array.isArray(lines) || lines.length <= 2) return;
    lines.splice(index, 1);
    question.covered.splice(index, 1);
    this.markDirty();
  }

  moveOrderLine(index) {
    const question = this.currentQuestion();
    const lines = question?.otherInfo?.lines;
    if (!Array.isArray(lines) || index <= 0) return;
    [lines[index - 1], lines[index]] = [lines[index], lines[index - 1]];
    [question.covered[index - 1], question.covered[index]] =
      [question.covered[index], question.covered[index - 1]];
    this.markDirty();
  }

  /* ---------------------------------------------------------------- */
  /* 离开                                                              */
  /* ---------------------------------------------------------------- */

  exit() {
    if (this.draft?.dirty && !confirm("还有未提交的修改，确定返回？")) return;
    this.destroy();
    this.onExit?.();
  }
}
