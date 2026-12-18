/** 账号系统启动入口：在原有 main.js 之前加载，只负责挂账号 UI 与进度同步。 */
import { startAccountUI } from "./AccountUI.js";
import { startProgressSync } from "./ProgressSync.js";

startAccountUI();
startProgressSync();
