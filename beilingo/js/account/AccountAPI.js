/**
 * 服务端认证 API 客户端（前端改造点之一）。
 *
 * 安全考量：
 * - 会话令牌由服务端通过 httpOnly + SameSite cookie 下发，前端 JS 无法读取，
 *   因此不在 localStorage 存令牌，更不存密码；
 * - 所有请求带 credentials，确保浏览器自动携带 cookie；
 * - 开发期静态站(8866)与后端(8000)分端口时，设置 window.BEILINGO_AUTH_API_BASE = "http://127.0.0.1:8000"；
 *   生产同源部署时留空即可。
 */
const API_BASE = typeof window !== "undefined" ? (window.BEILINGO_AUTH_API_BASE || "") : "";

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(path, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      credentials: "include", // 同源/白名单跨域都会携带 httpOnly cookie
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new ApiError(0, "无法连接账号服务，请稍后重试。");
  }

  let data = null;
  try {
    data = await response.json();
  } catch { /* 非 JSON 响应忽略 */ }

  if (!response.ok) {
    throw new ApiError(response.status, data?.detail || "请求失败，请稍后重试。");
  }
  return data;
}

export const AccountAPI = {
  register: payload => request("/api/auth/register", { method: "POST", body: payload }),
  login: payload => request("/api/auth/login", { method: "POST", body: payload }),
  logout: () => request("/api/auth/logout", { method: "POST" }),
  me: () => request("/api/auth/me"),
  getProgress: () => request("/api/auth/progress"),
  saveProgress: snapshot => request("/api/auth/progress", { method: "PUT", body: { snapshot } })
};
