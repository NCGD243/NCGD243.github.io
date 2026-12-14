import asyncio
import hashlib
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
AUDIO_DIR = DATA_DIR / "src" / "audio"  # 逐句朗读音频：src/audio/{诗名}/{序号}.mp3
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


# 句末标点（区分「联」）；逗号类标点（句内停顿，不参与断句）
SENTENCE_END_PUNCT = "。！？；!?;"
COMMA_PUNCT = "，,、：:"
POEM_PUNCT = SENTENCE_END_PUNCT + COMMA_PUNCT + "…—"
# 只在整段文本里没有任何 # 时，才用它清掉包裹符号（# 本身是断句符，不能清）
QUOTE_PUNCT = re.compile(r"[\"'“”‘’「」『』《》]")


def to_couplets(text: str) -> list[list[str]]:
    r"""
    核心分联逻辑（保留标点）。

    断句与分联各管一件事：
      · 「句（诗句）」只由 `#` 决定 —— 每个 `#` 都是新一句的开头；
      · 「联」由句末标点（。！？；）决定 —— 某句以句末标点结尾，这一联就结束。

    AI 返回形如 `诗句#诗句#诗句#诗句`，每个诗句（含每一联的第一句）前面都带 `#`：

        鹅，鹅，鹅，#曲项向天歌。#白毛浮绿水，#红掌拨清波。
        床前明月光，#疑是地上霜。#举头望明月，#低头思故乡。

    → 按 `#` 切出诗句，逗号等句内标点一律不动：
        ["鹅，鹅，鹅，", "曲项向天歌。", "白毛浮绿水，", "红掌拨清波。"]
        ["床前明月光，", "疑是地上霜。", "举头望明月，", "低头思故乡。"]
    → 以句末标点结尾的诗句收束一联：
        [["鹅，鹅，鹅，","曲项向天歌。"], ["白毛浮绿水，","红掌拨清波。"]]
        [["床前明月光，","疑是地上霜。"], ["举头望明月，","低头思故乡。"]]

    为什么不能按逗号切分：《咏鹅》的「鹅，鹅，鹅，」是一个诗句，
    按逗号切会被拆成三个单字，朗读音频也变成三段 é。

    兼容：整首没有任何 `#` 时无法判断句边界，退回按逗号切句、每两句归为一联。
    """
    # 1) 整理文本：去空格；没有任何 # 时才清掉引号等包裹符号（# 是断句符，不能清）
    cleaned = re.sub(r"\s+", "", text)
    has_hash = "#" in cleaned
    if not has_hash:
        cleaned = QUOTE_PUNCT.sub("", cleaned)

    if not has_hash:
        # 旧格式兜底：按逗号逐句切，每两句归为一联
        flat: list[str] = []
        for match in re.finditer(rf"([^{POEM_PUNCT}]+)([{POEM_PUNCT}]*)", cleaned):
            if match.group(1):
                flat.append(match.group(1) + match.group(2))
        couplets: list[list[str]] = []
        for i in range(0, len(flat), 2):
            pair = flat[i:i + 2]
            couplets.append([
                strip_punct(line) + ("。" if j == len(pair) - 1 else "，")
                for j, line in enumerate(pair)
            ])
        return [couplet for couplet in couplets if couplet]

    # 2) 切句：每个 # 都是新诗句的开头，句内逗号不切
    sentences: list[str] = []
    for chunk in (s.strip() for s in cleaned.split("#")):
        if not strip_punct(chunk):
            continue
        # 兜底纠错：AI 偶尔在联末句号后漏写 #（"瘦马。夕阳西下，"），
        # 此时一个片段里句末标点后面还跟着内容，就在句末标点处再断一次。
        # 正常格式下句末标点总在片段末尾，这条不会生效。
        start = 0
        for match in re.finditer(rf"[{SENTENCE_END_PUNCT}]+", chunk):
            if strip_punct(chunk[match.end():]):
                sentences.append(chunk[start:match.end()])
                start = match.end()
        sentences.append(chunk[start:])

    # 2b) 旧格式兜底：整首只靠 # 断句、完全不带句末标点（"床前明月光#疑是地上霜"），
    #     # 只标了句边界、没有任何联信息，只能按每两句一联。
    if not any(ch in SENTENCE_END_PUNCT for s in sentences for ch in s):
        couplets = [
            [strip_all_punct(line) + ("。" if j == len(pair) - 1 else "，")
             for j, line in enumerate(pair)]
            for pair in (sentences[i:i + 2] for i in range(0, len(sentences), 2))
        ]
        return [couplet for couplet in couplets if couplet]

    # 3) 归联：以句末标点结尾的诗句收束当前联
    couplets = []
    current: list[str] = []
    for index, raw in enumerate(sentences):
        body = strip_punct(raw)
        if not body:
            continue
        tail = "".join(ch for ch in raw[len(body):] if ch in POEM_PUNCT)
        end_punct = "".join(ch for ch in tail if ch in SENTENCE_END_PUNCT)
        if end_punct:
            # "曲项向天歌。" —— 联末，收束这一联
            current.append(body + end_punct)
            couplets.append(current)
            current = []
        elif index + 1 >= len(sentences):
            # 整首最后一句却缺句末标点：补句号
            current.append(body + "。")
            couplets.append(current)
            current = []
        else:
            # "鹅，鹅，鹅，" —— 联内诗句，保留原有逗号
            current.append(body + (tail or "，"))
    if current:
        couplets.append(current)

    return [couplet for couplet in couplets if couplet]


def strip_punct(line: str) -> str:
    """去掉诗句末尾的标点，得到纯粹的汉字（分联时用，句内逗号保留）。"""
    return re.sub(rf"[{POEM_PUNCT}\s]+$", "", line)


def strip_all_punct(line: str) -> str:
    """去掉句内、句末的全部标点，只留汉字（朗读、拼音对齐时用）。"""
    return re.sub(rf"[{POEM_PUNCT}\s]+", "", line)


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

                # id 是前端的必填字段（loadPoem 会校验），已有就保留，没有就按「年级/诗名」稳定生成
                if not poem_data.get("id"):
                    poem_data["id"] = "poem_" + hashlib.md5(f"{grade}/{poem}".encode("utf-8")).hexdigest()[:16]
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
            # poem.json 里的诗句带标点（"床前明月光，"），题库与朗读只认纯汉字，
            # 所以送去生成题库的诗句先去掉末尾标点。
            # 题库只认纯汉字：句内逗号（"鹅，鹅，鹅，曲项向天歌。"）也要去掉
            plain_couplets = [[strip_all_punct(line) for line in couplet] for couplet in couplets]
            lines = [line for pair in plain_couplets for line in pair]

            prompt = template.replace("{{诗名}}", poem)
            prompt = prompt.replace("{{诗句}}", json.dumps(lines, ensure_ascii=False))
            prompt = prompt.replace("{{诗联}}", json.dumps(plain_couplets, ensure_ascii=False))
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


# ============ 阶段四：生成单字音频 ============
# 最小单位是「一个字」，不是「一个音节」：每个汉字读一次，前端按字序缝合成整句。
#   例：「鹅鹅鹅」= e2.mp3 × 3；「床前明月光」= 5 个字的音频依次播放。
# 每个汉字可能有多音（重 chóng / zhòng，燕 yān / yàn），一个读音一个文件，
# 由拼音（含声调）决定用哪个，所以多音字不会读错。
#
# 输出：src/audio/chars/{声调 1-5}/{无声调拼音}.mp3
#   声调用拼音里的声调符号判断，5 为轻声。
#   文件名去掉声调符号并把 ü 写成 v（lǜ → 4/lv.mp3），全 ASCII，避免路径问题。
#   不含汉字本身：同一个读音的字（「时」「实」都是 shí）共用一个文件，省空间。
# 另外写一份索引：src/audio/chars/index.json
#   { "汉字": { "拼音": "4/zhong.mp3" } }，供前端按字查表。

CHAR_DIR = AUDIO_DIR / "chars"
CHAR_INDEX = CHAR_DIR / "index.json"

# 带声调元音 → (无声调字母, 声调)
_TONE_MAP = {
    "ā": ("a", 1), "á": ("a", 2), "ǎ": ("a", 3), "à": ("a", 4),
    "ē": ("e", 1), "é": ("e", 2), "ě": ("e", 3), "è": ("e", 4),
    "ī": ("i", 1), "í": ("i", 2), "ǐ": ("i", 3), "ì": ("i", 4),
    "ō": ("o", 1), "ó": ("o", 2), "ǒ": ("o", 3), "ò": ("o", 4),
    "ū": ("u", 1), "ú": ("u", 2), "ǔ": ("u", 3), "ù": ("u", 4),
    "ǖ": ("v", 1), "ǘ": ("v", 2), "ǚ": ("v", 3), "ǜ": ("v", 4), "ü": ("v", 0),
}


def _clean_pinyin(pinyin: str) -> str:
    """把题库里的拼音整理成 TTS 可读的字符串，保留声调符号。"""
    text = unicodedata.normalize("NFC", pinyin)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def split_syllable(pinyin: str) -> tuple[int, str]:
    """
    带声调拼音 → (声调 1-5, 无声调文件名)。这是「一个字」的发音标识。
    é → (2, "e")；zhòng → (4, "zhong")；lǜ → (4, "lv")；轻声 → 5。
    """
    text = unicodedata.normalize("NFD", pinyin.strip())
    tone = 5
    base: list[str] = []
    for ch in text:
        if ch == "\u0304":   # ˉ 第一声
            tone = 1
        elif ch == "\u0301":  # ´ 第二声
            tone = 2
        elif ch == "\u030c":  # ˇ 第三声
            tone = 3
        elif ch == "\u0300":  # ` 第四声
            tone = 4
        else:
            base.append(ch)
    plain = unicodedata.normalize("NFC", "".join(base)).replace("ü", "v")
    return tone, plain


def _poem_lines(poem_path: Path) -> list[str]:
    """按朗读顺序（s1 的 read 题顺序）展开 poem.json 中的诗句（已去掉标点）。"""
    if not poem_path.exists():
        return []
    try:
        data = json.loads(poem_path.read_text(encoding="utf-8"))
    except Exception:
        return []
    return [strip_all_punct(line) for couplet in data.get("couplets") or [] for line in couplet]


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
                "line": (line or "").strip(),
                "source": source,
            })
    return items


def collect_char_audio() -> tuple[dict[str, dict[str, str]], list[str]]:
    """
    扫描所有诗的 s1 read 题，把每个汉字对齐到它的拼音（一个字一个读音），
    汇总成 {汉字: {带声调拼音: "声调/文件名.mp3"}}。
    返回 (索引, 对齐失败的报告)。

    遍历的是磁盘上所有齐备的诗（poem.json + exercise.json），
    而不是 poems.txt —— poems.txt 只是生成源，手工补进目录的诗不会出现在里面。
    """
    poems = list_poem_directories()
    index: dict[str, dict[str, str]] = {}
    reports: list[str] = []

    for level, poem in poems:
        exercise_path = DATA_DIR / level / poem / "exercise.json"
        poem_path = DATA_DIR / level / poem / "poem.json"
        if not exercise_path.exists():
            reports.append(f"《{poem}》：exercise.json 不存在，跳过")
            continue
        try:
            lines = collect_audio_lines(exercise_path, poem_path)
        except Exception as e:  # noqa: BLE001
            reports.append(f"《{poem}》：读取 exercise.json 失败：{e}")
            continue
        if not lines:
            reports.append(f"《{poem}》：{AUDIO_SECTION_ID} 中没有 read 题，没有可生成的字")
            continue

        for item in lines:
            pinyin = item["text"]
            line = strip_all_punct(item["line"])
            if not line or not pinyin:
                reports.append(f"《{poem}》{item['id']}：缺少汉字或拼音，跳过")
                continue
            syllables = pinyin.split()
            if len(syllables) != len(line):
                # 字数与音节数对不上，宁可跳过也不生成错音
                reports.append(
                    f"《{poem}》{item['id']}：{len(line)} 字 vs {len(syllables)} 音节，跳过对齐"
                )
                continue
            # 一字一个音频：第 i 个字用第 i 个拼音音节
            for char, syllable in zip(line, syllables):
                tone, plain = split_syllable(syllable)
                if not plain:
                    reports.append(f"《{poem}》{item['id']}：「{char}」拼音无法解析：{syllable}")
                    continue
                index.setdefault(char, {})[syllable] = f"{tone}/{plain}.mp3"

    return index, reports


def list_poem_directories() -> list[tuple[str, str]]:
    """
    返回 [(年级, 诗名)]：磁盘上所有「同时具备 poem.json 和 exercise.json」的诗。
    不用 poems.json 索引 —— 索引只收 poems.txt 里的诗，手工补进目录的诗
    （咏鹅、鹿柴、小池……）不在里面，但前端随时可能加载，单字音频必须提前备好。
    """
    found: list[tuple[str, str]] = []
    if not DATA_DIR.is_dir():
        return found
    for level_dir in sorted(DATA_DIR.iterdir()):
        if not level_dir.is_dir() or level_dir.name == "src":
            continue
        for poem_dir in sorted(level_dir.iterdir()):
            if not poem_dir.is_dir():
                continue
            if (poem_dir / "poem.json").is_file() and (poem_dir / "exercise.json").is_file():
                found.append((level_dir.name, poem_dir.name))
    return found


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
    """
    阶段四：为所有诗里出现的字生成单字 mp3（一字一个音频）。
    返回 (成功字数, 失败报告列表)。
    force=False 时跳过已存在且非空的 mp3，只补新增的字/读音。
    """
    log("信息", "=" * 30 + " 阶段四：生成单字音频 " + "=" * 30)

    try:
        import edge_tts  # noqa: F401
    except ImportError:
        log("警告", "未安装 edge-tts，已跳过音频生成。安装后重跑：pip install -r scripts/requirements.txt")
        return 0, []

    index, reports = collect_char_audio()
    for report in reports:
        log("警告", report)

    if not index:
        log("警告", "没有可生成的字。")
        return 0, reports

    # 读音相同的字（「时」「实」都是 shí）共用一个文件，只合成一次
    jobs: dict[Path, str] = {}
    for char, readings in index.items():
        for pinyin, relative in readings.items():
            jobs.setdefault(CHAR_DIR / relative, pinyin)

    todo = [(path, text) for path, text in sorted(jobs.items())
            if force or not path.is_file() or path.stat().st_size == 0]
    skipped = len(jobs) - len(todo)
    log("信息", f"共 {len(index)} 个汉字、{len(jobs)} 个独立读音（一字一音频）；"
               f"本次需生成 {len(todo)} 个，跳过已存在 {skipped} 个。"
               f"音色 {VOICE}，语速 {AUDIO_RATE}")
    if force:
        log("信息", "已指定 --audio-force：全部重新生成并覆盖。")

    async def run() -> tuple[int, list[str]]:
        ok = 0
        failed: list[str] = []
        for position, (path, text) in enumerate(todo, start=1):
            label = f"[{position}/{len(todo)}] {path.parent.name}/{path.name}"
            if await _synthesize_with_retry(text, path, label):
                ok += 1
            else:
                failed.append(f"{path.parent.name}/{path.name}（{text}）")
            if position % 25 == 0 or position == len(todo):
                log("信息", f"进度 {position}/{len(todo)}")
        return ok, failed

    ok, failed = asyncio.run(run())

    # 重建索引前确认每个读音的文件都真实存在，避免前端拿到 404
    valid_index: dict[str, dict[str, str]] = {}
    missing = 0
    for char, readings in sorted(index.items()):
        kept = {}
        for pinyin, relative in sorted(readings.items()):
            if (CHAR_DIR / relative).is_file():
                kept[pinyin] = relative
            else:
                missing += 1
        if kept:
            valid_index[char] = kept
    if missing:
        log("警告", f"有 {missing} 个读音的音频缺失，已从索引中剔除（对应字朗读时会降级）。")

    CHAR_DIR.mkdir(parents=True, exist_ok=True)
    CHAR_INDEX.write_text(
        json.dumps(valid_index, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    log("成功", f"已写入单字索引 {CHAR_INDEX}（{len(valid_index)} 个汉字）")
    log("完成", f"单字音频：成功 {ok} 个，失败 {len(failed)} 个。输出目录 {CHAR_DIR}")
    return ok, failed + reports


# ============ 主控流水线 ============
def main(argv: list[str]) -> int:
    import argparse

    parser = argparse.ArgumentParser(
        description="背诗网站数据流水线：poem.json → exercise.json → poems.json → 朗读音频"
    )
    parser.add_argument("--skip-audio", action="store_true",
                        help="跳过阶段四（不生成朗读音频）")
    parser.add_argument("--audio-only", action="store_true",
                        help="只生成单字音频，不调用 AI 接口")
    parser.add_argument("--audio-force", action="store_true",
                        help="单字音频全部重新生成（默认只补缺失的）")
    args = parser.parse_args(argv)

    start_time = time.time()

    if args.audio_only:
        a_ok, a_fail = generate_audio(force=args.audio_force)
        elapsed = time.time() - start_time
        log("总完成", f"耗时 {elapsed:.1f} 秒。Audio: 成功 {a_ok} 个字 问题 {len(a_fail)} 条")
        if a_fail:
            log("列表", "Audio 问题：" + "，".join(a_fail))
        return 0 if not a_fail else 1

    p_ok, p_fail = generate_poems()
    print("\n")

    e_ok, e_fail = generate_exercises()
    print("\n")

    generate_index()
    print("\n")

    a_ok, a_fail = 0, []
    if args.skip_audio:
        log("信息", "已跳过阶段四：单字音频生成（--skip-audio）")
    else:
        a_ok, a_fail = generate_audio(force=args.audio_force)
        print("\n")

    elapsed = time.time() - start_time
    log("总完成", f"耗时 {elapsed:.1f} 秒。Poem: 成功 {p_ok} 失败 {len(p_fail)} | "
                  f"Exercise: 成功 {e_ok} 失败 {len(e_fail)} | Audio: 成功 {a_ok} 个字 问题 {len(a_fail)}")
    if p_fail: log("列表", "Poem 失败诗目：" + "，".join(p_fail))
    if e_fail: log("列表", "Exercise 失败诗目：" + "，".join(e_fail))
    if a_fail: log("列表", "Audio 问题：" + "，".join(a_fail))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))