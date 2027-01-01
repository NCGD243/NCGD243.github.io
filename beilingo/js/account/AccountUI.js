/**
 * 兼容层：账号界面统一由站点根 shared/ui.js 提供。
 * 保留 startAccountUI 导出，避免旧调用方失效。
 */
export { mountAccountUI as startAccountUI, mountAccountUI } from "../../../shared/ui.js";
