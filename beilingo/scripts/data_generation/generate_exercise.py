#!/usr/bin/env python
"""只生成 exercise.json，不生成 poem.json、poems.json 或朗读音频。

用法：
  python scripts/data_generation/generate_exercise.py 静夜思
  python scripts/data_generation/generate_exercise.py 静夜思 --grade 一年级
  python scripts/data_generation/generate_exercise.py  # 扫描所有已有 poem.json
  python scripts/data_generation/generate_exercise.py 静夜思 --dry-run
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


def load_pipeline():
    if not os.environ.get("DEEPSEEK_API_KEY"):
        os.environ.setdefault("DEEPSEEK_API_KEY", "placeholder-for-import")
    spec = importlib.util.spec_from_file_location("exercise_pipeline", SCRIPTS_DIR / "main.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["exercise_pipeline"] = module
    spec.loader.exec_module(module)
    return module


pipeline = load_pipeline()


def repair_json(text: str):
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


def discover_targets(poem: str | None, grade: str | None):
    if poem:
        level = grade or pipeline._level_of_poem(poem)
        if not level:
            raise ValueError(f"找不到《{poem}》；请用 --grade 指定年级")
        return [(level, poem)]

    targets = []
    for level_dir in sorted(pipeline.DATA_DIR.iterdir(), key=lambda p: (pipeline.GRADE_ORDER.get(p.name, 50), p.name)):
        if not level_dir.is_dir() or level_dir.name == "src":
            continue
        for poem_dir in sorted(level_dir.iterdir(), key=lambda p: p.name):
            if poem_dir.is_dir() and (poem_dir / "poem.json").is_file():
                targets.append((level_dir.name, poem_dir.name))
    return targets


def generate_one(level: str, poem: str):
    poem_path = pipeline.DATA_DIR / level / poem / "poem.json"
    exercise_path = poem_path.with_name("exercise.json")
    if not poem_path.is_file():
        raise FileNotFoundError(f"缺少 {poem_path}")

    poem_data = json.loads(poem_path.read_text(encoding="utf-8"))
    couplets = poem_data.get("couplets") or []
    if not couplets:
        raise ValueError("poem.json 中没有 couplets")

    line_count = sum(len(pair) for pair in couplets)
    if line_count > pipeline.LONG_POEM_LINE_LIMIT:
        if not pipeline._ask_manual_long_poem(poem, level, line_count, "题库"):
            pipeline.log("警告", f"《{poem}》已跳过，请手动编写 {exercise_path}")
            return False

    plain_couplets = [[pipeline.strip_all_punct(line) for line in pair] for pair in couplets]
    lines = [line for pair in plain_couplets for line in pair]
    template = pipeline.PROMPT_EXERCISE_PATH.read_text(encoding="utf-8")
    prompt = template.replace("{{诗名}}", poem)
    prompt = prompt.replace("{{诗句}}", json.dumps(lines, ensure_ascii=False))
    prompt = prompt.replace("{{诗联}}", json.dumps(plain_couplets, ensure_ascii=False))
    prompt = prompt.replace("{{联数}}", str(len(couplets)))
    prompt = prompt.replace("{{句数}}", str(len(lines)))

    raw = pipeline.call_deepseek(prompt)
    pipeline.print_ai_response(poem, raw)
    cleaned = re.sub(r"^```(?:json)?\s*", "", raw.strip())
    cleaned = re.sub(r"\s*```$", "", cleaned).strip()
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        data = repair_json(cleaned)
    if not isinstance(data, dict) or "sections" not in data:
        debug = Path(f"debug_exercise_{poem}.txt")
        debug.write_text(raw, encoding="utf-8")
        raise ValueError(f"题库 JSON 缺少 sections，原始回复已保存到 {debug}")

    exercise_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    pipeline.log("成功", f"已写入 {exercise_path}")
    return True


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="单独生成 exercise.json（只处理题库，不碰诗句和索引）")
    parser.add_argument("poem", nargs="?", help="诗名；省略时扫描全部已有 poem.json")
    parser.add_argument("--grade", metavar="年级", help="指定年级，例如 一年级")
    parser.add_argument("--dry-run", action="store_true", help="只检查目标，不调用 AI、不写文件")
    args = parser.parse_args(argv)

    try:
        targets = discover_targets(args.poem.strip() if args.poem else None, args.grade)
    except ValueError as exc:
        pipeline.log("错误", str(exc))
        return 1

    if not targets:
        pipeline.log("信息", "没有找到任何已有 poem.json 的诗。")
        return 0

    pipeline.log("信息", "目标：" + "、".join(f"{level}/{poem}" for level, poem in targets))
    if args.dry_run:
        pipeline.log("信息", "--dry-run：未调用 AI、未写入文件。")
        return 0

    real_key = os.environ.get("DEEPSEEK_API_KEY")
    if not real_key or real_key == "placeholder-for-import":
        pipeline.log("错误", "未设置 DEEPSEEK_API_KEY，无法生成 exercise.json")
        return 1

    ok, failed = 0, []
    for index, (level, poem) in enumerate(targets, start=1):
        pipeline.log("信息", f"[{index}/{len(targets)}] 正在为《{poem}》生成题库...")
        try:
            if generate_one(level, poem):
                ok += 1
            else:
                failed.append(poem)
        except Exception as exc:
            pipeline.log("错误", f"《{poem}》生成失败：{exc}")
            failed.append(poem)
        if index < len(targets):
            time.sleep(1.5)

    pipeline.log("完成", f"exercise.json 成功 {ok} 首，失败 {len(failed)} 首")
    if failed:
        pipeline.log("列表", "失败诗目：" + "、".join(failed))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
