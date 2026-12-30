#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成「拼音首字母 -> 汉字列表」数据（initials_by_letter.json）。

数据来源（两个输入文件都只读，绝不改动）：
  - 诗歌的字：从题库 js/data/**/exercise.json 的 pinyinInfo.pinyin 读取诗中实际读音
    （多音字按诗中的上下文读音归类，如「乐」在诗中读 lè 就只在 "l" 下）；
  - 非诗歌的字（字库干扰项）：从 js/data/src/characterinfo/pinyin.json 读取。

输出格式（默认 js/data/src/characterinfo/initials_by_letter.json）：
    {"a": ["爱", "暗", ...], "b": [...], ..., "y": ["叶", "一", ...], ...}

用法：
    python "scripts/helper programs/pinyin_to_letters.py"
    python "scripts/helper programs/pinyin_to_letters.py" --pinyin 路径/pinyin.json --exercises-dir 路径/js/data --output 路径/out.json
"""

from __future__ import annotations

import argparse
import json
import unicodedata
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_PINYIN = ROOT / "js/data/src/characterinfo/pinyin.json"
DEFAULT_EXERCISES_DIR = ROOT / "js/data"
DEFAULT_OUTPUT = ROOT / "js/data/src/characterinfo/initials_by_letter.json"


def is_han(character: str) -> bool:
    return unicodedata.name(character, "").startswith("CJK UNIFIED IDEOGRAPH")


def strip_tones(text: str) -> str:
    """去掉声调符号，保留基础字母（如 "ài" -> "ai"、"èr" -> "er"）。"""
    return "".join(
        ch for ch in unicodedata.normalize("NFD", text)
        if unicodedata.category(ch) != "Mn"
    ).lower()


def plain_initial(syllable: str) -> str | None:
    """取带调拼音的首字母（去声调，转小写），非 a-z 返回 None。"""
    if not syllable:
        return None
    letter = strip_tones(syllable[0])[:1]
    return letter if "a" <= letter <= "z" else None


def load_poem_pinyin(exercises_dir: Path) -> dict[str, set[str]]:
    """从题库 exercise.json 中提取诗歌用字 -> 诗中读音集合。"""
    poem_pinyin: dict[str, set[str]] = defaultdict(set)
    for path in sorted(exercises_dir.rglob("exercise.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        for section in (data.get("sections") or {}).values():
            for lesson in section.get("lessons") or []:
                for question in lesson.get("questions") or []:
                    other = question.get("otherInfo") or {}
                    pinyin = (question.get("pinyinInfo") or {}).get("pinyin")
                    if not isinstance(pinyin, str):
                        continue
                    syllables = pinyin.strip().split()
                    if not syllables:
                        continue

                    # 跟读题：line 与 pinyin 逐字对齐
                    line = other.get("line")
                    if isinstance(line, str):
                        chars = [ch for ch in line if is_han(ch)]
                        if len(chars) == len(syllables):
                            for ch, syllable in zip(chars, syllables):
                                poem_pinyin[ch].add(syllable)

                    # 默写题：单音节拼音对应 content 中 "__" 处的那个字
                    answer = other.get("answer")
                    content = other.get("content") or ""
                    if question.get("type") == "spell" and isinstance(answer, str) and len(syllables) == 1:
                        chars = [ch for ch in answer if is_han(ch)]
                        if "__" in content:
                            prefix = content.split("__", 1)[0]
                            index = len([ch for ch in prefix if is_han(ch)])
                            if index < len(chars):
                                poem_pinyin[chars[index]].add(syllables[0])
                        elif len(chars) == 1:
                            poem_pinyin[chars[0]].add(syllables[0])
    return poem_pinyin


def convert(pinyin_map: dict[str, list[str]], poem_pinyin: dict[str, set[str]]) -> dict[str, list[str]]:
    """诗歌字取题库读音，非诗歌字取 pinyin.json 读音，生成 字母 -> 汉字列表。"""
    readings: dict[str, list[str]] = {}
    for character, syllables in pinyin_map.items():
        if isinstance(syllables, list):
            readings[character] = [s for s in syllables if isinstance(s, str)]
    # 诗歌字以题库中的实际读音为准，覆盖 pinyin.json 的通用读音
    for character, syllables in poem_pinyin.items():
        readings[character] = sorted(syllables)

    grouped: dict[str, set[str]] = {}
    primary_pinyin: dict[str, str] = {}
    for character, syllables in readings.items():
        for syllable in syllables:
            letter = plain_initial(syllable)
            if letter is None:
                continue
            grouped.setdefault(letter, set()).add(character)
            primary_pinyin.setdefault(character, strip_tones(syllable))

    def sort_key(character: str) -> tuple[str, str]:
        return (primary_pinyin[character], character)

    return {
        letter: sorted(grouped[letter], key=sort_key)
        for letter in sorted(grouped)
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="由 pinyin.json + 题库生成「拼音首字母 -> 汉字列表」")
    parser.add_argument("--pinyin", type=Path, default=DEFAULT_PINYIN, help="非诗歌字拼音表（只读）")
    parser.add_argument("--exercises-dir", type=Path, default=DEFAULT_EXERCISES_DIR, help="题库 js/data 目录（只读）")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="输出 JSON 路径")
    args = parser.parse_args()

    with args.pinyin.open(encoding="utf-8") as file:
        pinyin_map = json.load(file)
    if not isinstance(pinyin_map, dict):
        raise ValueError(f"pinyin.json 顶层必须是对象：{args.pinyin}")

    poem_pinyin = load_poem_pinyin(args.exercises_dir)
    result = convert(pinyin_map, poem_pinyin)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8", newline="\n") as file:
        json.dump(result, file, ensure_ascii=False, indent=2)
        file.write("\n")

    total = sum(len(chars) for chars in result.values())
    print(f"已从 {args.pinyin}（非诗歌字）和 {args.exercises_dir}（诗歌字）生成 {args.output}")
    print(f"诗歌字 {len(poem_pinyin)} 个、非诗歌字 {len(pinyin_map)} 个；共 {len(result)} 个字母、{total} 条对应关系")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
