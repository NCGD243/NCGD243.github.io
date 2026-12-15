#!/usr/bin/env python
"""只根据本地 js/data 磁盘内容生成/更新 poems.json 索引，不生成诗句、题库或音频。

用法：
  python scripts/data_generation/generate_index.py              # 扫描本地磁盘，全量重建
  python scripts/data_generation/generate_index.py 静夜思       # 只增量更新一首
  python scripts/data_generation/generate_index.py 静夜思 --grade 一年级
  python scripts/data_generation/generate_index.py --all        # 明确全量重建
"""
import argparse
import importlib.util
import json
import os
import sys
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent


def load_pipeline():
    if not os.environ.get("DEEPSEEK_API_KEY"):
        os.environ.setdefault("DEEPSEEK_API_KEY", "placeholder-for-import")
    spec = importlib.util.spec_from_file_location("index_pipeline", SCRIPTS_DIR / "main.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["index_pipeline"] = module
    spec.loader.exec_module(module)
    return module


pipeline = load_pipeline()


def read_existing():
    existing = {}
    if pipeline.INDEX_FILE.is_file():
        try:
            for group in json.loads(pipeline.INDEX_FILE.read_text(encoding="utf-8")):
                level = group.get("level")
                if not level:
                    continue
                for entry in group.get("poem") or []:
                    if entry.get("name"):
                        existing.setdefault(level, {})[entry["name"]] = entry
        except Exception as exc:
            pipeline.log("警告", f"旧索引读取失败：{exc}")
    return existing


def guess_type_from_disk(poem_dir: Path) -> str:
    """仅根据本地 poem.json 的诗句长度判断诗词/古文。"""
    try:
        data = json.loads((poem_dir / "poem.json").read_text(encoding="utf-8"))
        lengths = [
            len(pipeline.strip_all_punct(line))
            for couplet in (data.get("couplets") or [])
            if isinstance(couplet, list)
            for line in couplet
        ]
        if lengths and sum(lengths) / len(lengths) > 10:
            return "古文"
    except Exception:
        pass
    return "诗词"


def disk_targets():
    """只收录同时具备 poem.json 和 exercise.json 的本地目录。"""
    targets = {}
    if not pipeline.DATA_DIR.is_dir():
        return targets
    for level_dir in sorted(pipeline.DATA_DIR.iterdir(), key=lambda p: p.name):
        if not level_dir.is_dir() or level_dir.name == "src":
            continue
        for poem_dir in sorted(level_dir.iterdir(), key=lambda p: p.name):
            if (poem_dir / "poem.json").is_file() and (poem_dir / "exercise.json").is_file():
                poem_type = guess_type_from_disk(poem_dir)
                targets.setdefault(level_dir.name, {})[poem_dir.name] = {
                    "name": poem_dir.name,
                    "type": poem_type,
                }
    return targets


def write_payload(merged):
    payload = []
    for level in sorted(merged, key=lambda g: (pipeline.GRADE_ORDER.get(g, 50), g)):
        poems = [{"name": name, "type": merged[level][name].get("type", "诗词")}
                 for name in sorted(merged[level])]
        if poems:
            payload.append({"level": level, "poem": poems})

    pipeline.INDEX_FILE.parent.mkdir(parents=True, exist_ok=True)
    pipeline.INDEX_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return payload


def rebuild_all():
    existing = read_existing()
    merged = disk_targets()
    payload = write_payload(merged)
    total = sum(len(group["poem"]) for group in payload)
    old_total = sum(len(names) for names in existing.values())
    pipeline.log("成功", f"已按本地磁盘全量重建索引 {pipeline.INDEX_FILE}")
    pipeline.log("完成", f"共收录 {len(payload)} 个年级、{total} 篇（改动前 {old_total} 篇）")


def update_one(poem: str, grade: str | None):
    level = grade or pipeline._level_of_poem(poem)
    if not level:
        raise ValueError(f"找不到《{poem}》；请用 --grade 指定年级")

    poem_dir = pipeline.DATA_DIR / level / poem
    if not (poem_dir / "poem.json").is_file() or not (poem_dir / "exercise.json").is_file():
        raise ValueError(f"找不到《{poem}》齐备的数据：需要 poem.json 和 exercise.json")

    existing = read_existing()
    merged = {lv: dict(names) for lv, names in existing.items()}

    for lv in [lv for lv, names in merged.items() if poem in names and lv != level]:
        del merged[lv][poem]
        if not merged[lv]:
            del merged[lv]

    is_new = poem not in merged.get(level, {})
    merged.setdefault(level, {})[poem] = {
        "name": poem,
        "type": guess_type_from_disk(poem_dir),
    }

    before = sum(len(names) for names in existing.values())
    payload = write_payload(merged)
    total = sum(len(group["poem"]) for group in payload)
    pipeline.log("成功", f"已{'新增' if is_new else '更新'}索引：{level}/{poem}")
    pipeline.log("完成", f"索引共 {len(payload)} 个年级、{total} 篇（改动前 {before} 篇）")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="只根据本地磁盘生成或更新 poems.json 索引")
    parser.add_argument("poem", nargs="?", help="只更新这一首；省略时按本地磁盘全量重建")
    parser.add_argument("--grade", metavar="年级", help="指定诗所在年级，例如 一年级")
    parser.add_argument("--all", action="store_true", help="按本地磁盘全量重建")
    parser.add_argument("--dry-run", action="store_true", help="只检查磁盘目标，不写索引")
    args = parser.parse_args(argv)

    if args.all or not args.poem:
        targets = disk_targets()
        count = sum(len(names) for names in targets.values())
        if args.dry_run:
            pipeline.log("信息", f"--dry-run：将按本地磁盘重建，共 {count} 篇；未写文件")
            return 0
        rebuild_all()
        return 0

    poem = args.poem.strip()
    if not poem:
        pipeline.log("错误", "诗名不能为空")
        return 2

    try:
        level = args.grade or pipeline._level_of_poem(poem)
        if not level:
            raise ValueError(f"找不到《{poem}》；请用 --grade 指定年级")
        poem_dir = pipeline.DATA_DIR / level / poem
        if not (poem_dir / "poem.json").is_file() or not (poem_dir / "exercise.json").is_file():
            raise ValueError(f"找不到《{poem}》齐备的数据：需要 poem.json 和 exercise.json")
        pipeline.log("信息", f"目标：{level}/{poem}")
        if args.dry_run:
            pipeline.log("信息", "--dry-run：未写入索引")
            return 0
        update_one(poem, level)
        return 0
    except Exception as exc:
        pipeline.log("错误", str(exc))
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
