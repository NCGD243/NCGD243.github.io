/** 统一入口：各页面在 body 上用 data-nc-active 标明当前所在功能。 */
import { mountAccountUI } from "./ui.js";

mountAccountUI({ active: document.body.dataset.ncActive || "" });
