/**
 * 账号系统界面层：账号引导弹层 + 常驻账号入口。
 * 只往 body 挂自己的节点，不修改任何原有视图 DOM。
 */

import {
  getSession,
  needsGate,
  register,
  login,
  switchToAccount,
  switchToGuest,
  getProgressSummary
} from "./AccountStore.js";

const GATE_ID = "account-gate";
const CHIP_ID = "account-chip";
const MENU_ID = "account-menu";

export function startAccountUI() {
  const ui = new AccountUI();
  ui.mount();
  return ui;
}

class AccountUI {
  constructor() {
    this.session = getSession();
    this.gate = null;
    this.gateClosable = false;
    this.mode = "login";
    this.menu = null;
    this.chip = null;
  }

  mount() {
    this.mountChip();
    if (needsGate()) this.openGate(false);
  }

  /* ---------------------------------------------------------------- */
  /* 常驻账号入口                                                      */
  /* ---------------------------------------------------------------- */

  mountChip() {
    const chip = document.createElement("button");
    chip.id = CHIP_ID;
    chip.type = "button";
    chip.className = "account-chip";
    chip.addEventListener("click", event => {
      event.stopPropagation();
      this.toggleMenu();
    });
    document.addEventListener("click", () => this.closeMenu());
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") this.closeMenu();
    });
    document.body.appendChild(chip);
    this.chip = chip;
    this.updateChip();
  }

  updateChip() {
    const isUser = this.session?.type === "user";
    const label = isUser ? (this.session.displayName || this.session.username) : "游客";
    this.chip.textContent = [...String(label)][0]?.toUpperCase() || "游";
    this.chip.title = isUser ? `${label} · 点击管理账号` : "游客模式 · 点击登录或注册";
    this.chip.setAttribute("aria-label", this.chip.title);
    this.chip.classList.toggle("is-guest", !isUser);
  }

  toggleMenu() {
    if (this.menu) {
      this.closeMenu();
      return;
    }

    const isUser = this.session?.type === "user";
    const menu = document.createElement("div");
    menu.id = MENU_ID;
    menu.className = "account-menu";

    const head = document.createElement("div");
    head.className = "account-menu-head";
    const name = document.createElement("strong");
    name.textContent = isUser ? (this.session.displayName || this.session.username) : "游客模式";
    const sub = document.createElement("span");
    sub.textContent = isUser
      ? `已登录 · @${this.session.username}`
      : "学习进度仅保存在本机浏览器";
    head.append(name, sub);
    menu.append(head);

    const progress = getProgressSummary();
    const progressBox = document.createElement("div");
    progressBox.className = "account-menu-progress";
    const progressText = document.createElement("span");
    progressText.textContent = progress.completedPoems > 0
      ? `已完成 ${progress.completedPoems} 首 · 进度自动保存中`
      : "进度自动保存中 · 开始学习后显示完成情况";
    progressBox.append(progressText);
    menu.append(progressBox);

    const actions = document.createElement("div");
    actions.className = "account-menu-actions";
    actions.append(
      this.makeMenuButton(isUser ? "切换账号" : "登录 / 注册", isUser ? "plain" : "primary",
        () => this.openGate(true))
    );
    if (isUser) {
      actions.append(this.makeMenuButton("游客模式", "plain", () => this.goGuest()));
    }
    menu.append(actions);

    document.body.appendChild(menu);
    this.menu = menu;
  }

  makeMenuButton(label, variant, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `account-menu-button${variant === "primary" ? " is-primary" : ""}`;
    button.textContent = label;
    button.addEventListener("click", event => {
      event.stopPropagation();
      this.closeMenu();
      onClick();
    });
    return button;
  }

  closeMenu() {
    this.menu?.remove();
    this.menu = null;
  }

  /* ---------------------------------------------------------------- */
  /* 账号引导弹层                                                      */
  /* ---------------------------------------------------------------- */

  openGate(closable = false) {
    if (document.getElementById(GATE_ID)) return;
    this.closeMenu();
    this.gateClosable = closable;
    document.body.style.overflow = "hidden";

    const gate = document.createElement("div");
    gate.id = GATE_ID;
    gate.className = "account-gate";
    gate.setAttribute("role", "dialog");
    gate.setAttribute("aria-modal", "true");
    gate.setAttribute("aria-labelledby", "account-gate-title");
    gate.innerHTML = `
      <div class="account-gate-card">
        ${closable ? `<button class="account-gate-close" type="button" aria-label="关闭">×</button>` : ""}
        <p class="account-gate-brand">龟虽寿 · 古诗背诵练习</p>
        <h1 class="account-gate-title" id="account-gate-title">选择你的学习方式</h1>
        <p class="account-gate-subtitle">登录以保存专属学习进度，或以游客身份直接开始。</p>
        <div class="account-tabs" role="tablist" aria-label="登录或注册">
          <button class="account-tab is-active" type="button" role="tab" aria-selected="true"
            data-mode="login">登录</button>
          <button class="account-tab" type="button" role="tab" aria-selected="false"
            data-mode="register">注册</button>
        </div>
        <form class="account-form" novalidate>
          <label class="account-field">
            <span>用户名</span>
            <input class="account-username" type="text" autocomplete="username"
              maxlength="24" placeholder="2–24 个字符" required>
          </label>
          <label class="account-field account-display-field" hidden>
            <span>昵称（可选）</span>
            <input class="account-display" type="text" maxlength="24" placeholder="不填就用用户名">
          </label>
          <label class="account-field">
            <span>密码</span>
            <input class="account-password" type="password" autocomplete="current-password"
              placeholder="至少 6 位" required>
          </label>
          <p class="account-error" role="alert" hidden></p>
          <button class="account-submit" type="submit">登录</button>
        </form>
        <div class="account-gate-divider"><span>或者</span></div>
        <button class="account-guest-button" type="button">以游客模式继续 →</button>
        <p class="account-gate-note">账号与进度仅保存在当前浏览器，不会上传到服务器。</p>
      </div>
    `;

    document.body.appendChild(gate);
    this.gate = gate;
    this.mode = "login";
    this.bindGate(gate);
    gate.querySelector(".account-username").focus();
  }

  bindGate(gate) {
    const tabs = [...gate.querySelectorAll(".account-tab")];
    const form = gate.querySelector(".account-form");
    const username = gate.querySelector(".account-username");
    const displayField = gate.querySelector(".account-display-field");
    const password = gate.querySelector(".account-password");
    const error = gate.querySelector(".account-error");
    const submit = gate.querySelector(".account-submit");

    const showError = message => {
      error.textContent = message;
      error.hidden = false;
    };
    const clearError = () => {
      error.textContent = "";
      error.hidden = true;
    };

    tabs.forEach(tab => tab.addEventListener("click", () => {
      this.mode = tab.dataset.mode;
      tabs.forEach(item => {
        const active = item === tab;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-selected", String(active));
      });
      const isRegister = this.mode === "register";
      displayField.hidden = !isRegister;
      submit.textContent = isRegister ? "注册并登录" : "登录";
      password.autocomplete = isRegister ? "new-password" : "current-password";
      clearError();
      username.focus();
    }));

    form.addEventListener("submit", async event => {
      event.preventDefault();
      clearError();
      submit.disabled = true;
      submit.textContent = "请稍候…";
      try {
        const account = this.mode === "register"
          ? await register({
              username: username.value,
              password: password.value,
              displayName: gate.querySelector(".account-display").value
            })
          : await login({ username: username.value, password: password.value });
        switchToAccount(account);
        this.applyReload();
      } catch (caught) {
        showError(caught?.message || "操作失败，请重试。");
        submit.disabled = false;
        submit.textContent = this.mode === "register" ? "注册并登录" : "登录";
      }
    });

    gate.querySelector(".account-guest-button").addEventListener("click", () => {
      if (this.gateClosable) {
        this.closeGate();
        return;
      }
      switchToGuest();
      this.applyReload();
    });

    gate.querySelector(".account-gate-close")?.addEventListener("click", () => this.closeGate());
    gate.addEventListener("click", event => {
      if (event.target === gate && this.gateClosable) this.closeGate();
    });
  }

  closeGate() {
    this.gate?.remove();
    this.gate = null;
    this.gateClosable = false;
    document.body.style.overflow = "";
  }

  applyReload() {
    this.closeGate();
    this.closeMenu();
    window.location.reload();
  }

  goGuest() {
    switchToGuest();
    this.applyReload();
  }
}
