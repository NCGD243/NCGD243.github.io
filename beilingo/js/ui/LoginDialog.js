import {
  REPO,
  GitHubError,
  loadSession,
  saveSession,
  clearSession,
  saveRepoConfig,
  clearRepoConfig,
  resetRepoConfig,
  verifyToken,
  checkRepoAccess
} from "../editor/github.js";

/**
 * 登录弹窗：粘贴 GitHub Personal Access Token，校验通过后记住它，
 * 下次打开自动登录，直到 Token 过期或被撤销（401 时自动清除）。
 *
 * 布局约束：整体是一个 flex 列，内容区可滚动、底部按钮条不滚动，
 * 因此在 320px 宽、系统字体放大或横屏矮窗口下都不会重叠。
 */
export class LoginDialog {
  constructor({ onSuccess, onCancel, reason = "", showRepoSettings = false } = {}) {
    this.onSuccess = onSuccess;
    this.onCancel = onCancel;
    this.reason = reason;
    // 登录失败（多半是路径不对）时直接把仓库设置展开，省得用户找不到
    this.showRepoSettings = showRepoSettings;
    this.previousFocus = document.activeElement;
    this.busy = false;
  }

  repoPreview() {
    // 只看输入框现在的值，不要回退到 REPO —— 用户清空目录框想表示「仓库根目录」，
    // 一回退就会显示成自动推断的值，两者对不上。
    const pick = (input, fallback) => (input ? input.value.trim() : fallback);
    const dir = pick(this.repoDirInput, REPO.repoDir).replace(/^\/+|\/+$/g, "");
    const owner = pick(this.ownerInput, REPO.owner);
    const repo = pick(this.repoInput, REPO.repo);
    const branch = pick(this.branchInput, REPO.branch) || REPO.branch;
    return `${owner}/${repo}@${branch} → ${[dir, "js/data"].filter(Boolean).join("/")}`;
  }

  /** 把当前输入框的值同步到预览文字；提交前也会调一次，保证存的和看到的一致 */
  syncRepoPreview() {
    if (this.repoPreviewEl) this.repoPreviewEl.textContent = this.repoPreview();
  }

  render() {
    this.host = document.createElement("div");
    this.host.className = "dialog-backdrop editor-login-backdrop";
    this.host.innerHTML = `
      <div class="editor-dialog editor-login" role="dialog" aria-modal="true"
        aria-labelledby="editor-login-title" aria-describedby="editor-login-desc">
        <div class="editor-dialog-body">
          <p class="eyebrow">题库编辑</p>
          <h2 id="editor-login-title">用 GitHub Token 登录</h2>
          <p id="editor-login-desc" class="editor-dialog-desc">
            编辑内容会直接提交到
            <b>${escapeHtml(REPO.owner)}/${escapeHtml(REPO.repo)}</b>
            的 <code>${escapeHtml(REPO.branch)}</code> 分支。
            Token 只保存在本机浏览器里，不会上传到任何服务器。
          </p>
          ${this.reason ? `<p class="editor-dialog-reason" role="alert">${escapeHtml(this.reason)}</p>` : ""}

          <label class="editor-field">
            <span class="editor-field-label">Personal Access Token</span>
            <input class="editor-input" type="password" name="token"
              autocomplete="off" spellcheck="false" placeholder="ghp_… 或 github_pat_…" />
          </label>
          <label class="editor-checkbox">
            <input type="checkbox" name="remember" checked />
            <span>记住登录状态（Token 过期前自动登录）</span>
          </label>
          <p class="editor-dialog-status" role="status" aria-live="polite"></p>

          <details class="editor-help editor-repo-settings" ${this.showRepoSettings ? "open" : ""}>
            <summary>仓库设置（本地打开或路径不对时修改）</summary>
            <p class="editor-field-hint">
              当前会读取 <code>${escapeHtml(REPO.dataPath)}</code>。
              本仓库是「一个仓库放多个子站」，题库在子站目录下，所以路径带 <code>beilingo/</code> 前缀。
            </p>
            <div class="editor-repo-grid">
              <label class="editor-field">
                <span class="editor-field-label">Owner</span>
                <input class="editor-input" type="text" name="owner"
                  value="${escapeHtml(REPO.owner)}" spellcheck="false" />
              </label>
              <label class="editor-field">
                <span class="editor-field-label">Repo</span>
                <input class="editor-input" type="text" name="repo"
                  value="${escapeHtml(REPO.repo)}" spellcheck="false" />
              </label>
              <label class="editor-field">
                <span class="editor-field-label">分支</span>
                <input class="editor-input" type="text" name="branch"
                  value="${escapeHtml(REPO.branch)}" spellcheck="false" />
              </label>
              <label class="editor-field">
                <span class="editor-field-label">站点所在目录</span>
                <input class="editor-input" type="text" name="repoDir"
                  value="${escapeHtml(REPO.repoDir)}" spellcheck="false"
                  placeholder="留空表示在仓库根目录" />
              </label>
            </div>
            <p class="editor-field-hint">
              将读取：<code class="editor-repo-preview">${escapeHtml(this.repoPreview())}</code>
            </p>
            <button class="link-button editor-repo-reset" type="button" hidden>
              恢复自动推断
            </button>
          </details>

          <details class="editor-help">
            <summary>怎么创建 Token？</summary>
            <ol>
              <li>打开 <a href="https://github.com/settings/tokens" target="_blank" rel="noopener">
                GitHub → Settings → Developer settings → Tokens</a>；</li>
              <li>Fine-grained token 选择本仓库，权限勾 <b>Contents: Read and write</b>；</li>
              <li>Classic token 勾 <b>repo</b> 即可；</li>
              <li>复制生成的 Token 粘贴到上面。</li>
            </ol>
          </details>
        </div>
        <div class="editor-dialog-footer">
          <button class="secondary-button editor-dialog-cancel" type="button">取消</button>
          <button class="primary-button editor-dialog-submit" type="button">登录</button>
        </div>
      </div>
    `;
    document.body.append(this.host);
    document.body.classList.add("has-editor-dialog");

    this.input = this.host.querySelector("input[name=token]");
    this.remember = this.host.querySelector("input[name=remember]");
    this.status = this.host.querySelector(".editor-dialog-status");
    this.submitButton = this.host.querySelector(".editor-dialog-submit");
    this.cancelButton = this.host.querySelector(".editor-dialog-cancel");

    // 仓库设置（可折叠）：本地打开时 owner/repo/子站目录猜不准，允许手改
    this.ownerInput = this.host.querySelector("input[name=owner]");
    this.repoInput = this.host.querySelector("input[name=repo]");
    this.branchInput = this.host.querySelector("input[name=branch]");
    this.repoDirInput = this.host.querySelector("input[name=repoDir]");
    this.repoPreviewEl = this.host.querySelector(".editor-repo-preview");
    this.repoGrid = this.host.querySelector(".editor-repo-grid");

    // 用事件委托绑在容器上：比逐个 input 绑更稳（input 若被替换也不会漏掉），
    // 同时监听 input 与 change —— 中文输入法、粘贴、自动填充走的不是同一个事件。
    const syncPreview = () => this.syncRepoPreview();
    this.repoGrid?.addEventListener("input", syncPreview);
    this.repoGrid?.addEventListener("change", syncPreview);
    // 展开设置面板时也刷新一次（用户可能是先展开再改）
    this.host.querySelector(".editor-repo-settings")
      ?.addEventListener("toggle", syncPreview);
    syncPreview();

    // 路径推断错了时给一个一键回到自动推断的出口
    this.repoResetButton = this.host.querySelector(".editor-repo-reset");
    this.repoResetButton?.addEventListener("click", () => {
      resetRepoConfig();
      this.ownerInput.value = REPO.owner;
      this.repoInput.value = REPO.repo;
      this.branchInput.value = REPO.branch;
      this.repoDirInput.value = REPO.repoDir;
      this.repoResetButton.hidden = true;
      this.syncRepoPreview();
      this.setStatus("已恢复自动推断，请点「登录」重试。");
    });

    const saved = loadSession();
    if (saved?.token) {
      this.input.value = saved.token;
      this.remember.checked = true;
    }

    this.host.querySelector("form")?.addEventListener("submit", event => event.preventDefault());
    this.input.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.submit();
      }
    });
    this.remember.addEventListener("change", () => {
      // 取消勾选时立刻丢掉已保存的 Token，避免「以为没记住其实记住了」
      if (!this.remember.checked) clearSession();
    });
    this.submitButton.addEventListener("click", () => this.submit());
    this.cancelButton.addEventListener("click", () => this.close());
    this.host.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.close();
      }
      if (event.key === "Tab") this.trapFocus(event);
    });
    // 点遮罩空白处关闭（点弹窗内部不关闭）
    this.host.addEventListener("mousedown", event => {
      if (event.target === this.host) this.close();
    });

    this.input.focus();
    this.input.select?.();
    return this;
  }

  trapFocus(event) {
    const focusable = [...this.host.querySelectorAll(
      "button:not(:disabled), input:not(:disabled), summary, a[href], details"
    )].filter(element => element.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  setStatus(message, tone = "") {
    this.status.textContent = message;
    this.status.className = `editor-dialog-status${tone ? ` is-${tone}` : ""}`;
  }

  setBusy(busy, label = "校验中…") {
    this.busy = busy;
    this.submitButton.disabled = busy;
    this.cancelButton.disabled = busy;
    this.input.readOnly = busy;
    this.submitButton.textContent = busy ? label : "登录";
  }

  async submit() {
    if (this.busy) return;
    const token = this.input.value.trim();
    if (!token) {
      this.setStatus("请先粘贴 Token。", "error");
      this.input.focus();
      return;
    }
    this.setBusy(true);
    this.setStatus("正在校验 Token…");

    try {
      // 先把仓库设置落盘，后面的探测才用的是用户填的路径
      const owner = this.ownerInput.value.trim();
      const repo = this.repoInput.value.trim();
      const branch = this.branchInput.value.trim() || "main";
      const repoDir = this.repoDirInput.value.trim().replace(/^\/+|\/+$/g, "");
      if (owner && repo) saveRepoConfig({ owner, repo, branch, repoDir });
      this.syncRepoPreview();

      const user = await verifyToken(token);
      this.setStatus(`已识别为 @${user.login}，正在检查 ${REPO.owner}/${REPO.repo} 的 ${REPO.dataPath}…`);

      const access = await checkRepoAccess(token);
      if (!access.ok) {
        this.setBusy(false);
        this.setStatus(access.reason, "error");
        // 路径很可能不对，直接把仓库设置展开
        const settings = this.host.querySelector(".editor-repo-settings");
        if (settings && !settings.open) {
          settings.open = true;
          this.repoDirInput.focus();
          this.repoDirInput.select();
        }
        // 推断路径和当前路径不一致时才提示「恢复自动推断」
        if (this.repoResetButton) this.repoResetButton.hidden = !access.canReset;
        return;
      }

      const session = {
        token,
        login: user.login,
        name: user.name,
        avatarUrl: user.avatarUrl,
        scopes: user.scopes,
        savedAt: new Date().toISOString(),
        expiresAt: normalizeExpiration(user.expiration)
      };
      if (this.remember.checked) saveSession(session);
      else clearSession();

      this.setStatus("登录成功，正在载入题库…", "success");
      this.close({ silent: true });
      this.onSuccess?.(session, access.warning ?? "");
    } catch (error) {
      this.setBusy(false);
      if (error instanceof GitHubError && error.code === "unauthorized") {
        this.setStatus(error.message, "error");
      } else {
        this.setStatus(error?.message || "登录失败，请重试。", "error");
      }
    }
  }

  close({ silent = false } = {}) {
    this.host?.remove();
    document.body.classList.remove("has-editor-dialog");
    if (!silent) this.previousFocus?.focus?.();
    if (!silent) this.onCancel?.();
  }
}

/**
 * GitHub 在某些 token 上会给 github-authentication-token-expiration，
 * 也可能给 "no expiration"。统一转成 ISO 时间或 null。
 */
function normalizeExpiration(value) {
  if (!value) return null;
  if (/no expiration/i.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}
