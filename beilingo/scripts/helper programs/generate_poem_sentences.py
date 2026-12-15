import importlib.util
import json
import os
import re
import sys
from pathlib import Path


SCRIPTS_DIR = Path(__file__).resolve().parent
DATA_GENERATION_DIR = SCRIPTS_DIR.parent / "data_generation"
DATA_CONFIG_DIR = SCRIPTS_DIR.parent / "data"
API_KEY = os.environ.get("DEEPSEEK_API_KEY")


def load_pipeline():
    if not API_KEY:
        raise RuntimeError("请先设置环境变量 DEEPSEEK_API_KEY。")

    spec = importlib.util.spec_from_file_location("poem_pipeline", DATA_GENERATION_DIR / "main.py")
    if spec is None or spec.loader is None:
        raise RuntimeError("无法加载 scripts/data_generation/main.py")

    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def extract_text(raw: str) -> str:
    text = re.sub(r"^```(?:json)?\s*", "", raw.strip())
    text = re.sub(r"\s*```$", "", text).strip()
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return text

    if isinstance(parsed, str):
        return parsed.strip()
    if isinstance(parsed, list):
        return "".join(str(part) for part in parsed)
    if isinstance(parsed, dict):
        for key in ("text", "content", "poem", "lines"):
            value = parsed.get(key)
            if isinstance(value, (str, list)):
                return value if isinstance(value, str) else "".join(map(str, value))
    return text


def generate_poem_sentences(poem_name: str) -> list[list[str]]:
    pipeline = load_pipeline()
    template = (DATA_CONFIG_DIR / "generate_poem_command.txt").read_text(encoding="utf-8")
    raw = pipeline.call_deepseek(template.replace("{{诗名}}", poem_name))
    couplets = pipeline.to_couplets(extract_text(raw))
    if not couplets:
        raise RuntimeError(f"未能解析《{poem_name}》的诗句。")
    return couplets


def main() -> None:
    poem_name = input("请输入诗名：").strip()
    if not poem_name:
        raise SystemExit("诗名不能为空。")

    try:
        couplets = generate_poem_sentences(poem_name)
    except Exception as error:
        raise SystemExit(f"生成失败：{error}") from error

    print(json.dumps(couplets, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
