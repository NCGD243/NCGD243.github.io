#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""合并多段文本，并保证结果里每个字只出现一次。

直接用 python "scripts/helper programs/merge_characters.py" 运行，不带任何命令行参数：
脚本会请你逐行粘贴文本，空行结束，然后把去重后的结果打印出来。
重复的字只保留首次出现的位置；空格、标点、换行都会清除。

用法：
    python "scripts/helper programs/merge_characters.py"
"""

from __future__ import annotations

import sys
import unicodedata
from collections import Counter


def is_han(character: str) -> bool:
    """只保留汉字（基本区、扩展 A、兼容汉字、扩展 B）。"""
    name = unicodedata.name(character, "")
    if name.startswith("CJK UNIFIED IDEOGRAPH"):
        return True
    if name.startswith("CJK COMPATIBILITY IDEOGRAPH"):
        return True
    return (
        "\u3400" <= character <= "\u4dbf"             # 扩展 A
        or "\u4e00" <= character <= "\u9fff"          # 基本区
        or "\uf900" <= character <= "\ufaff"          # 兼容汉字
        or "\U00020000" <= character <= "\U0002a6df"  # 扩展 B
    )


def merge(texts: list[str]) -> tuple[str, list[tuple[str, int]]]:
    """按出现顺序去重合并，返回 (结果, 被丢弃的重复字统计)。"""
    seen: set[str] = set()
    result: list[str] = []
    duplicates: Counter[str] = Counter()
    order: list[str] = []

    for text in texts:
        for character in text:
            if not is_han(character):
                continue
            if character in seen:
                if duplicates[character] == 0:
                    order.append(character)
                duplicates[character] += 1
                continue
            seen.add(character)
            result.append(character)

    return "".join(result), [(character, duplicates[character]) for character in order]


def read_interactive() -> list[str]:
    """逐行读取，遇到空行结束。"""
    print("请粘贴要合并的文本，每段一行；直接回车结束输入。")
    print("（Windows 终端可先用 Ctrl+Z 再回车强制结束）")
    lines: list[str] = []
    while True:
        try:
            line = input()
        except EOFError:
            break
        if line.strip() == "":
            break
        lines.append(line)
    return lines


def main() -> int:
    texts = read_interactive()
    if not any(text.strip() for text in texts):
        print("没有读取到任何文本。")
        return 1

    merged, duplicates = merge(texts)

    print()
    print(merged)

    if duplicates:
        print(f"[已去掉重复字 {sum(n for _, n in duplicates)} 个，涉及 {len(duplicates)} 个字]")
    print(f"[共 {len(merged)} 个字]")
    return 0


if __name__ == "__main__":
    if len(sys.argv) > 1:
        print("这个脚本不接受命令行参数，请直接运行后粘贴文本：")
        print('    python "scripts/helper programs/merge_characters.py"')
        sys.exit(2)
    sys.exit(main())
