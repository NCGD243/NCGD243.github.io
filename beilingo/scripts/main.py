import asyncio
import json
import os
import re
import sys
import time
import unicodedata
from datetime import datetime
from pathlib import Path
import requests

# ============ 全局配置 ============
API_KEY = os.environ.get("DEEPSEEK_API_KEY")
API_URL = "https://api.deepseek.com/v1/chat/completions"
MODEL = "deepseek-chat"
MAX_TOKEN_EXPONENT = 14

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = ROOT / "scripts"
DATA_DIR = ROOT / "js" / "data"
POEMS_TXT = SCRIPTS_DIR / "poems.txt"
PROMPT_POEM_PATH = SCRIPTS_DIR / "generate_poem_command.txt"
PROMPT_EXERCISE_PATH = SCRIPTS_DIR / "generate_exercises_command.txt"
INDEX_FILE = DATA_DIR / "poems.json"
AUDIO_DIR = DATA_DIR / "audio"  # 逐句朗读音频：audio/{诗名}/{序号}.mp3
LOG_FILE = ROOT / "log.txt" # 新增日志路径

# ============ 朗读音频配置 ============
# 朗读文本使用 s1 read 题的 pinyinInfo.pinyin（带声调），而不是汉字原文，
# 这样多音字（长、行、重、乐、为……）不会被 TTS 读错。
VOICE = "zh-CN-XiaoxiaoNeural"
AUDIO_RATE = "+0%"
AUDIO_SECTION_ID = "s1"
AUDIO_RETRIES = 3
AUDIO_RETRY_DELAY = 2.0

GRADE_ORDER = {
    "一年级": 1, "二年级": 2, "三年级": 3, "四年级": 4, "五年级": 5,
    "六年级": 6, "七年级": 7, "八年级": 8, "九年级": 9,
    "未分类": 99,
}

if not API_KEY:
    # 只有 AI 阶段（poem / exercise）需要 Key；--audio-only 不调用接口，允许没有 Key
    if "--audio-only" in sys.argv:
        API_KEY = ""
    else:
        sys.exit("错误：未设置环境变量 DEEPSEEK_API_KEY，请先 export DEEPSEEK_API_KEY=你的密钥")


# ============ 通用工具函数 ============
def log(level: str, message: str) -> None:
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] [{level}] {message}"

    # 1. 打印到终端
    print(line)

    # 2. 追加写入 log.txt
    try:
        LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception as e:
        print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] [警告] 写入 log.txt 失败: {e}")


def print_ai_response(poem: str, raw: str):
    """在终端漂亮地打印 AI 的原始回复（仅前 100 个字符）"""
    preview = raw.strip().replace("\n", " ").replace("\r", "")
    if len(preview) > 100:
        preview = preview[:100] + "..."
    print(f"\n[AI 预览] 《{poem}》 -> {preview}\n")


def to_couplets(text: str) -> list[list[str]]:
    """
    核心分联逻辑：
    1. 按非逗号标点（。！？；）切大段，每个大段即为一联。
    2. 大段内部按逗号切短句，有几句就保留几句，不再强行两两拆分。
    """
    text = re.sub(r"\s+", "", text)
    tokens = re.split(r"([。！？；!?;]+)", text)
    couplets = []

    for i in range(0, len(tokens), 2):
        content = tokens[i]
        if not content:
            continue
        lines = [l.strip() for l in re.split(r"[，,、]", content) if l.strip()]
        if not lines:
            continue
        couplets.append(lines)

    return couplets


def call_deepseek(prompt: str, max_retries: int = 5) -> str:
    headers = {"Authorization": f"Bearer {API_KEY}", "Content-Type": "application/json"}
    accumulated = ""
    messages = [{"role": "user", "content": prompt}]
    attempt = 0

    while attempt < max_retries:
        payload = {
            "model": MODEL,
            "messages": messages,
            "temperature": 0.1,
            "max_tokens": 2 ** MAX_TOKEN_EXPONENT,
        }
        resp = requests.post(API_URL, headers=headers, json=payload, timeout=180)
        resp.raise_for_status()

        declared = resp.headers.get("Content-Length")
        actual = len(resp.content)
        if declared is not None and int(declared) != actual:
            attempt += 1
            log("警告", f"响应体不完整，第 {attempt} 次重试 ...")
            time.sleep(1.5 * attempt)
            continue

        choice = resp.json()["choices"][0]
        finish_reason = choice.get("finish_reason")
        content = choice["message"]["content"]
        accumulated += content

        if finish_reason != "length":
            return accumulated

        attempt += 1
        log("警告", f"输出被截断，第 {attempt} 次续写 ...")
        messages = [
            {"role": "user", "content": prompt},
            {"role": "assistant", "content": accumulated},
            {"role": "user", "content": "你上一次的输出因为长度限制被截断了。请从截断处继续输出剩余的文本内容，不要重复任何已经输出过的内容，只输出剩余部分。"}
        ]

    raise RuntimeError(f"重试 {max_retries} 次后仍未获得完整响应。")


def extract_text(raw: str) -> str:
    """从 AI 响应中提取纯文本，清理可能存在的 markdown 或多余包裹。"""
    raw = raw.strip()
    text = re.sub(r"^```[a-zA-Z]*\s*", "", raw)
    text = re.sub(r"\s*```$", "", text)

    try:
        data = json.loads(text)
        if isinstance(data, str):
            return data.strip()
        if isinstance(data, list):
            return "".join(str(x) for x in data)
        if isinstance(data, dict):
            for k in ("text", "content", "poem", "lines"):
                if k in data and isinstance(data[k], (str, list)):
                    return "".join(str(x) for x in data[k])
    except json.JSONDecodeError:
        pass
    return text.strip()


def load_poems_txt(path: Path) -> list[tuple[str, str, str, str, str]]:
    """读取 poems.txt：返回 (诗名, 年级, 类型, 朝代, 作者)，兼容带 id 和不带 id 的格式"""
    items = []
    for lineno, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = [p.strip() for p in line.replace("，", ",").split(",")]

        # 兼容 6 列（带 id）或 5 列（不带 id）
        if len(parts) >= 6:
            name, grade, typ, _, dynasty, author = parts[:6]
        elif len(parts) >= 5:
            name, grade, typ, dynasty, author = parts[:5]
        else:
            name, grade, typ = (parts + [""] * 3)[:3]
            dynasty = author = ""

        if not name:
            continue
        items.append((name, grade, typ, dynasty, author))
    return items


# ============ 阶段一：生成 poem.json ============
def generate_poems():
    log("信息", "=" * 30 + " 阶段一：生成 poem.json " + "=" * 30)
    template = PROMPT_POEM_PATH.read_text(encoding="utf-8")
    poems = load_poems_txt(POEMS_TXT)

    ok, failed = 0, []

    for idx, (poem, grade, _, dynasty, author) in enumerate(poems, start=1):
        out_dir = DATA_DIR / grade / poem
        out_path = out_dir / "poem.json"

        log("信息", f"[{idx}/{len(poems)}] 正在生成《{poem}》的诗句...")
        prompt = template.replace("{{诗名}}", poem)

        try:
            raw = call_deepseek(prompt)
            print_ai_response(poem, raw)

            text = extract_text(raw)

            if not text:
                log("错误", f"AI 返回为空，原文件已保留，保存至 debug_poem_{poem}.txt")
                Path(f"debug_poem_{poem}.txt").write_text(raw, encoding="utf-8")
                failed.append(poem)
                continue

            couplets = to_couplets(text)

            if couplets:
                poem_data = {}
                if out_path.exists():
                    try:
                        existing_data = json.loads(out_path.read_text(encoding="utf-8"))
                        if isinstance(existing_data, dict):
                            poem_data = existing_data
                    except Exception:
                        pass

                poem_data["title"] = poem
                poem_data["author"] = [dynasty, author]
                poem_data["couplets"] = couplets

                out_dir.mkdir(parents=True, exist_ok=True)
                out_path.write_text(json.dumps(poem_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

                total_lines = sum(len(c) for c in couplets)
                log("成功", f"已更新 {out_path}（{len(couplets)} 联，{total_lines} 句）")
                ok += 1
            else:
                log("错误", f"分联结果为空，原文件已保留，保存至 debug_poem_{poem}.txt")
                Path(f"debug_poem_{poem}.txt").write_text(raw, encoding="utf-8")
                failed.append(poem)
        except Exception as e:
            log("错误", f"API 调用失败：{e}，原文件已保留")
            failed.append(poem)
        time.sleep(1.5)

    return ok, failed


# ============ 阶段二：基于 poem.json 生成 exercise.json ============
def generate_exercises():
    log("信息", "=" * 30 + " 阶段二：生成 exercise.json " + "=" * 30)
    template = PROMPT_EXERCISE_PATH.read_text(encoding="utf-8")
    poems = load_poems_txt(POEMS_TXT)

    ok, failed = 0, []

    for idx, (poem, grade, _, _, _) in enumerate(poems, start=1):
        poem_path = DATA_DIR / grade / poem / "poem.json"
        exercise_path = DATA_DIR / grade / poem / "exercise.json"

        if not poem_path.exists():
            log("警告", f"[{idx}/{len(poems)}] 《{poem}》的 poem.json 不存在，跳过")
            failed.append(poem)
            continue

        log("信息", f"[{idx}/{len(poems)}] 正在为《{poem}》生成题库...")
        try:
            poem_data = json.loads(poem_path.read_text(encoding="utf-8"))
            couplets = poem_data.get("couplets", [])
            lines = [line for pair in couplets for line in pair]

            prompt = template.replace("{{诗名}}", poem)
            prompt = prompt.replace("{{诗句}}", json.dumps(lines, ensure_ascii=False))
            prompt = prompt.replace("{{诗联}}", json.dumps(couplets, ensure_ascii=False))
            prompt = prompt.replace("{{联数}}", str(len(couplets)))
            prompt = prompt.replace("{{句数}}", str(len(lines)))

            raw = call_deepseek(prompt)
            print_ai_response(poem, raw)

            cleaned = re.sub(r"^```(?:json)?\s*", "", raw.strip())
            cleaned = re.sub(r"\s*```$", "", cleaned).strip()

            data = None
            try:
                data = json.loads(cleaned)
            except json.JSONDecodeError:
                text = cleaned.rstrip()
                stack, in_str, esc = [], False, False
                for ch in text:
                    if in_str:
                        if esc: esc = False
                        elif ch == "\\": esc = True
                        elif ch == '"': in_str = False
                    else:
                        if ch == '"': in_str = True
                        elif ch in "{[": stack.append(ch)
                        elif ch in "}]":
                            if stack and ((ch == "}" and stack[-1] == "{") or (ch == "]" and stack[-1] == "[")):
                                stack.pop()
                if in_str: text += '"'
                for ch in reversed(stack):
                    text += "}" if ch == "{" else "]"
                try:
                    data = json.loads(text)
                except json.JSONDecodeError:
                    pass

            if data and isinstance(data, dict) and "sections" in data:
                exercise_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                log("成功", f"已覆盖写入 {exercise_path}")
                ok += 1
            else:
                log("错误", f"JSON 解析失败或缺 sections，原文件已保留，保存至 debug_exercise_{poem}.txt")
                Path(f"debug_exercise_{poem}.txt").write_text(raw, encoding="utf-8")
                failed.append(poem)
        except Exception as e:
            log("错误", f"处理失败：{e}，原文件已保留")
            failed.append(poem)
        time.sleep(1.5)

    return ok, failed


# ============ 阶段三：生成索引 poems.json ============
def generate_index():
    log("信息", "=" * 30 + " 阶段三：生成索引 poems.json " + "=" * 30)
    groups = {}
    poems = load_poems_txt(POEMS_TXT)

    for name, grade, typ, _, _ in poems:
        norm_type = "古文" if any(k in typ for k in ("古文", "文言")) else "诗词"
        groups.setdefault(grade, []).append({"name": name, "type": norm_type})

    result = {}
    for grade in sorted(groups, key=lambda g: (GRADE_ORDER.get(g, 50), g)):
        seen = set()
        uniq = []
        for p in sorted(groups[grade], key=lambda x: x["name"]):
            if p["name"] not in seen:
                seen.add(p["name"])
                uniq.append(p)
        result[grade] = uniq

    payload = [{"level": g, "poem": p} for g, p in result.items()]
    INDEX_FILE.parent.mkdir(parents=True, exist_ok=True)
    INDEX_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    total = sum(len(v) for v in result.values())
    log("成功", f"已写入索引文件 {INDEX_FILE}")
    log("完成", f"共收录 {len(payload)} 个年级、{total} 篇。")


# ============ 阶段四：生成逐句朗读音频 ============
# 每首诗 s1 阶段的所有 read 题，按出现顺序编号 0..n-1，生成 audio/{诗名}/{序号}.mp3。
# 朗读文本取 pinyinInfo.pinyin（带声调），避免汉字多音字读错。
# 已存在的 mp3 跳过，可反复运行；失败重试 AUDIO_RETRIES 次。

def _clean_pinyin(pinyin: str) -> str:
    """把题库里的拼音整理成 TTS 可读的字符串，保留声调符号。"""
    text = unicodedata.normalize("NFC", pinyin)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _poem_lines(poem_path: Path) -> list[str]:
    """按朗读顺序（s1 的 read 题顺序）展开 poem.json 中的诗句。"""
    if not poem_path.exists():
        return []
    try:
        data = json.loads(poem_path.read_text(encoding="utf-8"))
    except Exception:
        return []
    return [line for couplet in data.get("couplets") or [] for line in couplet]


def _to_pinyin(line: str) -> str:
    """用 pypinyin 给整句注音（带声调），仅在题库缺少拼音时兜底。"""
    try:
        from pypinyin import lazy_pinyin, Style
    except ImportError:
        return ""
    return " ".join(lazy_pinyin(line, style=Style.TONE, errors=lambda x: list(x)))


def collect_audio_lines(exercise_path: Path, poem_path: Path | None = None) -> list[dict]:
    """
    按 s1 中 read 题的出现顺序返回待合成句子。
    朗读文本优先取 pinyinInfo.pinyin（带声调）；
    题库没给拼音时，按朗读序号回到 poem.json 取同一句，用 pypinyin 注音；
    再不行才退回汉字原文。
    """
    data = json.loads(exercise_path.read_text(encoding="utf-8"))
    section = (data.get("sections") or {}).get(AUDIO_SECTION_ID)
    if not isinstance(section, dict):
        return []

    poem_lines: list[str] | None = None
    items = []
    for lesson in section.get("lessons") or []:
        for question in lesson.get("questions") or []:
            if question.get("type") != "read":
                continue
            index = len(items)
            info = question.get("pinyinInfo") or {}
            pinyin = info.get("pinyin")
            line = (question.get("otherInfo") or {}).get("line")

            if isinstance(pinyin, str) and pinyin.strip():
                text, source = _clean_pinyin(pinyin), "题库拼音"
            else:
                if poem_lines is None:
                    poem_lines = _poem_lines(poem_path) if poem_path else []
                fallback_line = poem_lines[index] if index < len(poem_lines) else None
                text = _to_pinyin(fallback_line) if fallback_line else ""
                source = "pypinyin 补注音"
                if not text and isinstance(line, str) and line.strip():
                    text, source = line.strip(), "汉字原文（缺拼音）"
                elif not text:
                    source = "空"

            items.append({
                "index": index,
                "id": question.get("id"),
                "text": text,
                "source": source,
            })
    return items


def _audio_is_valid(path: Path) -> bool:
    """空文件视为未生成，避免中断后残留的 0 字节脏文件被当成已完成。"""
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


async def _synthesize_line(text: str, path: Path) -> None:
    import edge_tts  # 延迟导入：只在真正生成音频时才需要这个依赖

    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = path.with_suffix(".mp3.part")
    communicate = edge_tts.Communicate(text, VOICE, rate=AUDIO_RATE)
    try:
        await communicate.save(str(temp_path))
        if not temp_path.is_file() or temp_path.stat().st_size == 0:
            raise RuntimeError("edge-tts 返回了空音频")
        temp_path.replace(path)
    finally:
        if temp_path.exists():
            temp_path.unlink(missing_ok=True)


async def _synthesize_with_retry(text: str, path: Path, label: str) -> bool:
    for attempt in range(1, AUDIO_RETRIES + 1):
        try:
            await _synthesize_line(text, path)
            return True
        except Exception as e:  # noqa: BLE001 网络错误 / 服务端错误都要能重试
            if attempt >= AUDIO_RETRIES:
                log("错误", f"{label} 生成失败：{e}")
                return False
            log("警告", f"{label} 第 {attempt} 次重试：{e}")
            await asyncio.sleep(AUDIO_RETRY_DELAY * attempt)
    return False


def generate_audio(force: bool = False) -> tuple[int, list[str]]:
    """阶段四：为每首诗的 s1 read 题生成 mp3。返回 (成功句数, 失败诗名列表)。"""
    log("信息", "=" * 30 + " 阶段四：生成朗读音频 " + "=" * 30)

    try:
        import edge_tts  # noqa: F401
    except ImportError:
        log("警告", "未安装 edge-tts，已跳过音频生成。安装后重跑：pip install -r scripts/requirements.txt")
        return 0, []

    poems = load_poems_txt(POEMS_TXT)
    jobs: list[tuple[str, dict, Path]] = []
    failed_poems: list[str] = []

    for idx, (poem, grade, _, _, _) in enumerate(poems, start=1):
        exercise_path = DATA_DIR / grade / poem / "exercise.json"
        poem_path = DATA_DIR / grade / poem / "poem.json"
        if not exercise_path.exists():
            log("警告", f"[{idx}/{len(poems)}] 《{poem}》的 exercise.json 不存在，跳过音频")
            failed_poems.append(poem)
            continue
        try:
            lines = collect_audio_lines(exercise_path, poem_path)
        except Exception as e:
            log("错误", f"《{poem}》读取 exercise.json 失败，跳过音频：{e}")
            failed_poems.append(poem)
            continue
        if not lines:
            log("警告", f"《{poem}》的 {AUDIO_SECTION_ID} 中没有 read 题，跳过音频")
            continue
        log("信息", f"[{idx}/{len(poems)}] 《{poem}》共 {len(lines)} 句待检查")
        for item in lines:
            jobs.append((poem, item, AUDIO_DIR / poem / f"{item['index']}.mp3"))

    if not jobs:
        log("警告", "没有可生成的朗读句子。")
        return 0, failed_poems

    todo = [job for job in jobs if force or not _audio_is_valid(job[2])]
    skipped = len(jobs) - len(todo)
    log("信息", f"共 {len(jobs)} 句，已存在 {skipped} 个，待生成 {len(todo)} 个。"
               f"音色 {VOICE}，语速 {AUDIO_RATE}，朗读文本：拼音")

    if not todo:
        log("成功", "全部朗读音频都已生成，无需操作。")
        return 0, failed_poems

    async def run() -> tuple[int, list[str]]:
        ok = 0
        failed: list[str] = []
        for position, (poem, item, path) in enumerate(todo, start=1):
            label = f"[{position}/{len(todo)}] {poem}/{item['index']}.mp3"
            if not item["text"]:
                log("警告", f"{label} 没有可朗读文本，跳过")
                continue
            if item["source"] in ("汉字原文（缺拼音）",):
                log("警告", f"{label} 缺少拼音，退回汉字原文：{item['text']}")
            elif item["source"] == "pypinyin 补注音":
                log("警告", f"{label} 题库缺少拼音，已用 pypinyin 补注音：{item['text']}")
            if await _synthesize_with_retry(item["text"], path, label):
                log("信息", f"{label}  {item['text']}")
                ok += 1
            elif poem not in failed:
                failed.append(poem)
        return ok, failed

    ok, audio_failed = asyncio.run(run())
    for poem in audio_failed:
        if poem not in failed_poems:
            failed_poems.append(poem)
    log("完成", f"朗读音频：成功 {ok} 句，失败 {len(todo) - ok} 句。输出目录 {AUDIO_DIR}")
    return ok, failed_poems


# ============ 主控流水线 ============
def main(argv: list[str]) -> int:
    import argparse

    parser = argparse.ArgumentParser(
        description="背诗网站数据流水线：poem.json → exercise.json → poems.json → 朗读音频"
    )
    parser.add_argument("--skip-audio", action="store_true",
                        help="跳过阶段四（不生成朗读音频）")
    parser.add_argument("--audio-only", action="store_true",
                        help="只生成朗读音频，不调用 AI 接口")
    parser.add_argument("--force-audio", action="store_true",
                        help="已存在的 mp3 也重新生成（配合 --audio-only 可单独重做）")
    args = parser.parse_args(argv)

    start_time = time.time()

    if args.audio_only:
        a_ok, a_fail = generate_audio(force=args.force_audio)
        elapsed = time.time() - start_time
        log("总完成", f"耗时 {elapsed:.1f} 秒。Audio: 成功 {a_ok} 句 失败 {len(a_fail)} 首")
        if a_fail:
            log("列表", "Audio 失败诗目：" + "，".join(a_fail))
        return 0 if not a_fail else 1

    p_ok, p_fail = generate_poems()
    print("\n")

    e_ok, e_fail = generate_exercises()
    print("\n")

    generate_index()
    print("\n")

    a_ok, a_fail = 0, []
    if args.skip_audio:
        log("信息", "已跳过阶段四：朗读音频生成（--skip-audio）")
    else:
        a_ok, a_fail = generate_audio(force=args.force_audio)
        print("\n")

    elapsed = time.time() - start_time
    log("总完成", f"耗时 {elapsed:.1f} 秒。Poem: 成功 {p_ok} 失败 {len(p_fail)} | "
                  f"Exercise: 成功 {e_ok} 失败 {len(e_fail)} | Audio: 成功 {a_ok} 句 失败 {len(a_fail)}")
    if p_fail: log("列表", "Poem 失败诗目：" + "，".join(p_fail))
    if e_fail: log("列表", "Exercise 失败诗目：" + "，".join(e_fail))
    if a_fail: log("列表", "Audio 失败诗目：" + "，".join(a_fail))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))