/**
 * 兼容层：状态栏已并入 shared/ui.js 的统一顶部栏。
 * 这里保留一个空实现，避免任何历史导入报错。
 */
export class StatusBar {
  constructor() {}
  mount() { return this; }
  refresh() {}
}
