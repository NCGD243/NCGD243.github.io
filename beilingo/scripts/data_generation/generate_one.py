#!/usr/bin/env python
"""
单首诗题库生成 —— 输入诗名 / 年级 / 作者，直接在终端跑。

核心改进：**不再依赖 poems.txt**。
以前必须先往 scripts/data/poems.txt 里登记一行，main.py 才认识这首诗。
现在只要在命令行里给出诗名（年级、朝代、作者可选）就能跑，
缺什么就从磁盘上已有数据里补：

    年级：--grade -> poems.json 索引 -> poems.txt -> 磁盘目录名
    朝代/作者：--dynasty/--author -> poem.json 现有 author -> poems.txt -> 留空由 AI 判断

所以「只给诗名」也能生成一首全新的诗；信息给得越多，AI 越不容易写错。

用法：
    python scripts/data_generation/generate_one.py 静夜思
    python scripts/data_generation/generate_one.py 静夜思 --grade 一年级 --dynasty 唐 --author 李白
    python scripts/data_generation/generate_one.py 静夜思 --audio          # 顺便生成逐句音频
    python scripts/data_generation/generate_one.py 静夜思 --audio-force    # 音频全部重合成
    python scripts/data_generation/generate_one.py 静夜思 --dry-run        # 只看解析结果，不调 AI
    python scripts/data_generation/generate_one.py --list                  # 看看磁盘上都有哪些诗

作者信息也可以写成一段，脚本会自己拆：
    python scripts/data_generation/generate_one.py 静夜思 --author "唐·李白"
    python scripts/data_generation/generate_one.py 静夜思 --author "唐 李白"
"""
import argparse
import importlib.util
import json
import os
import re
import sys
import time
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
PACKAGE_DIR = SCRIPTS_DIR / "package"   # 不落盘模式下的产物暂存目录


def _load_pipeline():
    """导入 main.py 作为工具库。

    main.py 在 import 时会因为缺少 DEEPSEEK_API_KEY 直接 sys.exit()，
    这里先塞一个占位符把导入糊过去，真正要不要调 API 由后面自己判断。
    """
    if not os.environ.get("DEEPSEEK_API_KEY"):
        os.environ.setdefault("DEEPSEEK_API_KEY", "placeholder-for-import")
    spec = importlib.util.spec_from_file_location("poem_pipeline", SCRIPTS_DIR / "main.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["poem_pipeline"] = module
    spec.loader.exec_module(module)  # type: ignore[union-attr]
    return module


pipeline = _load_pipeline()


# ============ 元信息解析：诗名 / 年级 / 朝代 / 作者 ============

def _index_entries() -> list[tuple[str, str]]:
    """poems.json 里的 (年级, 诗名)。"""
    try:
        groups = json.loads(pipeline.INDEX_FILE.read_text(encoding="utf-8"))
    except Exception:
        return []
    return [(g["level"], e["name"]) for g in groups for e in (g.get("poem") or [])]


def _indexed() -> set[tuple[str, str]]:
    return set(_index_entries())


def _poems_txt_map() -> dict[str, tuple[str, str, str, str, str]]:
    """诗名 -> (诗名, 年级, 类型, 朝代, 作者)"""
    try:
        return {row[0]: row for row in pipeline.load_poems_txt(pipeline.POEMS_TXT)}
    except Exception:
        return {}


def _read_disk_poem(level: str, poem: str) -> dict | None:
    path = pipeline.DATA_DIR / level / poem / "poem.json"
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def split_author(raw: str) -> tuple[str, str]:
    """把「唐·李白」「唐 李白」「李白」拆成 (朝代, 作者)。

    只认得出朝代时才当朝代，否则整段视作作者名 —— 避免把「欧阳修」拆成朝代「欧阳」。
    """
    text = (raw or "").strip()
    if not text:
        return "", ""
    parts = [p for p in re.split(r"[·•・\s,，/|-]+", text) if p]
    if not parts:
        return "", ""
    known = set(getattr(pipeline, "DYNASTIES", ())) | {
        "先秦", "秦", "汉", "三国", "晋", "南北朝", "隋", "唐", "五代", "宋",
        "辽", "金", "元", "明", "清", "近现代", "现代", "当代", "佚名",
    }
    if len(parts) >= 2 and (parts[0] in known or parts[0].endswith("朝")):
        return parts[0], "".join(parts[1:])
    return "", text


def resolve_meta(poem: str, grade: str | None, dynasty: str | None,
                 author: str | None, verbose: bool = True) -> dict:
    """按「命令行 -> poems.json -> poems.txt -> 磁盘 poem.json」的顺序补齐元信息。

    返回 {"grade","dynasty","author","sources"}；grade 解析不出来时抛 ValueError。
    """
    sources: dict[str, str] = {}

    # --- 拆命令行给的作者串 ---
    if author and not dynasty:
        d, a = split_author(author)
        if d:
            dynasty, author = d, a

    # --- 年级：命令行优先，其次索引，再次 poems.txt，最后磁盘 ---
    resolved_grade = ""
    if grade:
        resolved_grade, sources["grade"] = grade.strip(), "命令行 --grade"
    else:
        for lv, nm in _index_entries():
            if nm == poem:
                resolved_grade, sources["grade"] = lv, "poems.json 索引"
                break
        if not resolved_grade and poem in _poems_txt_map():
            row = _poems_txt_map()[poem]
            if row[1]:
                resolved_grade, sources["grade"] = row[1], "poems.txt"
        if not resolved_grade:
            lv = pipeline._level_of_poem(poem)
            if lv:
                resolved_grade, sources["grade"] = lv, "磁盘目录"

    if not resolved_grade:
        known = "、".join(pipeline.GRADE_ORDER)
        raise ValueError(
            f"无法确定《{poem}》的年级。请用 --grade 指定（可选：{known}）"
        )

    if resolved_grade not in pipeline.GRADE_ORDER:
        known = "、".join(lv for lv in pipeline.GRADE_ORDER if lv != "未分类")
        raise ValueError(f"年级「{resolved_grade}」不认识。可选：{known}")

    # --- 朝代 / 作者：命令行 -> 磁盘 poem.json -> poems.txt ---
    resolved_dynasty = (dynasty or "").strip()
    resolved_author = (author or "").strip()
    if resolved_dynasty:
        sources["dynasty"] = "命令行"
    if resolved_author:
        sources["author"] = "命令行"

    if not (resolved_dynasty and resolved_author):
        disk = _read_disk_poem(resolved_grade, poem) or {}
        arr = disk.get("author")
        if isinstance(arr, list) and len(arr) >= 2 and not (resolved_dynasty and resolved_author):
            if not resolved_dynasty and arr[0]:
                resolved_dynasty, sources["dynasty"] = str(arr[0]).strip(), "磁盘 poem.json"
            if not resolved_author and arr[1]:
                resolved_author, sources["author"] = str(arr[1]).strip(), "磁盘 poem.json"

    if not (resolved_dynasty and resolved_author) and poem in _poems_txt_map():
        row = _poems_txt_map()[poem]
        if not resolved_dynasty and row[3]:
            resolved_dynasty, sources["dynasty"] = row[3], "poems.txt"
        if not resolved_author and row[4]:
            resolved_author, sources["author"] = row[4], "poems.txt"

    if not resolved_author:
        sources["author"] = "未提供（AI 会按教材补）"
    if not resolved_dynasty:
        sources["dynasty"] = "未提供"

    if verbose:
        for key, label in (("grade", "年级"), ("dynasty", "朝代"), ("author", "作者")):
            value = {"grade": resolved_grade, "dynasty": resolved_dynasty, "author": resolved_author}[key]
            src = sources.get(key, "-")
            pipeline.log("信息", f"  {label}：{value or '（空）'}   ← {src}")

    return {
        "grade": resolved_grade,
        "dynasty": resolved_dynasty,
        "author": resolved_author,
        "sources": sources,
    }


# ============ 工作目录：磁盘 or 内存 ============

class Sandbox:
    """把生成结果写到临时目录，再决定是落盘还是只在内存里用。

    这样 --dry-run / 不落盘 都能完整跑一遍 AI 流程而不污染 js/data。
    """

    def __init__(self, grade: str, poem: str):
        self.grade = grade
        self.poem = poem
        self.root = PACKAGE_DIR / grade / poem
        self.data: dict[str, dict] = {}

    def write(self, filename: str, payload: dict) -> Path:
        self.root.mkdir(parents=True, exist_ok=True)
        path = self.root / filename
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        self.data[filename] = payload
        return path

    def read(self, filename: str) -> dict | None:
        if filename in self.data:
            return self.data[filename]
        path = self.root / filename
        if not path.is_file():
            return None
        return json.loads(path.read_text(encoding="utf-8"))

    def commit(self) -> Path:
        """把暂存的 json 合并进真实数据目录（只覆盖本脚本产出的两个文件）。"""
        target = pipeline.DATA_DIR / self.grade / self.poem
        target.mkdir(parents=True, exist_ok=True)
        for name, payload in self.data.items():
            (target / name).write_text(
                json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
            )
        return target

    def cleanup(self) -> None:
        import shutil
        shutil.rmtree(PACKAGE_DIR / self.grade, ignore_errors=True)


# ============ 各阶段（复用 main.py 的解析逻辑，但不读写 js/data）============

def build_poem_json(poem: str, meta: dict, sandbox: Sandbox) -> dict:
    """阶段一：调 AI 拿诗句 -> to_couplets -> poem.json 结构。"""
    template = pipeline.PROMPT_POEM_PATH.read_text(encoding="utf-8")
    prompt = template.replace("{{诗名}}", poem)

    if meta["dynasty"] or meta["author"]:
        hint = "，".join(x for x in (meta["dynasty"], meta["author"]) if x)
        prompt += (
            f"\n\n【补充信息】这首诗是 {hint} 的作品，"
            f"请以此为准确认诗文版本，不要换用同名的其它诗。"
        )

    pipeline.log("信息", f"阶段一：正在生成《{poem}》的诗句...")
    raw = pipeline.call_deepseek(prompt)
    pipeline.print_ai_response(poem, raw)

    text = pipeline.extract_text(raw)
    if not text:
        raise RuntimeError("AI 返回为空")

    couplets = pipeline.to_couplets(text)
    if not couplets:
        raise RuntimeError(f"分联结果为空，AI 原文：{raw[:200]}")

    existing = _read_disk_poem(meta["grade"], poem) or {}
    poem_id = existing.get("id") or (
        "poem_" + pipeline.hashlib.md5(f'{meta["grade"]}/{poem}'.encode("utf-8")).hexdigest()[:16]
    )
    payload = {
        "id": poem_id,
        "title": poem,
        "author": [meta["dynasty"], meta["author"]],
        "couplets": couplets,
    }
    total = sum(len(c) for c in couplets)
    pipeline.log("成功", f"诗句：{len(couplets)} 联，{total} 句")
    return payload


def build_exercise_json(poem: str, poem_payload: dict, sandbox: Sandbox) -> dict:
    """阶段二：基于诗句调 AI 生成题库。"""
    template = pipeline.PROMPT_EXERCISE_PATH.read_text(encoding="utf-8")
    couplets = poem_payload["couplets"]
    plain = [[pipeline.strip_all_punct(line) for line in c] for c in couplets]
    lines = [line for pair in plain for line in pair]

    prompt = template.replace("{{诗名}}", poem)
    prompt = prompt.replace("{{诗句}}", json.dumps(lines, ensure_ascii=False))
    prompt = prompt.replace("{{诗联}}", json.dumps(plain, ensure_ascii=False))
    prompt = prompt.replace("{{联数}}", str(len(couplets)))
    prompt = prompt.replace("{{句数}}", str(len(lines)))

    pipeline.log("信息", f"阶段二：正在为《{poem}》生成题库...")
    raw = pipeline.call_deepseek(prompt)
    pipeline.print_ai_response(poem, raw)

    cleaned = re.sub(r"^```(?:json)?\s*", "", raw.strip())
    cleaned = re.sub(r"\s*```$", "", cleaned).strip()

    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        data = _repair_json(cleaned)
    if not data:
        raise RuntimeError("题库 JSON 解析失败")
    if not isinstance(data, dict) or "sections" not in data:
        raise RuntimeError("题库缺少 sections 字段")
    return data


def _repair_json(text: str) -> dict | None:
    """AI 偶尔输出被截断的 JSON：补上未闭合的字符串 / 括号再试一次。"""
    text = text.rstrip()
    stack, in_str, esc = [], False, False
    for ch in text:
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch in "{[":
            stack.append(ch)
        elif ch in "}]":
            if stack and ((ch == "}" and stack[-1] == "{") or (ch == "]" and stack[-1] == "[")):
                stack.pop()
    if in_str:
        text += '"'
    for ch in reversed(stack):
        text += "}" if ch == "{" else "]"
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


# ============ 索引 ============

def update_index(grade: str, poem: str) -> None:
    """只往 poems.json 里加/更新这一首，其余条目原样保留。"""
    existing: dict[str, dict[str, dict]] = {}
    if pipeline.INDEX_FILE.is_file():
        try:
            for group in json.loads(pipeline.INDEX_FILE.read_text(encoding="utf-8")):
                for entry in group.get("poem") or []:
                    existing.setdefault(group["level"], {})[entry["name"]] = entry
        except Exception as e:  # noqa: BLE001
            pipeline.log("警告", f"旧索引读取失败，将重建：{e}")

    merged = {lv: dict(names) for lv, names in existing.items()}
    moved = [lv for lv, names in merged.items() if poem in names and lv != grade]
    for lv in moved:
        del merged[lv][poem]
        if not merged[lv]:
            del merged[lv]

    poem_type = pipeline._guess_poem_type(pipeline.DATA_DIR / grade / poem)
    merged.setdefault(grade, {})[poem] = {"name": poem, "type": poem_type}

    result = {}
    for lv in sorted(merged, key=lambda g: (pipeline.GRADE_ORDER.get(g, 50), g)):
        uniq = [{"name": n, "type": merged[lv][n].get("type", "诗词")} for n in sorted(merged[lv])]
        if uniq:
            result[lv] = uniq

    payload = [{"level": lv, "poem": ps} for lv, ps in result.items()]
    pipeline.INDEX_FILE.parent.mkdir(parents=True, exist_ok=True)
    pipeline.INDEX_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total = sum(len(v) for v in result.values())
    pipeline.log("成功", f"已更新索引：{grade}/{poem}（{poem_type}），共 {len(payload)} 个年级、{total} 篇")


def print_list() -> None:
    poems = sorted(
        pipeline.list_poem_directories(),
        key=lambda item: (pipeline.GRADE_ORDER.get(item[0], 50), item[0], item[1]),
    )
    if not poems:
        print("js/data 下还没有齐备的诗（需要 poem.json + exercise.json）。")
        return
    indexed = _indexed()
    print(f"磁盘上共 {len(poems)} 首诗：\n")
    grade = None
    for level, name in poems:
        if level != grade:
            grade = level
            print(f"  {level}")
        mark = "✓" if (level, name) in indexed else " "
        print(f"    [{mark}] {name}")
    print("\n  [✓] = 已收录在 poems.json 索引里")


# ============ 入口 ============

def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description="生成单首诗的题库：输入诗名（年级/作者可选），不依赖 poems.txt",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument("poem", nargs="?", help="诗名，例如 静夜思")
    parser.add_argument("--grade", metavar="年级", help="年级，例如 一年级；省略则从索引/磁盘查找")
    parser.add_argument("--dynasty", metavar="朝代", help="朝代，例如 唐；省略则从 poem.json/poems.txt 查找")
    parser.add_argument("--author", metavar="作者", help='作者，例如 李白；可写成 "唐·李白" 一起给')
    parser.add_argument("--list", action="store_true", help="列出磁盘上所有齐备的诗后退出")
    parser.add_argument("--audio", action="store_true", help="生成逐句朗读音频（默认跳过）")
    parser.add_argument("--audio-force", action="store_true", help="逐句音频全部重新合成（隐含 --audio）")
    parser.add_argument("--reuse-poem", action="store_true",
                        help="跳过阶段一，直接用磁盘上现有的 poem.json（只重做题库）")
    parser.add_argument("--no-commit", action="store_true",
                        help="不写入 js/data，产物只留在 scripts/data_generation/package/ 下供检查")
    parser.add_argument("--dry-run", action="store_true",
                        help="只解析并打印参数，不调用 AI、不写任何文件")
    args = parser.parse_args(argv)

    if args.list or not args.poem:
        print_list()
        return 0 if args.list else 2

    poem = args.poem.strip()
    if not poem:
        pipeline.log("错误", "诗名不能为空。")
        return 2

    pipeline.log("信息", f"目标：《{poem}》")
    try:
        meta = resolve_meta(poem, args.grade, args.dynasty, args.author)
    except ValueError as e:
        pipeline.log("错误", str(e))
        return 1

    grade = meta["grade"]
    poem_dir = pipeline.DATA_DIR / grade / poem
    disk_poem = _read_disk_poem(grade, poem)
    reuse = args.reuse_poem or (disk_poem is not None and args.reuse_poem)

    pipeline.log("信息", f"  目录         {poem_dir}")
    pipeline.log("信息", f"  poem.json    {'有（--reuse-poem 复用）' if reuse else ('有 —— 会重新生成' if disk_poem else '无 —— 会生成')}")
    pipeline.log("信息", f"  索引         {'已收录' if (grade, poem) in _indexed() else '未收录 —— 本次会加进去'}")
    pipeline.log("信息", f"  音频         {'生成' if (args.audio or args.audio_force) else '跳过'}")
    pipeline.log("信息", f"  落盘         {'否（--no-commit）' if args.no_commit else '是'}")

    if args.dry_run:
        pipeline.log("信息", "--dry-run：只做检查，未调用 AI、未写任何文件。")
        return 0

    if not os.environ.get("DEEPSEEK_API_KEY") or os.environ.get("DEEPSEEK_API_KEY") == "placeholder-for-import":
        pipeline.log("错误", "未设置 DEEPSEEK_API_KEY，无法调用 AI 生成诗句/题库。")
        return 1

    start = time.time()
    sandbox = Sandbox(grade, poem)
    try:
        # 阶段一：诗句
        if reuse:
            poem_payload = disk_poem
            pipeline.log("信息", "阶段一：按 --reuse-poem 复用磁盘上的 poem.json。")
        else:
            poem_payload = build_poem_json(poem, meta, sandbox)
            sandbox.write("poem.json", poem_payload)
            time.sleep(1.5)

        # 阶段二：题库
        exercise_payload = build_exercise_json(poem, poem_payload, sandbox)
        sandbox.write("exercise.json", exercise_payload)

        # 阶段三：落盘 + 索引
        if args.no_commit:
            pipeline.log("信息", f"阶段三：--no-commit，产物留在 {sandbox.root}")
        else:
            target = sandbox.commit()
            pipeline.log("成功", f"已写入 {target}/poem.json、exercise.json")
            update_index(grade, poem)

        # 阶段四：音频（需要磁盘文件，--no-commit 时自动跳过）
        audio_ok, audio_fail = 0, []
        if args.audio or args.audio_force:
            if args.no_commit:
                pipeline.log("警告", "阶段四：--no-commit 时音频需要磁盘文件，已跳过。")
            else:
                audio_ok, audio_fail = pipeline.generate_audio(
                    force=args.audio_force, only=[(grade, poem)]
                )
        else:
            pipeline.log("信息", "阶段四：已跳过逐句音频（需要时加 --audio）。")

        elapsed = time.time() - start
        lines = sum(len(c) for c in poem_payload.get("couplets") or [])
        pipeline.log("总完成", f"耗时 {elapsed:.1f} 秒。《{poem}》（{grade}）"
                               f"诗句 {len(poem_payload.get('couplets') or [])} 联 / {lines} 句 | "
                               f"Audio {audio_ok} 句")
        if audio_fail:
            pipeline.log("列表", f"音频失败：{'、'.join(audio_fail)}")
            return 1
        return 0
    except Exception as e:  # noqa: BLE001 单首诗失败不该吐栈
        pipeline.log("错误", f"《{poem}》生成失败：{e}")
        return 1
    finally:
        if not args.no_commit:
            sandbox.cleanup()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
