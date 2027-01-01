/**
 * 兼容层：进度实时同步统一由 shared/core.js 提供，
 * 同时覆盖 poem_app_state* 与 textbookreader 的 dictation.* 进度键。
 */
export { startProgressSync } from "../../../shared/core.js";
