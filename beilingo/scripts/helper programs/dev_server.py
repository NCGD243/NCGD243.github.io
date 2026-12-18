#!/usr/bin/env python3
"""本地题库编辑服务。

同时做两件事：
  1. 以「仓库根目录」为根提供静态文件（和 GitHub Pages 的路径结构完全一致，
     所以 /beilingo/js/data 这种路径在本地和线上都成立）；
  2. 提供一个小 API，让编辑页面直接读写磁盘上的题库文件，
     保存后自动 `git add`，方便在 WebStorm 的 Git 面板里检查再提交。

用法：
    python "scripts/helper programs/dev_server.py" [--port 8866] [--no-git]

然后在浏览器打开 http://localhost:8866/beilingo/index.html
"""

from __future__ import annotations

import argparse
import functools
import http.server
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

# 允许读写的仓库内路径前缀（相对仓库根），防止任意文件读写
ALLOWED_PREFIX = "beilingo/js/data"

# 单次请求体上限，防止误传大文件把内存打满
MAX_BODY = 32 * 1024 * 1024

_git_lock = threading.Lock()


def find_repo_root() -> Path:
    """找到「外层」仓库根，也就是包含 beilingo/ 子站的那一层。

    注意 beilingo/ 自己也有一份 .git（早期单独克隆的遗留），
    所以不能见到 .git 就停——要一路往上，取最外层的那个。
    路径结构必须是 <仓库根>/beilingo/js/data，静态资源才能和线上对齐。
    """
    here = Path(__file__).resolve()
    candidates = [p for p in here.parents if (p / ".git").exists()]
    if not candidates:
        # 没有 .git（例如导出成 zip）：从 helper programs 向上定位 beilingo 根。
        for candidate in here.parents:
            if (candidate / "js" / "data").is_dir():
                return candidate.parent if candidate.name == "beilingo" else candidate
        return here.parents[2]

    for candidate in candidates:
        if (candidate / "beilingo" / "js" / "data").is_dir():
            return candidate
    return candidates[0]


class Handler(http.server.SimpleHTTPRequestHandler):
    """静态文件 + 题库读写 API。"""

    repo_root: Path = Path("..")
    enable_git: bool = True

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(self.repo_root), **kwargs)

    # ---------- 工具 ----------

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _resolve(self, rel: str) -> Path | None:
        """把 API 里的仓库相对路径解析成磁盘路径，越界返回 None。"""
        rel = rel.replace("\\", "/").strip("/")
        if not rel.startswith(ALLOWED_PREFIX):
            return None
        target = (self.repo_root / rel).resolve()
        try:
            target.relative_to(self.repo_root.resolve())
        except ValueError:
            return None
        # 只允许 .json，避免被拿来当任意文件写入器
        if target.suffix.lower() != ".json":
            return None
        return target

    def _read_body(self) -> dict | None:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return None
        if length <= 0 or length > MAX_BODY:
            return None
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None

    # ---------- 静态文件 ----------

    def end_headers(self) -> None:
        # 开发时要能看到改动，禁用缓存
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()

    def log_message(self, fmt: str, *args) -> None:
        # 只记 API 与错误，静态资源刷屏没意义
        if self.path.startswith("/__editor__") or (args and str(args[1]).startswith(("4", "5"))):
            sys.stderr.write("  %s\n" % (fmt % args))

    # ---------- API ----------

    def do_GET(self) -> None:
        if self.path.split("?")[0] == "/__editor__/status":
            self._json(200, {
                "mode": "local",
                "repoRoot": str(self.repo_root),
                "git": self.enable_git,
            })
            return
        super().do_GET()

    def do_POST(self) -> None:
        route = self.path.split("?")[0]
        if route not in ("/__editor__/read", "/__editor__/write", "/__editor__/delete"):
            self._json(404, {"error": "未知的接口"})
            return

        body = self._read_body()
        if body is None:
            self._json(400, {"error": "请求体不是合法 JSON"})
            return

        target = self._resolve(str(body.get("path") or ""))
        if target is None:
            self._json(403, {"error": f"只允许读写 {ALLOWED_PREFIX}/**/*.json"})
            return

        if route == "/__editor__/read":
            self._handle_read(target)
        elif route == "/__editor__/delete":
            self._handle_delete(target)
        else:
            self._handle_write(target, body)

    def _handle_read(self, target: Path) -> None:
        if not target.exists():
            self._json(404, {"error": f"文件不存在：{target.name}", "code": "not-found"})
            return
        try:
            text = target.read_text(encoding="utf-8")
        except OSError as exc:
            self._json(500, {"error": f"读取失败：{exc}"})
            return
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            self._json(422, {"error": f"不是合法 JSON：{exc}"})
            return
        self._json(200, {"data": data, "mtime": target.stat().st_mtime})

    def _handle_write(self, target: Path, body: dict) -> None:
        if "data" not in body:
            self._json(400, {"error": "缺少 data 字段"})
            return
        existed = target.exists()
        target.parent.mkdir(parents=True, exist_ok=True)
        # 和线上写入保持一致：2 空格缩进 + 结尾换行
        text = json.dumps(body["data"], ensure_ascii=False, indent=2) + "\n"
        try:
            target.write_text(text, encoding="utf-8")
        except OSError as exc:
            self._json(500, {"error": f"写入失败：{exc}"})
            return

        rel = target.relative_to(self.repo_root.resolve()).as_posix()
        staged = self._git_add(rel)
        self._json(200, {
            "path": rel,
            "created": not existed,
            "staged": staged,
            "mtime": target.stat().st_mtime,
        })

    def _handle_delete(self, target: Path) -> None:
        if not target.exists():
            self._json(404, {"error": f"文件不存在：{target.name}", "code": "not-found"})
            return
        try:
            target.unlink()
            parent = target.parent
            try:
                parent.rmdir()
            except OSError:
                pass
            rel = target.relative_to(self.repo_root.resolve()).as_posix()
            staged = self._git_add(rel)
        except OSError as exc:
            self._json(500, {"error": f"删除失败：{exc}"})
            return
        self._json(200, {"path": rel, "deleted": True, "staged": staged})

    def _git_add(self, rel: str) -> bool:
        """把改动放进暂存区；失败不影响保存本身。"""
        if not self.enable_git:
            return False
        with _git_lock:
            try:
                subprocess.run(
                    ["git", "add", "--", rel],
                    cwd=str(self.repo_root),
                    check=True,
                    capture_output=True,
                    timeout=15,
                )
                return True
            except (subprocess.SubprocessError, OSError):
                return False


def main() -> int:
    parser = argparse.ArgumentParser(description="本地题库编辑服务")
    parser.add_argument("--port", type=int, default=8866)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--no-git", action="store_true", help="保存时不执行 git add")
    args = parser.parse_args()

    repo_root = find_repo_root()
    entry = repo_root / "beilingo" / "js" / "data"
    if not entry.is_dir():
        sys.stderr.write(f"找不到题库目录：{entry}\n")
        return 1

    Handler.repo_root = repo_root
    Handler.enable_git = not args.no_git

    serve = functools.partial(Handler)
    with http.server.ThreadingHTTPServer((args.host, args.port), serve) as httpd:
        print("本地题库编辑服务已启动")
        print(f"  仓库根目录 : {repo_root}")
        print(f"  编辑页面   : http://{args.host}:{args.port}/beilingo/index.html")
        print(f"  git add    : {'关闭' if args.no_git else '开启'}")
        print("按 Ctrl+C 停止\n")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n已停止")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
