/**
 * 题库编辑器的「后端」。
 *
 * GitHub Pages 是纯静态托管，没有自己的服务器，所以写回数据只能走 GitHub REST API：
 * 用户粘贴一个有 repo 权限的 Personal Access Token，浏览器直接用这个 token 调
 * Contents API 读写 js/data 下的 json，并提交到仓库的 main 分支。
 *
 * Token 只保存在用户本机（localStorage），不经过任何第三方服务器。
 */

const API_BASE = "https://api.github.com";
const STORAGE_KEY = "beilingo_editor_token";
const REPO_KEY = "beilingo_editor_repo";
const DEFAULT_OWNER = "ncgd243";
const DEFAULT_REPO = "NCGD243.github.io";
const DEFAULT_BRANCH = "main";
/** 站点在仓库里的子目录。本仓库是一仓多站，题库在 beilingo/ 下 */
const DEFAULT_REPO_DIR = "beilingo";

/**
 * 站点在仓库里的位置。
 *
 * 这个仓库是「一个仓库放多个子站」的布局：
 *   NCGD243.github.io/            ← 仓库根
 *   ├── index.html                ← 子站导航
 *   ├── beilingo/                 ← 本站在仓库里的目录
 *   │   └── js/data/              ← 题库真实路径 = beilingo/js/data
 *   ├── textbookreader/
 *   └── ChineseCharacters/
 *
 * 所以 API 里的路径必须是 beilingo/js/data，而不是 js/data。
 * 用 import.meta.url 反推：本文件是 .../beilingo/js/editor/github.js，
 * 往上三层就是子站根在 URL 里的位置，同时也能算出它在仓库里的相对目录。
 */
const MODULE_URL = new URL(import.meta.url);

/**
 * @returns {{basePath: string, repoDir: string}} basePath 是子站 URL 前缀（"/beilingo/"），
 *   repoDir 是子站在仓库里的目录（"beilingo"），根目录部署时为空串。
 */
function detectSiteLocation() {
  // MODULE_URL.pathname: /beilingo/js/editor/github.js 或 /js/editor/github.js
  const path = MODULE_URL.pathname;
  const marker = "/js/editor/";
  const index = path.lastIndexOf(marker);
  const basePath = index >= 0 ? path.slice(0, index + 1) : "/";
  const repoDir = basePath.replace(/^\/+|\/+$/g, "");
  return { basePath, repoDir };
}

const siteLocation = detectSiteLocation();

/**
 * 优先用用户手动保存过的仓库配置；否则按常见命名推断。
 * 本地 localhost 打开时 hostname 里没有 owner 信息，只能靠这里推断 + 让用户可改。
 */
/**
 * 子站目录：
 *   1. 优先用从网址反推出来的结果（线上 / 仓库根起服务都准）；
 *   2. 推不出来（例如直接以 beilingo/ 为根起了服务）时用默认的 beilingo，
 *      因为本仓库的题库确实在这个子目录下。
 */
function inferredDir() {
  return siteLocation.repoDir || DEFAULT_REPO_DIR;
}

function detectRepo() {
  try {
    const saved = JSON.parse(localStorage.getItem(REPO_KEY) || "null");
    if (saved?.owner && saved?.repo) {
      return {
        owner: saved.owner,
        repo: saved.repo,
        branch: saved.branch || DEFAULT_BRANCH,
        // repoDir 允许是空串（站点在仓库根目录），所以不能靠「空」判断有没有设置过。
        // 老版本没有 repoDirSet 字段，那时空串多半是误存，回退到自动推断。
        repoDir: saved.repoDirSet ? String(saved.repoDir || "") : inferredDir()
      };
    }
  } catch {
    /* localStorage 不可用时退回自动推断 */
  }

  const host = MODULE_URL.hostname || "";
  // <owner>.github.io/<repo>/... → owner 从域名取，repo 从路径第一段取
  const pagesMatch = /^([^.]+)\.github\.io$/i.exec(host);
  if (pagesMatch) {
    const dir = siteLocation.repoDir;
    return {
      owner: pagesMatch[1],
      repo: dir || `${pagesMatch[1]}.github.io`,
      branch: DEFAULT_BRANCH,
      // 部署在 <owner>.github.io 根域名时，站点目录就是仓库根
      repoDir: /\.github\.io$/i.test(dir) ? "" : dir
    };
  }

  return {
    owner: DEFAULT_OWNER,
    repo: DEFAULT_REPO,
    branch: DEFAULT_BRANCH,
    repoDir: inferredDir()
  };
}

const detected = detectRepo();

export const REPO = {
  owner: detected.owner,
  repo: detected.repo,
  branch: detected.branch,
  /** 子站在仓库里的目录，例如 "beilingo"；根目录部署时为空串 */
  repoDir: detected.repoDir,
  /** 站点 URL 前缀，例如 "/beilingo/" */
  basePath: siteLocation.basePath,
  /** 仓库内题库根目录（含子站目录），例如 "beilingo/js/data" */
  dataPath: [detected.repoDir, "js/data"].filter(Boolean).join("/")
};

/* ------------------------------------------------------------------ */
/* 运行环境：本地直接改磁盘 / 线上走 GitHub API                          */
/* ------------------------------------------------------------------ */

/**
 * localhost / 127.0.0.1 / 局域网 IP 打开 → 本地编辑模式，
 * 通过 scripts/helper programs/dev_server.py 直接读写磁盘。
 * 线上（*.github.io 等）→ 远程模式，走 GitHub Contents API。
 *
 * 判断依据是 hostname，不是 protocol —— WebStorm 内置服务器也是 http。
 */
function detectHostKind() {
  const host = (MODULE_URL.hostname || "").toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return "local";
  if (host.endsWith(".localhost")) return "local";
  // 192.168.x.x / 10.x.x.x / 172.16-31.x.x 这类内网地址也算本地
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return "local";
  return "remote";
}

export const IS_LOCAL = detectHostKind() === "local";

/** 本地服务地址：默认同源（dev_server.py 同时提供静态文件和 API） */
const LOCAL_API = "";

/** 探测本地服务是否可用；不可用时提示用户怎么启动 */
export async function checkLocalServer() {
  try {
    const response = await fetch(`${LOCAL_API}/__editor__/status`, { cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    const info = await response.json();
    return { ok: true, repoRoot: info.repoRoot, git: info.git };
  } catch {
    return {
      ok: false,
      reason: `本地编辑需要先启动服务：在项目根目录运行 ` +
        `python scripts/helper programs/dev_server.py，然后打开 http://localhost:8866/beilingo/index.html`
    };
  }
}

async function localRequest(url, options = {}) {
  let response;
  try {
    response = await fetch(`${LOCAL_API}${url}`, {
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      ...options
    });
  } catch {
    throw new GitHubError(
      "连不上本地编辑服务。请确认 python scripts/helper programs/dev_server.py 正在运行（默认 8866 端口）。",
      { code: "local-unreachable" }
    );
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new GitHubError(payload.error || `本地服务返回 ${response.status}`, {
      status: response.status,
      code: payload.code || "local-error"
    });
  }
  return payload;
}

/**
 * 统一的读取入口：本地模式读磁盘，线上模式读 GitHub。
 * 返回值形状保持一致 { data, sha }，sha 在本地模式下为 null。
 */
export async function loadJsonFile(token, poemEntry, fileName) {
  if (IS_LOCAL) {
    const payload = await localRequest("/__editor__/read", {
      method: "POST",
      body: JSON.stringify({ path: entryPath(poemEntry, fileName) })
    });
    return { data: payload.data, sha: null, path: entryPath(poemEntry, fileName), mode: "local" };
  }
  const result = await readJsonFile(token, poemEntry, fileName);
  return { ...result, mode: "remote" };
}

/**
 * 统一的写入入口：本地模式写磁盘（并 git add），线上模式生成 commit。
 * 返回 { mode, path, commitUrl?, created? }
 */
export async function saveJsonFile(token, poemEntry, fileName, data, sha, message) {
  if (IS_LOCAL) {
    const payload = await localRequest("/__editor__/write", {
      method: "POST",
      body: JSON.stringify({ path: entryPath(poemEntry, fileName), data })
    });
    return {
      mode: "local",
      path: payload.path,
      created: payload.created,
      staged: payload.staged,
      commitUrl: null
    };
  }
  const result = await writeJsonFile(token, poemEntry, fileName, data, sha, message);
  return { ...result, mode: "remote", path: entryPath(poemEntry, fileName) };
}

/** 读取题库索引 poems.json。 */
export async function loadPoemIndex(token) {
  const path = `${REPO.dataPath}/poems.json`;
  if (IS_LOCAL) {
    const payload = await localRequest("/__editor__/read", {
      method: "POST",
      body: JSON.stringify({ path })
    });
    return { data: payload.data, sha: null, path };
  }
  const payload = await request(token, `${repoBase()}/contents/${encodeURI(path)}?ref=${REPO.branch}`);
  if (payload.encoding !== "base64" || typeof payload.content !== "string") {
    throw new GitHubError("poems.json 内容编码异常，无法编辑。", { code: "encoding" });
  }
  let data;
  try { data = JSON.parse(decodeBase64(payload.content)); }
  catch { throw new GitHubError("poems.json 不是合法的 JSON。", { code: "bad-json" }); }
  return { data, sha: payload.sha, path };
}

/** 保存题库索引 poems.json（新增/删除诗时使用）。 */
export async function savePoemIndex(token, data, sha, message) {
  const path = `${REPO.dataPath}/poems.json`;
  if (IS_LOCAL) {
    const payload = await localRequest("/__editor__/write", {
      method: "POST",
      body: JSON.stringify({ path, data })
    });
    return { mode: "local", ...payload };
  }
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const body = { message, content: encodeBase64(content), branch: REPO.branch };
  if (sha) body.sha = sha;
  const payload = await request(token, `${repoBase()}/contents/${encodeURI(path)}`, {
    method: "PUT",
    body
  });
  return {
    mode: "remote",
    path,
    sha: payload?.content?.sha ?? null,
    commitUrl: payload?.commit?.html_url ?? null
  };
}

/** 删除一首诗的 poem.json / exercise.json。本地模式也删除空目录。 */
export async function deletePoemData(token, poemEntry) {
  if (IS_LOCAL) {
    const results = [];
    for (const fileName of ["poem.json", "exercise.json"]) {
      const path = entryPath(poemEntry, fileName);
      try {
        results.push(await localRequest("/__editor__/delete", {
          method: "POST",
          body: JSON.stringify({ path })
        }));
      } catch (error) {
        // 找不到文件本身就等于已删除：继续处理另一份文件，并最终移除索引。
        if (error?.code === "not-found") {
          results.push({ path, deleted: false, missing: true });
          continue;
        }
        throw error;
      }
    }
    return { mode: "local", results };
  }
  const results = [];
  for (const fileName of ["poem.json", "exercise.json"]) {
    const path = entryPath(poemEntry, fileName);
    let current;
    try {
      current = await request(token, `${repoBase()}/contents/${encodeURI(path)}?ref=${REPO.branch}`);
    } catch (error) {
      if (error?.code === "not-found") continue;
      throw error;
    }
    if (!current?.sha) continue;
    await request(token, `${repoBase()}/contents/${encodeURI(path)}`, {
      method: "DELETE",
      body: {
        message: `chore(题库): 删除《${poemEntry.name}》数据`,
        sha: current.sha,
        branch: REPO.branch
      }
    });
    results.push(path);
  }
  return { mode: "remote", results };
}

/** 让用户手动指定/纠正仓库，存进 localStorage 后下次自动沿用 */
export function saveRepoConfig({ owner, repo, branch, repoDir }) {
  const normalized = {
    owner: String(owner || "").trim(),
    repo: String(repo || "").trim(),
    branch: String(branch || DEFAULT_BRANCH).trim() || DEFAULT_BRANCH,
    repoDir: String(repoDir ?? "").trim().replace(/^\/+|\/+$/g, ""),
    // 标记「用户亲手确认过目录」：空串是合法取值（仓库根目录），
    // 没有这个标记就无法区分「用户选了根目录」和「从没设置过」。
    repoDirSet: true
  };
  localStorage.setItem(REPO_KEY, JSON.stringify(normalized));
  Object.assign(REPO, {
    ...normalized,
    dataPath: [normalized.repoDir, "js/data"].filter(Boolean).join("/")
  });
  return REPO;
}

/**
 * 丢掉手动保存的配置，回到按当前网址自动推断的结果。
 * 注意要就地改写 REPO —— 其它模块持有的是同一个对象引用。
 */
export function resetRepoConfig() {
  localStorage.removeItem(REPO_KEY);
  const auto = detectRepo();
  Object.assign(REPO, {
    owner: auto.owner,
    repo: auto.repo,
    branch: auto.branch,
    repoDir: auto.repoDir,
    dataPath: [auto.repoDir, "js/data"].filter(Boolean).join("/")
  });
  return REPO;
}

export class GitHubError extends Error {
  constructor(message, { status = 0, code = "unknown" } = {}) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
    this.code = code;
  }
}

/** /repos/{owner}/{repo} —— Contents API 的统一前缀，REPO 可被 saveRepoConfig 改，所以每次现算 */
function repoBase() {
  return `/repos/${REPO.owner}/${REPO.repo}`;
}

/* ------------------------------------------------------------------ */
/* Token 持久化                                                        */
/* ------------------------------------------------------------------ */

/**
 * 登录信息结构：
 * { token, login, avatarUrl, savedAt, expiresAt }
 * expiresAt 为 null 表示不确定过期时间（细粒度 token 可能不过期），此时以 401 为准。
 */
export function loadSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session?.token) return null;
    if (session.expiresAt && Date.parse(session.expiresAt) <= Date.now()) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

export function saveSession(session) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    /* 隐私模式下写入失败：退化为仅本次会话有效 */
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* 底层请求                                                            */
/* ------------------------------------------------------------------ */

function encodeBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function decodeBase64(base64) {
  const binary = atob(String(base64).replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function request(token, path, { method = "GET", body } = {}) {
  // path 已经 encodeURI 过，这里不能再用 URL 构造函数包一次（中文目录会被再编码）
  const url = `${API_BASE}${path}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new GitHubError("网络请求失败，请检查网络连接后重试。", { code: "network" });
  }

  if (response.ok) {
    if (response.status === 204) return null;
    return response.json();
  }

  const detail = await response.json().catch(() => ({}));
  const message = detail?.message || "";

  if (response.status === 401) {
    clearSession();
    throw new GitHubError("Token 无效或已过期，请重新登录。", { status: 401, code: "unauthorized" });
  }
  if (response.status === 403) {
    if (/rate limit/i.test(message)) {
      throw new GitHubError("触发 GitHub 接口频率限制，请稍后再试。", { status: 403, code: "rate-limit" });
    }
    throw new GitHubError("Token 没有该仓库的写权限（需要 Contents: Read and write）。", {
      status: 403, code: "forbidden"
    });
  }
  if (response.status === 404) {
    throw new GitHubError(
      `读不到 ${REPO.owner}/${REPO.repo} 里的 ${REPO.dataPath}。` +
      `请确认分支 ${REPO.branch} 存在、Token 有该仓库权限，以及仓库路径是否正确。`,
      { status: 404, code: "not-found" }
    );
  }
  if (response.status === 409) {
    throw new GitHubError("文件已被他人修改，请重新加载后再提交。", { status: 409, code: "conflict" });
  }
  if (response.status === 422) {
    throw new GitHubError(message || "提交被 GitHub 拒绝，请检查数据格式。", { status: 422, code: "invalid" });
  }
  throw new GitHubError(message || `GitHub 返回 ${response.status}`, {
    status: response.status, code: "http"
  });
}

/* ------------------------------------------------------------------ */
/* 认证                                                                */
/* ------------------------------------------------------------------ */

/**
 * 校验 token 并把 scope 信息一并带回来，用于提示 Token 是否够用。
 */
export async function verifyToken(token) {
  const trimmed = String(token || "").trim();
  if (!trimmed) throw new GitHubError("请先填写 Token。", { code: "empty" });

  let response;
  try {
    response = await fetch(`${API_BASE}/user`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${trimmed}`,
        "X-GitHub-Api-Version": "2022-11-28"
      }
    });
  } catch {
    throw new GitHubError("网络请求失败，请检查网络连接后重试。", { code: "network" });
  }

  if (response.status === 401) {
    throw new GitHubError("Token 无效，请检查是否复制完整。", { status: 401, code: "unauthorized" });
  }
  if (!response.ok) {
    throw new GitHubError(`校验 Token 失败（${response.status}）。`, { status: response.status });
  }

  const user = await response.json();
  const scopes = response.headers.get("x-oauth-scopes") || "";
  return {
    login: user.login,
    avatarUrl: user.avatar_url,
    name: user.name || user.login,
    scopes,
    // classic token 不设过期时间时会带 "no expiration"；这个头只在 classic token 上出现
    expiration: response.headers.get("github-authentication-token-expiration")
  };
}

/**
 * 直接探测能否读到题库根目录，比只看 /user 更准确地判断「有没有库权限」。
 */
export async function checkRepoAccess(token) {
  const probed = `${REPO.owner}/${REPO.repo}@${REPO.branch}:${REPO.dataPath}`;
  try {
    await request(token, `${repoBase()}/contents/${REPO.dataPath}?ref=${REPO.branch}`);
    return { ok: true, probed };
  } catch (error) {
    if (error.code === "not-found") {
      // 自动推断出来的路径和当前用的路径不一致时，直接点出来，
      // 省得用户对着一个「看着就不对」的路径猜原因（早期版本就踩过这个坑）。
      const suggested = [siteLocation.repoDir, "js/data"].filter(Boolean).join("/");
      const hint = suggested !== REPO.dataPath
        ? `按当前网址推断应该是 ${suggested}，点「恢复自动推断」试试。`
        : "可能是 Token 没权限，也可能是仓库路径不对——点下方「仓库设置」修正后重试。";
      return {
        ok: false,
        probed,
        suggested,
        canReset: suggested !== REPO.dataPath,
        reason: `读不到 ${REPO.dataPath}（仓库 ${REPO.owner}/${REPO.repo}，分支 ${REPO.branch}）。${hint}`
      };
    }
    if (error.code === "unauthorized") return { ok: false, probed, reason: error.message };
    // 网络/限流之类的问题不阻断登录，保存时会再报
    return { ok: true, probed, warning: error.message };
  }
}

/* ------------------------------------------------------------------ */
/* Contents API                                                        */
/* ------------------------------------------------------------------ */

function entryPath(poemEntry, fileName) {
  return `${REPO.dataPath}/${poemEntry.level}/${poemEntry.name}/${fileName}`;
}

/**
 * 读取仓库里的文件。返回 { data, sha }；文件不存在时抛 not-found。
 */
async function readJsonFile(token, poemEntry, fileName) {
  const path = entryPath(poemEntry, fileName);
  const payload = await request(
    token,
    `${repoBase()}/contents/${encodeURI(path)}?ref=${REPO.branch}`
  );
  if (Array.isArray(payload)) {
    throw new GitHubError(`${path} 是一个目录而不是文件。`, { code: "not-file" });
  }
  if (payload.encoding !== "base64" || typeof payload.content !== "string") {
    throw new GitHubError(`${path} 内容过大或编码异常，无法编辑。`, { code: "encoding" });
  }
  let data;
  try {
    data = JSON.parse(decodeBase64(payload.content));
  } catch {
    throw new GitHubError(`${path} 不是合法的 JSON，无法编辑。`, { code: "bad-json" });
  }
  return { data, sha: payload.sha, path };
}

/**
 * 写回文件（生成一次 commit）。sha 为空表示新建文件。
 * 返回 { sha, commitUrl }。
 */
async function writeJsonFile(token, poemEntry, fileName, data, sha, message) {
  const path = entryPath(poemEntry, fileName);
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const body = {
    message,
    content: encodeBase64(content),
    branch: REPO.branch
  };
  if (sha) body.sha = sha;

  const payload = await request(
    token,
    `${repoBase()}/contents/${encodeURI(path)}`,
    { method: "PUT", body }
  );
  return {
    sha: payload?.content?.sha ?? null,
    commitUrl: payload?.commit?.html_url ?? null,
    commitSha: payload?.commit?.sha ?? null
  };
}

export function fileUrl(poemEntry, fileName) {
  // 本地模式下读者在改磁盘文件，GitHub 上那份可能是旧的（甚至没有），
  // 给个 GitHub 链接只会误导，不如直接指回本机这份。
  if (IS_LOCAL) {
    const dir = (REPO.repoDir || DEFAULT_REPO_DIR).replace(/^\/+|\/+$/g, "");
    return `/${[dir, "js/data", poemEntry.level, poemEntry.name, fileName].filter(Boolean).join("/")}`;
  }
  return `https://github.com/${REPO.owner}/${REPO.repo}/blob/${REPO.branch}/${entryPath(poemEntry, fileName)}`;
}
