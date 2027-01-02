/**
 * beilingo 背邻国 · 全站统一状态栏 / 账号入口 / 个人资料 / 排行榜 / 账号名册界面
 *
 * 根首页、beilingo、CharPin、textbookreader 调用同一份 mountAccountUI({ active })。
 * 保留 beilingo 原有的 #status-bar / #account-chip / .status-xp 等类名与 ID，
 * 使旧样式与移动端入口（点击 #account-chip）继续有效。
 */

import {
  appUrl,
  getSession, register, login, switchToAccount, switchToGuest,
  getXP, getLevel, getProfile, updateProfile, getLeaderboard, getAccountDirectory, getAccountByCode,
  importLocalAccounts, getImportEnabled,
  isAdmin, adminListAccounts, adminUpdateAccount, adminDeleteAccount, adminResetPassword,
  onDataChange, startProgressSync
} from "./core.js";

const BAR_ID = "status-bar";
const CHIP_ID = "account-chip";
const MENU_ID = "account-menu";
const OVERLAY_ID = "nc-overlay";

const NAV = [
  { key: "home", label: "首页", href: appUrl("") },
  { key: "beilingo", label: "古诗背诵", href: appUrl("beilingo/") },
  { key: "charpin", label: "部件拼字", href: appUrl("beilingo/CharPin/") },
  { key: "textbookreader", label: "课文听写", href: appUrl("textbookreader/") },
];

const AVATAR_PRESETS = ["龟", "诗", "书", "墨", "学", "文", "雅", "勤", "思", "安", "乐", "成"];

/** 系统商店分类目录：当前只上架占位卡片，皮肤/装饰后续版本开放兑换。 */
const SHOP_CATALOG = {
  theme: {
    label: "主题皮肤",
    mark: "肤",
    hint: "整站配色与纸面质感，后续版本可整套切换。",
    note: "主题皮肤上架后会同时覆盖首页、古诗背诵与课文听写三个页面。",
    items: [
      { name: "宣纸米白", desc: "默认配色 · 温暖纸感", mark: "宣", tone: "tone-paper" },
      { name: "墨夜", desc: "深色护眼 · 夜间学习", mark: "夜", tone: "tone-night" },
      { name: "青瓷", desc: "青绿釉色 · 清雅耐看", mark: "瓷", tone: "tone-celadon" },
      { name: "朱砂", desc: "印泥朱红 · 热烈醒目", mark: "砂", tone: "tone-cinnabar" }
    ]
  },
  avatar: {
    label: "头像装饰",
    mark: "饰",
    hint: "给头像加边框与纹样，不影响原有头像字。",
    note: "头像装饰上架后可单独佩戴，并与其他装饰叠加显示。",
    items: [
      { name: "金边", desc: "细金描边 · 低调", mark: "金", tone: "tone-gold" },
      { name: "墨竹", desc: "竹叶纹样 · 清雅", mark: "竹", tone: "tone-bamboo" },
      { name: "云纹", desc: "流云绕边 · 灵动", mark: "云", tone: "tone-cloud" }
    ]
  },
  title: {
    label: "称号",
    mark: "号",
    hint: "显示在昵称旁的身份标签。",
    note: "称号上架后可在个人资料里选择佩戴，排行榜与名册会同步显示。",
    items: [
      { name: "初学乍练", desc: "刚起步 · 新同学", mark: "初", tone: "tone-paper" },
      { name: "勤学不辍", desc: "坚持打卡 · 稳步积累", mark: "勤", tone: "tone-celadon" },
      { name: "腹有诗书", desc: "古诗与听写双修", mark: "诗", tone: "tone-cinnabar" }
    ]
  }
};

function esc(text) {
  return String(text ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
}

function xpLine(xp) {
  const next = xp.nextMin === null
    ? "已达最高等级"
    : `距 Lv.${xp.level + 1} 还差 ${Math.max(0, xp.nextMin - xp.total)} XP`;
  return { next, pct: Math.round(xp.progress * 100) };
}

export function showXPPop(amount) {
  if (!amount) return;
  const pop = document.createElement("div");
  pop.className = "nc-xp-pop";
  pop.textContent = `+${amount} XP`;
  document.body.appendChild(pop);
  setTimeout(() => pop.remove(), 1900);
}

export function showNotice(text) {
  if (!text) return;
  const pop = document.createElement("div");
  pop.className = "nc-xp-pop nc-notice";
  pop.textContent = text;
  document.body.appendChild(pop);
  setTimeout(() => pop.remove(), 3200);
}

class UnifiedUI {
  constructor(active) {
    this.active = active || "";
    this.bar = null;
    this.menu = null;
    this.signature = "";
    this.timer = null;
    this.overlay = null;
    this.overlayMode = null;
    this.overlayClosable = true;
    this.overlayOnClose = null;
  }

  mount() {
    if (document.getElementById(BAR_ID)) return this;
    const bar = document.createElement("header");
    bar.id = BAR_ID;
    bar.className = "status-bar nc-status-bar";
    bar.setAttribute("role", "banner");
    bar.innerHTML = `
      <div class="status-bar-inner nc-status-inner">
        <a class="nc-brand" href="${esc(appUrl(""))}">
          <span class="status-brand-seal nc-brand-seal" aria-hidden="true">背</span>
          <span class="status-brand-text nc-brand-text"><strong>beilingo</strong><span>背邻国</span></span>
        </a>
        <nav class="nc-nav" aria-label="主导航">
          ${NAV.map(item => `<a data-nav="${item.key}" href="${esc(item.href)}"
            class="${this.active === item.key ? "is-active" : ""}"
            ${this.active === item.key ? 'aria-current="page"' : ""}>${item.label}</a>`).join("")}
          <button type="button" data-nav="leaderboard">排行榜</button>
          <button type="button" data-nav="shop">商店</button>
          <button type="button" data-nav="admin" class="nc-admin-nav" hidden>管理后台</button>
        </nav>
        <div class="status-metrics nc-metrics">
          <button type="button" class="status-xp nc-xp-chip" id="ncXpChip"
            title="查看个人资料与等级进度">
            <span class="status-xp-level"></span>
            <span class="status-xp-numbers"><strong class="status-xp-total"></strong> XP</span>
            <span class="status-xp-bar" aria-hidden="true"><span class="status-xp-fill"></span></span>
            <span class="status-xp-next"></span>
          </button>
          <div class="status-account-slot">
            <button id="${CHIP_ID}" class="account-chip nc-account-chip" type="button">
              <span class="account-chip-avatar" aria-hidden="true">游</span>
              <span class="account-chip-name">游客</span>
              <span class="account-chip-admin" hidden>管理员</span>
              <span class="account-chip-caret" aria-hidden="true">▾</span>
            </button>
          </div>
        </div>
      </div>
    `;
    document.body.classList.add("has-status-bar");
    document.body.prepend(bar);
    this.bar = bar;

    bar.querySelector(`#${CHIP_ID}`).addEventListener("click", event => {
      event.stopPropagation();
      this.toggleMenu();
    });
    bar.querySelector("#ncXpChip").addEventListener("click", event => {
      event.stopPropagation();
      this.closeMenu();
      this.openProfile();
    });
    bar.querySelector('[data-nav="leaderboard"]').addEventListener("click", event => {
      event.stopPropagation();
      this.closeMenu();
      this.openLeaderboard();
    });
    bar.querySelector('[data-nav="shop"]').addEventListener("click", event => {
      event.stopPropagation();
      this.closeMenu();
      this.openShop();
    });
    bar.querySelector('[data-nav="admin"]').addEventListener("click", event => {
      event.stopPropagation();
      this.closeMenu();
      this.openAdmin();
    });

    document.addEventListener("click", () => this.closeMenu());
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        if (this.menu) this.closeMenu();
        else if (this.overlay && this.overlayClosable) this.closeOverlay();
      }
    });
    onDataChange(() => this.refresh());
    this.refresh();
    this.timer = window.setInterval(() => this.refresh(), 500);
    window.addEventListener("focus", () => this.refresh());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.refresh();
    });
    return this;
  }

  refresh() {
    if (!this.bar) return;
    const xp = getXP();
    const profile = getProfile();
    const signature = JSON.stringify([xp, profile.displayName, profile.avatar, profile.bio, profile.isGuest, profile.isAdmin]);
    if (signature === this.signature) return;
    this.signature = signature;

    const { next, pct } = xpLine(xp);
    this.bar.querySelector(".status-xp-level").textContent = `Lv.${xp.level} ${xp.name}`;
    this.bar.querySelector(".status-xp-total").textContent = String(xp.total);
    this.bar.querySelector(".status-xp-fill").style.width = `${pct}%`;
    this.bar.querySelector(".status-xp-next").textContent = next;
    this.bar.querySelector(".status-xp").setAttribute(
      "aria-label", `Lv.${xp.level} ${xp.name}，累计 ${xp.total} XP，${next}`
    );

    const chip = this.bar.querySelector(`#${CHIP_ID}`);
    chip.querySelector(".account-chip-avatar").textContent = profile.avatar || "游";
    chip.querySelector(".account-chip-name").textContent = profile.displayName;
    chip.classList.toggle("is-guest", profile.isGuest);
    chip.classList.toggle("is-admin", Boolean(profile.isAdmin));
    chip.querySelector(".account-chip-admin").hidden = !profile.isAdmin;
    const adminNav = this.bar.querySelector('[data-nav="admin"]');
    if (adminNav) adminNav.hidden = !profile.isAdmin;
    chip.title = profile.isGuest
      ? "游客模式 · 点击登录或注册"
      : `${profile.displayName}${profile.isAdmin ? " · 管理员" : ""} · 点击管理账号`;
    chip.setAttribute("aria-label", chip.title);
  }

  /* ---------------- 账号菜单 ---------------- */

  toggleMenu() {
    if (this.menu) this.closeMenu();
    else this.openMenu();
  }

  openMenu() {
    this.closeMenu();
    const profile = getProfile();
    const xp = profile.xp;
    const { next, pct } = xpLine(xp);
    const menu = document.createElement("div");
    menu.id = MENU_ID;
    menu.className = "nc-account-menu";
    menu.innerHTML = `
      <div class="nc-menu-head">
        <div class="nc-menu-avatar">${esc(profile.avatar || "游")}</div>
        <div class="nc-menu-head-text">
          <strong>${esc(profile.displayName)}</strong>
          <span>${profile.isGuest ? "游客模式 · 本机保存" : `编号 ${esc(profile.code)} · @${esc(profile.username)}`}</span>
        </div>
      </div>
      <div class="nc-menu-xp">
        <span>Lv.${xp.level} ${esc(xp.name)} · <b>${xp.total}</b> XP</span>
        <div>${esc(next)}</div>
        <span class="nc-menu-xp-bar"><i style="width:${pct}%"></i></span>
      </div>
      ${profile.isGuest ? '<p class="nc-menu-guest-hint">游客模式无需登录也能查看排行榜与账号名册；注册后获得编号并计入排名，进度保存在服务端。</p>' : ""}
      <div class="nc-menu-actions">
        ${getImportEnabled() ? '<button class="nc-menu-btn" data-act="import" type="button">导入本机旧账号到云端</button>' : ""}
        <button class="nc-menu-btn" data-act="profile" type="button">个人资料与设置</button>
        <button class="nc-menu-btn" data-act="shop" type="button">系统商店</button>
        <button class="nc-menu-btn" data-act="leaderboard" type="button">XP 排行榜</button>
        <button class="nc-menu-btn" data-act="directory" type="button">账号名册 · 浏览旧账号</button>
        ${isAdmin() ? '<button class="nc-menu-btn is-admin-entry" data-act="admin" type="button">管理后台 · 管理并删除账号</button>' : ""}
        <button class="nc-menu-btn" data-act="home" type="button">返回首页</button>
        <div class="nc-menu-divider"></div>
        <button class="nc-menu-btn is-primary" data-act="auth" type="button">
          ${profile.isGuest ? "登录 / 注册" : "切换账号"}
        </button>
        ${profile.isGuest ? "" : '<button class="nc-menu-btn" data-act="guest" type="button">游客模式</button>'}
      </div>
    `;
    menu.addEventListener("click", event => {
      event.stopPropagation();
      const act = event.target.closest("[data-act]")?.dataset.act;
      if (!act) return;
      this.closeMenu();
      if (act === "profile") this.openProfile();
      else if (act === "shop") this.openShop();
      else if (act === "leaderboard") this.openLeaderboard("ranking");
      else if (act === "directory") this.openLeaderboard("directory");
      else if (act === "admin") this.openAdmin();
      else if (act === "home") window.location.href = appUrl("");
      else if (act === "auth") this.openAuth(true);
      else if (act === "guest") { switchToGuest().then(() => this.refresh()); }
      else if (act === "import") this.runImport();
    });
    document.body.appendChild(menu);
    this.menu = menu;
  }

  closeMenu() {
    this.menu?.remove();
    this.menu = null;
  }

  async runImport() {
    try {
      showNotice("正在导入本机旧账号…");
      const res = await importLocalAccounts();
      this.refresh();
      showNotice(`导入完成：新增 ${res.imported} 个、已存在 ${res.skipped} 个`);
      window.dispatchEvent(new CustomEvent("nc-auth-change"));
    } catch (error) {
      showNotice(`导入失败：${error?.message || "请重试"}`);
    }
  }

  /* ---------------- 通用弹层 ---------------- */

  openOverlay(mode, html, { wide = false, closable = true, onClose = null } = {}) {
    this.closeOverlay();
    this.overlayClosable = closable;
    this.overlayOnClose = onClose;
    const overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.className = "nc-overlay";
    overlay.innerHTML = `<div class="nc-card-modal${wide ? " wide" : ""}" role="dialog" aria-modal="true">${html}</div>`;
    if (closable) {
      overlay.querySelector(".nc-modal-close")?.addEventListener("click", () => this.closeOverlay());
      overlay.addEventListener("click", event => {
        if (event.target === overlay) this.closeOverlay();
      });
    }
    document.body.appendChild(overlay);
    this.overlay = overlay;
    this.overlayMode = mode;
    document.body.style.overflow = "hidden";
    return overlay;
  }

  closeOverlay() {
    const onClose = this.overlayOnClose;
    this.overlay?.remove();
    this.overlay = null;
    this.overlayMode = null;
    this.overlayOnClose = null;
    document.body.style.overflow = "";
    if (onClose) onClose();
  }

  /* ---------------- 登录 / 注册 ---------------- */

  openAuth(closable = true, prefillUsername = "") {
    const overlay = this.openOverlay("auth", `
      ${closable ? '<button class="nc-modal-close" type="button" aria-label="关闭">×</button>' : ""}
      <p class="nc-kicker">beilingo 背邻国 · 统一账号</p>
      <h2 class="nc-modal-title">登录或注册</h2>
      <p class="nc-modal-sub">一个账号通用「古诗背诵」与「课文听写」，等级、XP 与个人信息完全同步；注册后按先后顺序分配 9 位编号。</p>
      <div class="nc-tabs" role="tablist">
        <button class="nc-tab is-active" type="button" data-mode="login" role="tab" aria-selected="true">登录</button>
        <button class="nc-tab" type="button" data-mode="register" role="tab" aria-selected="false">注册</button>
      </div>
      <form class="nc-form" novalidate>
        <label class="nc-field"><span>用户名</span>
          <input class="nc-username" type="text" autocomplete="username" maxlength="24" placeholder="2–24 个字符" required>
        </label>
        <label class="nc-field nc-display-field" hidden><span>昵称（可选）</span>
          <input class="nc-display" type="text" maxlength="24" placeholder="不填就用用户名">
        </label>
        <label class="nc-field"><span>密码</span>
          <input class="nc-password" type="password" autocomplete="current-password" placeholder="至少 6 位" required>
        </label>
        <p class="nc-error" role="alert" hidden></p>
        <button class="nc-primary-btn nc-submit" type="submit">登录</button>
      </form>
      <div class="nc-divider"><span>或者</span></div>
      <button class="nc-quiet-btn nc-guest-btn" type="button">以游客模式继续 →</button>
      <button class="nc-quiet-btn nc-auth-lb-btn" type="button">先看看 XP 排行榜（无需登录）→</button>
      <p class="nc-note">账号、等级与学习进度保存在服务端数据库，换设备登录同一账号即可同步；游客也可浏览排行榜与账号名册。</p>
    `, { closable });

    let mode = "login";
    const tabs = [...overlay.querySelectorAll(".nc-tab")];
    const form = overlay.querySelector(".nc-form");
    const username = overlay.querySelector(".nc-username");
    const displayField = overlay.querySelector(".nc-display-field");
    const password = overlay.querySelector(".nc-password");
    const error = overlay.querySelector(".nc-error");
    const submit = overlay.querySelector(".nc-submit");

    const showError = msg => { error.textContent = msg; error.hidden = false; };
    const clearError = () => { error.textContent = ""; error.hidden = true; };

    tabs.forEach(tab => tab.addEventListener("click", () => {
      mode = tab.dataset.mode;
      tabs.forEach(item => {
        const active = item === tab;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-selected", String(active));
      });
      displayField.hidden = mode !== "register";
      submit.textContent = mode === "register" ? "注册并登录" : "登录";
      password.autocomplete = mode === "register" ? "new-password" : "current-password";
      clearError();
      username.focus();
    }));

    form.addEventListener("submit", async event => {
      event.preventDefault();
      clearError();
      submit.disabled = true;
      submit.textContent = "请稍候…";
      try {
        const account = mode === "register"
          ? await register({
              username: username.value,
              password: password.value,
              displayName: overlay.querySelector(".nc-display").value
            })
          : await login({ username: username.value, password: password.value });
        await switchToAccount(account);
        this.closeOverlay();
        this.refresh();
        if (mode === "register") showNotice(`注册成功 · 编号 ${account.code}`);
        window.dispatchEvent(new CustomEvent("nc-auth-change"));
      } catch (caught) {
        showError(caught?.message || "操作失败，请重试。");
        submit.disabled = false;
        submit.textContent = mode === "register" ? "注册并登录" : "登录";
      }
    });

    overlay.querySelector(".nc-guest-btn").addEventListener("click", () => {
      if (closable) { this.closeOverlay(); return; }
      switchToGuest();
      this.closeOverlay();
      this.refresh();
    });
    overlay.querySelector(".nc-auth-lb-btn").addEventListener("click", () => {
      this.openLeaderboard("ranking", { returnAuthClosable: closable });
    });
    if (prefillUsername) username.value = prefillUsername;
    username.focus();
  }

  /* ---------------- 个人资料 ---------------- */

  openProfile() {
    const p = getProfile();
    const xp = p.xp;
    const { next, pct } = xpLine(xp);
    const created = p.createdAt ? new Date(p.createdAt).toLocaleDateString("zh-CN") : "—";
    let avatar = p.avatar || "游";

    const overlay = this.openOverlay("profile", `
      <button class="nc-modal-close" type="button" aria-label="关闭">×</button>
      <p class="nc-kicker">个人资料</p>
      <h2 class="nc-modal-title">我的信息</h2>
      <div class="nc-profile-head">
        <div class="nc-profile-avatar nc-avatar-preview">${esc(avatar)}</div>
        <div class="nc-profile-meta">
          <strong>${esc(p.displayName)}</strong>
          <span>${p.isGuest ? "游客模式 · 本机保存" : `编号 ${esc(p.code)} · @${esc(p.username)} · 注册于 ${created}`}</span>
        </div>
      </div>
      <div class="nc-profile-xp">
        <span>Lv.${xp.level} ${esc(xp.name)} · 累计 <b>${xp.total}</b> XP</span>
        <span>${esc(next)}</span>
        <span class="nc-profile-xp-bar"><i style="width:${pct}%"></i></span>
      </div>
      <form class="nc-form">
        <label class="nc-field"><span>昵称</span>
          <input class="nc-p-name" type="text" maxlength="24" value="${esc(p.displayName)}" placeholder="给自己起个名字">
        </label>
        <div class="nc-field"><span>头像字（1–2 字）</span>
          <input class="nc-p-avatar" type="text" maxlength="2" value="${esc(avatar)}" placeholder="如：龟">
          <div class="nc-avatar-presets">
            ${AVATAR_PRESETS.map(ch => `<button type="button" class="nc-avatar-preset${ch === avatar ? " is-selected" : ""}" data-avatar="${ch}">${ch}</button>`).join("")}
          </div>
        </div>
        <label class="nc-field"><span>个性签名</span>
          <textarea class="nc-p-bio" maxlength="80" placeholder="写一句自己的座右铭">${esc(p.bio)}</textarea>
        </label>
        <p class="nc-error" role="alert" hidden></p>
        <div class="nc-profile-foot">
          <button class="nc-quiet-btn" type="button" data-act="auth">${p.isGuest ? "登录 / 注册" : "切换账号"}</button>
          <button class="nc-primary-btn" type="submit">保存资料</button>
        </div>
      </form>
      <p class="nc-note">资料保存在服务端，两个功能与所有设备共享；登录账号后才会计入 XP 排行榜。</p>
    `);

    const nameInput = overlay.querySelector(".nc-p-name");
    const avatarInput = overlay.querySelector(".nc-p-avatar");
    const bioInput = overlay.querySelector(".nc-p-bio");
    const preview = overlay.querySelector(".nc-avatar-preview");
    const presets = [...overlay.querySelectorAll(".nc-avatar-preset")];
    const error = overlay.querySelector(".nc-error");

    const syncAvatar = value => {
      avatar = value;
      preview.textContent = value || "游";
      avatarInput.value = value;
      presets.forEach(btn => btn.classList.toggle("is-selected", btn.dataset.avatar === value));
    };
    presets.forEach(btn => btn.addEventListener("click", () => syncAvatar(btn.dataset.avatar)));
    avatarInput.addEventListener("input", () => {
      avatar = avatarInput.value.trim().slice(0, 2);
      preview.textContent = avatar || "游";
      presets.forEach(btn => btn.classList.toggle("is-selected", btn.dataset.avatar === avatar));
    });
    overlay.querySelector('[data-act="auth"]').addEventListener("click", () => this.openAuth(true));
    overlay.querySelector(".nc-form").addEventListener("submit", event => {
      event.preventDefault();
      error.hidden = true;
      try {
        updateProfile({
          displayName: nameInput.value,
          avatar: avatarInput.value || avatar,
          bio: bioInput.value
        });
        this.refresh();
        this.closeOverlay();
        window.dispatchEvent(new CustomEvent("nc-profile-change"));
      } catch (caught) {
        error.textContent = caught?.message || "保存失败，请重试。";
        error.hidden = false;
      }
    });
  }

  /* ---------------- 系统商店 ---------------- */

  openShop(tab = "theme") {
    const xp = getXP();
    const profile = getProfile();
    const cats = Object.entries(SHOP_CATALOG);
    const overlay = this.openOverlay("shop", `
      <button class="nc-modal-close" type="button" aria-label="关闭">×</button>
      <p class="nc-kicker">beilingo 背邻国 · 系统商店</p>
      <h2 class="nc-modal-title">系统商店</h2>
      <p class="nc-modal-sub">用学习积累的 XP 兑换皮肤与装饰。当前先开放商店窗口，商品会陆续上架。</p>
      <div class="nc-shop-balance">
        <div><span>当前余额</span><b>${xp.total}</b><small>XP</small></div>
        <div><span>等级</span><b>Lv.${xp.level}</b><small>${esc(xp.name)}</small></div>
        <div><span>状态</span><b>${profile.isGuest ? "游客" : "已登录"}</b><small>${profile.isGuest ? "登录后计入排行" : `编号 ${esc(profile.code)}`}</small></div>
      </div>
      <div class="nc-tabs nc-shop-tabs" role="tablist">
        ${cats.map(([key, cat]) => `<button class="nc-tab" type="button" data-tab="${key}" role="tab">${cat.label}</button>`).join("")}
      </div>
      <div class="nc-shop-body"></div>
      <div class="nc-profile-foot">
        <button class="nc-quiet-btn" type="button" data-act="profile">个人资料</button>
        <button class="nc-primary-btn" type="button" data-act="leaderboard">XP 排行榜</button>
      </div>
      <p class="nc-note">皮肤、头像装饰与称号即将上架；届时可用 XP 兑换，当前余额与排行榜共用同一份累计 XP。</p>
    `, { wide: true });

    const tabs = [...overlay.querySelectorAll(".nc-shop-tabs .nc-tab")];
    const body = overlay.querySelector(".nc-shop-body");
    const setTab = key => {
      const current = SHOP_CATALOG[key] ? key : "theme";
      tabs.forEach(item => {
        const active = item.dataset.tab === current;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-selected", String(active));
      });
      const cat = SHOP_CATALOG[current];
      body.innerHTML = `
        <p class="nc-shop-hint">${esc(cat.hint)}</p>
        <div class="nc-shop-grid">
          ${cat.items.map(item => `
            <div class="nc-shop-item is-soon" aria-disabled="true">
              <span class="nc-shop-mark ${esc(item.tone || "")}">${esc(item.mark || cat.mark)}</span>
              <span class="nc-shop-name">${esc(item.name)}</span>
              <span class="nc-shop-desc">${esc(item.desc)}</span>
              <span class="nc-shop-tag">即将上架</span>
            </div>`).join("")}
        </div>
        <p class="nc-shop-foot-note">${esc(cat.note)}</p>`;
    };
    tabs.forEach(item => item.addEventListener("click", () => setTab(item.dataset.tab)));
    setTab(tab);

    overlay.querySelector('[data-act="profile"]').addEventListener("click", () => {
      this.overlayOnClose = null;
      this.openProfile();
    });
    overlay.querySelector('[data-act="leaderboard"]').addEventListener("click", () => {
      this.overlayOnClose = null;
      this.openLeaderboard("ranking");
    });
  }

  /* ---------------- 排行榜与账号名册 ---------------- */

  renderLeaderboardHTML(mode = "ranking") {
    const { rows, guest } = getLeaderboard();
    const guestLine = guest ? `
      <div class="nc-lb-guest">
        <span>当前游客「${esc(guest.displayName)}」 · Lv.${guest.level} ${esc(guest.levelName)}（不参与排名）</span>
        <b>${guest.xp} XP</b>
      </div>` : "";

    if (mode === "directory") {
      const { rows: ordered } = getAccountDirectory();
      const list = ordered.length
        ? `<div class="nc-lb-list">${ordered.map(row => `
            <div class="nc-lb-row nc-lb-clickable${row.isCurrent ? " is-me" : ""}" data-code="${esc(row.code)}" role="button" tabindex="0" title="点击查看账号资料">
              <div class="nc-lb-code">${esc(row.code)}</div>
              <div class="nc-lb-avatar">${esc(row.avatar)}</div>
              <div class="nc-lb-info">
                <div class="nc-lb-name"><span>${esc(row.displayName)}</span>${row.isAdmin ? '<em class="nc-lb-admin-tag">管理员</em>' : ""}${row.isCurrent ? '<em class="nc-lb-me-tag">我</em>' : ""}</div>
                <div class="nc-lb-sub">@${esc(row.username)} · Lv.${row.level} ${esc(row.levelName)} · XP 第 ${row.rank} 名</div>
              </div>
              <div class="nc-lb-xp"><b>${row.xp}</b><small>XP</small></div>
            </div>`).join("")}</div>`
        : '<div class="nc-lb-empty">还没有注册账号。注册后会按先后顺序分配 9 位编号，并出现在此名册中。</div>';
      return list + guestLine;
    }

    const list = rows.length
      ? `<div class="nc-lb-list">${rows.map(row => `
          <div class="nc-lb-row nc-lb-clickable${row.isCurrent ? " is-me" : ""}" data-code="${esc(row.code)}" role="button" tabindex="0" title="点击查看账号资料">
            <div class="nc-lb-rank">${row.rank}</div>
            <div class="nc-lb-avatar">${esc(row.avatar)}</div>
            <div class="nc-lb-info">
              <div class="nc-lb-name"><span>${esc(row.displayName)}</span>${row.isAdmin ? '<em class="nc-lb-admin-tag">管理员</em>' : ""}${row.isCurrent ? '<em class="nc-lb-me-tag">我</em>' : ""}</div>
              <div class="nc-lb-sub">编号 ${esc(row.code)} · @${esc(row.username)} · Lv.${row.level} ${esc(row.levelName)}</div>
            </div>
            <div class="nc-lb-xp"><b>${row.xp}</b><small>XP</small></div>
          </div>`).join("")}</div>`
      : '<div class="nc-lb-empty">还没有注册账号。登录或注册后即可上榜，和同学比比谁积累的 XP 多。</div>';
    return list + guestLine;
  }

  openLeaderboard(tab = "ranking", { returnAuthClosable = null } = {}) {
    const { totalAccounts } = getLeaderboard();
    const fromAuth = returnAuthClosable !== null;
    const overlay = this.openOverlay("leaderboard", `
      <button class="nc-modal-close" type="button" aria-label="关闭">×</button>
      <p class="nc-kicker">beilingo 背邻国 · 全站记录</p>
      <h2 class="nc-modal-title">XP 排行榜与账号名册</h2>
      <p class="nc-modal-sub nc-lb-subtitle"></p>
      <div class="nc-tabs nc-lb-tabs" role="tablist">
        <button class="nc-tab" type="button" data-tab="ranking" role="tab">XP 排行</button>
        <button class="nc-tab" type="button" data-tab="directory" role="tab">注册名册</button>
      </div>
      <div class="nc-lb-body"></div>
      ${!fromAuth && getImportEnabled() ? '<button class="nc-quiet-btn nc-import-btn" type="button" data-act="import">导入这台设备上的旧账号到云端</button>' : ""}
      <div class="nc-profile-foot">
        <button class="nc-quiet-btn" type="button" data-act="profile">个人资料</button>
        <button class="nc-primary-btn" type="button" data-act="auth">${fromAuth ? "返回登录 / 注册" : "登录 / 切换账号"}</button>
      </div>
      <p class="nc-note">全部已注册账号来自服务端数据库，游客无需登录即可查看；点击任意一行可浏览账号详情，注册后才会计入排名。</p>
    `, { wide: true, onClose: fromAuth ? () => this.openAuth(returnAuthClosable) : null });

    const tabs = [...overlay.querySelectorAll(".nc-tab")];
    const body = overlay.querySelector(".nc-lb-body");
    const subtitle = overlay.querySelector(".nc-lb-subtitle");

    const setTab = next => {
      tabs.forEach(item => {
        const active = item.dataset.tab === next;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-selected", String(active));
      });
      subtitle.textContent = next === "directory"
        ? `共 ${totalAccounts} 个已注册账号 · 按注册顺序编号 ${String(0).padStart(9, "0")} 起，可浏览每个账号的资料与学习概览。`
        : `共 ${totalAccounts} 个账号 · 古诗背诵与课文听写的 XP 合并累计，按总 XP 从高到低排名。`;
      body.innerHTML = this.renderLeaderboardHTML(next);
      body.querySelectorAll("[data-code]").forEach(row => {
        const open = () => this.openAccountDetail(row.dataset.code);
        row.addEventListener("click", open);
        row.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
        });
      });
    };
    tabs.forEach(item => item.addEventListener("click", () => setTab(item.dataset.tab)));
    setTab(tab === "directory" ? "directory" : "ranking");

    overlay.querySelector('[data-act="profile"]').addEventListener("click", () => {
      this.overlayOnClose = null;
      this.openProfile();
    });
    overlay.querySelector('[data-act="auth"]').addEventListener("click", () => {
      this.overlayOnClose = null;
      this.openAuth(fromAuth ? returnAuthClosable : true);
    });
    overlay.querySelector('[data-act="import"]')?.addEventListener("click", () => this.runImport());
  }

  /** 只读浏览任意已注册账号的资料、等级与学习概览。 */
  openAccountDetail(code) {
    const row = getAccountByCode(code);
    if (!row) return;
    this.overlayOnClose = null;
    const created = row.createdAt ? new Date(row.createdAt).toLocaleDateString("zh-CN") : "—";
    const bio = row.bio || "这个账号还没有填写个性签名。";
    const overlay = this.openOverlay("accountDetail", `
      <button class="nc-modal-close" type="button" aria-label="关闭">×</button>
      <p class="nc-kicker">账号名册 · 编号 ${esc(row.code)}</p>
      <h2 class="nc-modal-title">账号资料</h2>
      <div class="nc-profile-head nc-detail-head">
        <div class="nc-profile-avatar nc-detail-avatar">${esc(row.avatar)}</div>
        <div class="nc-profile-meta">
          <strong>${esc(row.displayName)}${row.isAdmin ? '<em class="nc-lb-admin-tag">管理员</em>' : ""}${row.isCurrent ? '<em class="nc-lb-me-tag">我</em>' : ""}</strong>
          <span>@${esc(row.username)} · 注册于 ${created}</span>
        </div>
      </div>
      <div class="nc-detail-code"><span>注册编号</span><b>${esc(row.code)}</b></div>
      <div class="nc-profile-xp">
        <span>Lv.${row.level} ${esc(row.levelName)} · 累计 <b>${row.xp}</b> XP</span>
        <span>XP 排行第 ${row.rank} 名</span>
      </div>
      <p class="nc-detail-bio">${esc(bio)}</p>
      <div class="nc-detail-stats">
        <div><b>${row.completedPoems}</b><span>完成古诗</span></div>
        <div><b>${row.sentenceCount}</b><span>听写句子</span></div>
        <div><b>${row.rank}</b><span>当前排名</span></div>
      </div>
      <div class="nc-profile-foot">
        <button class="nc-quiet-btn" type="button" data-act="back">返回名册</button>
        <button class="nc-primary-btn" type="button" data-act="login">${row.isCurrent ? "编辑我的资料" : "登录此账号"}</button>
      </div>
      <p class="nc-note">账号详情为只读浏览；登录需输入该账号密码。</p>
    `);
    overlay.querySelector('[data-act="back"]').addEventListener("click", () => this.openLeaderboard("directory"));
    overlay.querySelector('[data-act="login"]').addEventListener("click", () => {
      if (row.isCurrent) this.openProfile();
      else this.openAuth(true, row.username);
    });
  }

  /* ---------------- 管理员控制台 ---------------- */

  openAdmin() {
    if (!isAdmin()) {
      showNotice("仅管理员可进入管理后台。");
      return;
    }
    const overlay = this.openOverlay("admin", `
      <button class="nc-modal-close" type="button" aria-label="关闭">×</button>
      <p class="nc-kicker">beilingo 背邻国 · 管理员控制台</p>
      <h2 class="nc-modal-title">账号管理</h2>
      <p class="nc-modal-sub">仅管理员可访问：编辑任意账号的资料、XP 与管理员权限，重置密码，或永久删除账号。</p>
      <div class="nc-admin-body"></div>
      <p class="nc-note">删除会同时清除该账号的会话、XP 明细与学习进度，且不可恢复；系统至少保留一位管理员，不能删除当前登录的自己。</p>
    `, { wide: true });

    const body = overlay.querySelector(".nc-admin-body");
    let accounts = [];
    let keyword = "";

    const setError = (node, msg) => {
      if (!node) return;
      node.textContent = msg || "";
      node.hidden = !msg;
    };

    const backToList = () => renderList();

    const renderList = () => {
      const admins = accounts.filter(a => a.isAdmin).length;
      const totalXP = accounts.reduce((sum, a) => sum + a.xpTotal, 0);
      const filtered = accounts.filter(a => {
        const q = keyword.trim().toLowerCase();
        return !q || [a.username, a.displayName, a.code].some(v => String(v).toLowerCase().includes(q));
      });
      body.innerHTML = `
        <div class="nc-admin-summary">
          <div><span>账号总数</span><b>${accounts.length}</b></div>
          <div><span>管理员</span><b>${admins}</b></div>
          <div><span>全站 XP</span><b>${totalXP}</b></div>
        </div>
        <div class="nc-admin-toolbar">
          <input class="nc-admin-search" type="search" placeholder="搜索用户名 / 昵称 / 编号" value="${esc(keyword)}" aria-label="搜索账号">
          <button class="nc-quiet-btn nc-admin-refresh" type="button">刷新列表</button>
        </div>
        <div class="nc-admin-list">
          ${filtered.length ? filtered.map(a => {
            const level = getLevel(a.xpTotal);
            const me = isAdmin() && getProfile().id === a.id;
            return `
              <div class="nc-admin-row${me ? " is-me" : ""}">
                <div class="nc-admin-avatar">${esc(a.avatar || "学")}</div>
                <div class="nc-admin-info">
                  <div class="nc-admin-name"><strong>${esc(a.displayName)}</strong>${a.isAdmin ? '<em class="nc-lb-admin-tag">管理员</em>' : ""}${me ? '<em class="nc-lb-me-tag">当前登录</em>' : ""}</div>
                  <div class="nc-admin-sub">编号 ${esc(a.code)} · @${esc(a.username)} · Lv.${level.level} ${esc(level.name)} · ${a.xpTotal} XP</div>
                </div>
                <div class="nc-admin-actions">
                  <button class="nc-quiet-btn" type="button" data-act="edit" data-id="${esc(a.id)}">编辑</button>
                  <button class="nc-quiet-btn" type="button" data-act="password" data-id="${esc(a.id)}">重置密码</button>
                  <button class="nc-quiet-btn is-danger" type="button" data-act="delete" data-id="${esc(a.id)}" ${me ? 'disabled title="不能删除当前登录的管理员账号"' : ""}>删除</button>
                </div>
              </div>`;
          }).join("") : '<div class="nc-lb-empty">没有匹配的账号。</div>'}
        </div>
      `;

      const search = body.querySelector(".nc-admin-search");
      search.addEventListener("input", () => {
        keyword = search.value;
        const pos = search.selectionStart;
        renderList();
        const next = body.querySelector(".nc-admin-search");
        if (next) { next.focus(); next.setSelectionRange(pos, pos); }
      });
      body.querySelector(".nc-admin-refresh").addEventListener("click", () => load(true));
      body.querySelectorAll("[data-act]").forEach(btn => btn.addEventListener("click", () => {
        const target = accounts.find(a => a.id === btn.dataset.id);
        if (!target) return;
        if (btn.dataset.act === "edit") renderEdit(target);
        else if (btn.dataset.act === "password") renderPassword(target);
        else if (btn.dataset.act === "delete") renderDelete(target);
      }));
    };

    const renderEdit = account => {
      body.innerHTML = `
        <div class="nc-admin-subhead">
          <button class="nc-quiet-btn" type="button" data-act="back">← 返回账号列表</button>
          <span>编号 ${esc(account.code)} · @${esc(account.username)}</span>
        </div>
        <form class="nc-form nc-admin-form">
          <label class="nc-field"><span>昵称</span>
            <input class="nc-ad-name" type="text" maxlength="24" value="${esc(account.displayName)}" required>
          </label>
          <label class="nc-field"><span>头像字（1–2 字）</span>
            <input class="nc-ad-avatar" type="text" maxlength="2" value="${esc(account.avatar)}" required>
          </label>
          <label class="nc-field"><span>个性签名</span>
            <textarea class="nc-ad-bio" maxlength="80">${esc(account.bio)}</textarea>
          </label>
          <label class="nc-field"><span>累计 XP</span>
            <input class="nc-ad-xp" type="number" min="0" step="1" value="${account.xpTotal}" required>
          </label>
          <label class="nc-admin-switch">
            <input class="nc-ad-admin" type="checkbox" ${account.isAdmin ? "checked" : ""}>
            <span>授予管理员权限（可管理并删除所有账号）</span>
          </label>
          <p class="nc-error" role="alert" hidden></p>
          <div class="nc-profile-foot">
            <button class="nc-quiet-btn" type="button" data-act="back">取消</button>
            <button class="nc-primary-btn" type="submit">保存修改</button>
          </div>
        </form>
      `;
      body.querySelectorAll('[data-act="back"]').forEach(btn => btn.addEventListener("click", backToList));
      body.querySelector(".nc-admin-form").addEventListener("submit", async event => {
        event.preventDefault();
        const error = body.querySelector(".nc-error");
        setError(error, "");
        const submit = body.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
          await adminUpdateAccount(account.id, {
            displayName: body.querySelector(".nc-ad-name").value,
            avatar: body.querySelector(".nc-ad-avatar").value,
            bio: body.querySelector(".nc-ad-bio").value,
            xpTotal: body.querySelector(".nc-ad-xp").value,
            isAdmin: body.querySelector(".nc-ad-admin").checked,
          });
          showNotice(`已更新账号「${account.displayName}」`);
          await load(false);
          window.dispatchEvent(new CustomEvent("nc-auth-change"));
        } catch (caught) {
          setError(error, caught?.message || "保存失败，请重试。");
          submit.disabled = false;
        }
      });
    };

    const renderPassword = account => {
      body.innerHTML = `
        <div class="nc-admin-subhead">
          <button class="nc-quiet-btn" type="button" data-act="back">← 返回账号列表</button>
          <span>编号 ${esc(account.code)} · @${esc(account.username)}</span>
        </div>
        <form class="nc-form nc-admin-form">
          <p class="nc-admin-danger-note">重置后，该账号所有已登录会话立即失效，需要用新密码重新登录。</p>
          <label class="nc-field"><span>新密码（至少 6 位）</span>
            <input class="nc-ad-pass" type="password" minlength="6" autocomplete="new-password" required>
          </label>
          <label class="nc-field"><span>确认新密码</span>
            <input class="nc-ad-pass2" type="password" minlength="6" autocomplete="new-password" required>
          </label>
          <p class="nc-error" role="alert" hidden></p>
          <div class="nc-profile-foot">
            <button class="nc-quiet-btn" type="button" data-act="back">取消</button>
            <button class="nc-primary-btn" type="submit">重置密码</button>
          </div>
        </form>
      `;
      body.querySelectorAll('[data-act="back"]').forEach(btn => btn.addEventListener("click", backToList));
      body.querySelector(".nc-admin-form").addEventListener("submit", async event => {
        event.preventDefault();
        const error = body.querySelector(".nc-error");
        const pass = body.querySelector(".nc-ad-pass").value;
        const pass2 = body.querySelector(".nc-ad-pass2").value;
        if (pass !== pass2) { setError(error, "两次输入的密码不一致。"); return; }
        setError(error, "");
        const submit = body.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
          await adminResetPassword(account.id, pass);
          showNotice(`已重置「${account.username}」的密码`);
          backToList();
        } catch (caught) {
          setError(error, caught?.message || "重置失败，请重试。");
          submit.disabled = false;
        }
      });
    };

    const renderDelete = account => {
      body.innerHTML = `
        <div class="nc-admin-subhead">
          <button class="nc-quiet-btn" type="button" data-act="back">← 返回账号列表</button>
          <span>编号 ${esc(account.code)} · @${esc(account.username)}</span>
        </div>
        <div class="nc-admin-danger-box">
          <strong>⚠️ 此操作非常危险，可能导致不可逆的数据丢失！</strong>
          <p>删除账号「${esc(account.displayName)}」（@${esc(account.username)}，编号 ${esc(account.code)}，${account.xpTotal} XP）将永久清除：</p>
          <ul>
            <li>账号资料、9 位注册编号与管理员权限</li>
            <li>全部学习进度、背诵记录与 XP 明细</li>
            <li>该账号在所有设备上的登录会话</li>
          </ul>
          <p>删除后无法恢复，且该编号不会重新分配给新账号。</p>
        </div>
        <form class="nc-form nc-admin-form">
          <label class="nc-field"><span>请输入用户名「${esc(account.username)}」以确认删除</span>
            <input class="nc-ad-confirm" type="text" autocomplete="off" placeholder="${esc(account.username)}" required>
          </label>
          <p class="nc-error" role="alert" hidden></p>
          <div class="nc-profile-foot">
            <button class="nc-quiet-btn" type="button" data-act="back">取消</button>
            <button class="nc-primary-btn is-danger" type="submit" disabled>永久删除此账号</button>
          </div>
        </form>
      `;
      body.querySelectorAll('[data-act="back"]').forEach(btn => btn.addEventListener("click", backToList));
      const confirmInput = body.querySelector(".nc-ad-confirm");
      const deleteBtn = body.querySelector('button[type="submit"]');
      confirmInput.addEventListener("input", () => {
        deleteBtn.disabled = confirmInput.value !== account.username;
      });
      body.querySelector(".nc-admin-form").addEventListener("submit", async event => {
        event.preventDefault();
        if (confirmInput.value !== account.username) return;
        const error = body.querySelector(".nc-error");
        setError(error, "");
        deleteBtn.disabled = true;
        try {
          await adminDeleteAccount(account.id);
          showNotice(`已删除账号「${account.username}」`);
          await load(false);
          window.dispatchEvent(new CustomEvent("nc-auth-change"));
        } catch (caught) {
          setError(error, caught?.message || "删除失败，请重试。");
          deleteBtn.disabled = false;
        }
      });
    };

    const load = async (showLoading = false) => {
      if (showLoading) body.innerHTML = '<p class="nc-admin-loading">正在读取全站账号…</p>';
      try {
        accounts = await adminListAccounts();
        renderList();
        this.refresh();
      } catch (caught) {
        body.innerHTML = `<p class="nc-error">${esc(caught?.message || "读取账号列表失败。")}</p>`;
      }
    };
    load(true);
  }
}

let instance = null;

export function mountAccountUI({ active = "" } = {}) {
  if (instance) return instance;
  instance = new UnifiedUI(active);
  instance.mount();
  startProgressSync();
  window.NCGD = window.NCGD || {};
  window.NCGD.ui = {
    showXPPop,
    showNotice,
    openProfile: () => instance.openProfile(),
    openShop: (tab = "theme") => instance.openShop(tab),
    openLeaderboard: (tab = "ranking") => instance.openLeaderboard(tab),
    openDirectory: () => instance.openLeaderboard("directory"),
    openAccountDetail: code => instance.openAccountDetail(code),
    openAdmin: () => instance.openAdmin(),
    openAuth: (closable = true, prefillUsername = "") => instance.openAuth(closable, prefillUsername),
    renderLeaderboardHTML: (mode = "ranking") => instance.renderLeaderboardHTML(mode),
    refresh: () => instance.refresh(),
  };
  return instance;
}

export const startAccountUI = mountAccountUI;
