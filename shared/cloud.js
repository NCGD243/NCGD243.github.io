/**
 * beilingo 背邻国 · 唯一云客户端实例（Auth / Database 共用）。
 * CDN 脚本在三个页面入口以 <script src=".../index.global.js"> 加载，暴露 WorkBuddyCloud。
 */
import { CLOUD_CONFIG } from "./cloud-config.js";

/**
 * 云端服务只对「发布域名 + 本地开发端口」放行。
 * 从 GitHub Pages 旧域名打开时自动跳到正式站点，避免账号接口被拒后无法登录。
 */
const PUBLISHED_HOST = new URL(CLOUD_CONFIG.endpoint).hostname;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const currentHost = globalThis.location?.hostname || "";
if (currentHost && !LOCAL_HOSTS.has(currentHost) && currentHost !== PUBLISHED_HOST) {
  const target = new URL(globalThis.location?.pathname || "/", CLOUD_CONFIG.endpoint);
  target.search = globalThis.location?.search || "";
  if (!target.searchParams.has("sharecode")) target.searchParams.set("sharecode", CLOUD_CONFIG.shareCode);
  target.hash = globalThis.location?.hash || "";
  globalThis.location.replace(target.href);
  throw new Error("正在跳转到 beilingo 背邻国正式站点…");
}

const SDK = globalThis.WorkBuddyCloud;
if (!SDK?.createWorkBuddyCloud) {
  throw new Error("云服务 SDK 未加载，请检查网络后刷新页面。");
}

export const cloud = SDK.createWorkBuddyCloud({
  endpoint: CLOUD_CONFIG.endpoint,
  oauthRelayBaseUrl: CLOUD_CONFIG.oauthRelayBaseUrl,
  publishableKey: CLOUD_CONFIG.publishableKey,
});

/** 调用服务端 SECURITY DEFINER 函数；返回 JSONB 结果，失败抛出可读错误。 */
export async function rpc(name, params = {}) {
  const { data, error } = await cloud.database.rpc(name, params);
  if (error) throw new Error(error.message || "服务端请求失败，请稍后重试。");
  if (data && typeof data === "object" && data.ok === false) {
    throw new Error(data.error || "操作失败，请重试。");
  }
  return data;
}
