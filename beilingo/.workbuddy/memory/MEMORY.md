# 项目长期记忆

## 账号系统（2026-12-18 新增）

- 用户要求「其他系统不得改动」，账号系统以纯增量方式实现：只改 `index.html` 两行引用，其余全在新文件 `js/account/` 与 `css/account.css`。
- 学习存档仍由原 `Storage.js` 用 `poem_app_state*` 键读写；`AccountStore.js` 在切换账号时整组换出/换入这些键实现进度隔离，**不要改 Storage.js 的键名**。
- 账号数据键前缀 `beilingo_account_`，仅存本机 localStorage，不是服务器账号。用户曾考虑「用文件存进度」，但因静态站无法写盘 + 线上 GitHub Pages 限制，明确继续用 localStorage。
- 进度记录是实时保存的：`ProgressSync.js` 轮询 + storage 事件监听 `poem_app_state*` 变化，调 `AccountStore.syncProgressNow()` 立即写入当前身份快照；页面隐藏/卸载兜底。新增进度相关逻辑继续放在 `js/account/`。
- 接入新账号相关功能时，优先扩展 `js/account/`，避免改动 `main.js` / 各 View / 编辑器模块。

## 项目结构要点

- 纯静态站点，原生 HTML/CSS/ES modules，无构建工具；必须通过 HTTP 服务器打开（直接双击 index.html 会因 CORS 无法加载 ES modules）。
- 一仓多站：本站位于仓库 `beilingo/` 子目录，编辑器写回文件路径需带该前缀。
