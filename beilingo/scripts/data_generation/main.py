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

# requests 只在调用 AI 接口时才需要；延迟导入，这样离线跑
# 阶段三（索引）/ 阶段四（音频）时不必装它，也不会因为缺依赖直接崩在 import。
try:
    import requests
except ImportError:  # noqa: N816 缺依赖时留空，用到再报错
    requests = None

# ============ 全局配置 ============
API_KEY = os.environ.get("DEEPSEEK_API_KEY")
API_URL = "https://api.deepseek.com/v1/chat/completions"
MODEL = "deepseek-chat"
MAX_TOKEN_EXPONENT = 14

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = ROOT / "scripts"
DATA_CONFIG_DIR = SCRIPTS_DIR / "data"
DATA_DIR = ROOT / "js" / "data"
POEMS_TXT = DATA_CONFIG_DIR / "poems.txt"
PROMPT_POEM_PATH = DATA_CONFIG_DIR / "generate_poem_command.txt"
PROMPT_EXERCISE_PATH = DATA_CONFIG_DIR / "generate_exercises_command.txt"
REQUIREMENTS_PATH = DATA_CONFIG_DIR / "requirements.txt"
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

# 诗长限制：句数超过这个值的诗不自动生成，要人工介入（见 _prompt_manual_long_poem）
LONG_POEM_LINE_LIMIT = 20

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
    if requests is None:
        raise RuntimeError("缺少 requests 依赖，无法调用 AI 接口。请先 pip install -r scripts/data/requirements.txt")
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
    print(text)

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


# ============ 诗长限制：超过 20 句要人工处理 ============
def _count_poem_lines(poem_data: dict) -> int:
    """一首诗共有多少句（couplets 里每联的句数之和）。"""
    couplets = poem_data.get("couplets") or []
    return sum(len(pair) for pair in couplets if isinstance(pair, list))


def _ask_manual_long_poem(poem: str, grade: str, line_count: int,
                          stage: str, limit: int = LONG_POEM_LINE_LIMIT) -> bool:
    """
    遇到超长诗时问一句：要不要继续自动生成？

    返回 True 表示「继续」，False 表示「跳过、留给你手动处理」。
    stage 用来说明卡在哪一步（诗句 / 题库），日志和提示里能看出是哪个阶段在问。

    直接回车 = 跳过（保守默认，避免手滑把长诗交给 AI 写坏）；
    终端不是交互环境（重定向、CI）时不能等输入，也当作跳过。
    """
    if not sys.stdin.isatty():
        log("警告", f"《{poem}》共 {line_count} 句，超过 {limit} 句上限（{stage}）；"
                   f"非交互环境，已跳过，请手动处理。")
        return False

    log("警告", f"《{poem}》共 {line_count} 句，超过 {limit} 句上限（{stage}）——自动生成容易出错，建议手动编辑。")
    log("提示", f"  先去手动改 {DATA_DIR / grade / poem / 'poem.json'}（或 exercise.json），改完再跑一次即可。")
    try:
        answer = input(f"  要继续自动生成《{poem}》的{stage}吗？[Y/n] ").strip().lower()
    except EOFError:
        answer = ""
    return answer in ("y", "yes")


def _prompt_manual_long_poem(poem: str, grade: str, stage: str,
                             poem_path: Path | None = None,
                             limit: int = LONG_POEM_LINE_LIMIT) -> bool:
    """
    阶段一的预检：还没调 AI，先看磁盘上有没有现成的 poem.json。
    已有 poem.json —— 说明诗句已经就绪（常见于人工写好的长诗），直接放行；
        句数超限只打一条提示，不拦，也不重新调 AI 去覆盖它。
    没有 poem.json：只有 poems.txt 里登记成「古文/文言」的类型能被提前识别，
        这种句子按逗号算必然远超 20 句，直接让用户手动准备，不调 AI。
    诗词类没有 poem.json 时只能等 AI 写完再按真实句数判断（见 generate_poems 里的 _ask_manual_long_poem）。
    """
    poem_data = None
    if poem_path is not None and poem_path.is_file():
        try:
            poem_data = json.loads(poem_path.read_text(encoding="utf-8"))
        except Exception:
            poem_data = None

    if isinstance(poem_data, dict) and poem_data.get("couplets"):
        line_count = _count_poem_lines(poem_data)
        if line_count > limit:
            log("信息", f"《{poem}》已有人工准备的 poem.json（{line_count} 句），句数超限但由你手动维护，继续处理。")
        return True

    # 没有现成 poem.json：只能凭 poems.txt 里登记的「古文/文言」类型先拦一道，
    # 古文的句子按逗号算会远多于 20，本就不该走自动分联。
    for name, _, typ, _, _ in load_poems_txt(POEMS_TXT):
        if name == poem and any(k in typ for k in ("古文", "文言")):
            log("警告", f"《{poem}》是古文/文言长诗，句子普遍超过 {limit} 句，"
                       f"未自动生成诗句——请手动编写 {DATA_DIR / grade / poem / 'poem.json'}，再运行本脚本继续。")
            return False
    return True


# ============ 阶段一：生成 poem.json ============
def generate_poems(only: str | None = None):
    log("信息", "=" * 30 + " 阶段一：生成 poem.json " + "=" * 30)
    template = PROMPT_POEM_PATH.read_text(encoding="utf-8")
    poems = load_poems_txt(POEMS_TXT)

    if only:
        # 单诗模式：poems.txt 里有就用它的元信息，没有就让 AI 自己写、年级从磁盘推断
        picked = [p for p in poems if p[0] == only]
        if picked:
            poems = picked
        else:
            level = _level_of_poem(only)
            if level is None:
                log("信息", f"《{only}》不在 poems.txt 里，也用不着生成 poem.json —— "
                            f"按「只处理这一首」继续，若磁盘上已有 poem.json 会直接用于题库生成。")
                return 0, []
            poems = [(only, level, "诗词", "", "")]
        log("信息", f"单诗模式：只处理《{only}》")

    ok, failed = 0, []

    for idx, (poem, grade, _, dynasty, author) in enumerate(poems, start=1):
        out_dir = DATA_DIR / grade / poem
        out_path = out_dir / "poem.json"

        log("信息", f"[{idx}/{len(poems)}] 正在生成《{poem}》的诗句...")

        if not _prompt_manual_long_poem(poem, grade, "诗句", out_path):
            failed.append(poem)
            continue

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

                total_lines = sum(len(c) for c in couplets)
                # 写完 poem.json 之后才发现太长：不替用户保存，问一句；
                # 默认跳过——磁盘上的旧 poem.json 保持不动。
                if total_lines > LONG_POEM_LINE_LIMIT and not _ask_manual_long_poem(
                        poem, grade, total_lines, "诗句", LONG_POEM_LINE_LIMIT):
                    log("警告", f"《{poem}》AI 写出的诗句有 {total_lines} 句（超过 {LONG_POEM_LINE_LIMIT} 句），"
                               f"已跳过保存——请手动编写 {out_path}，写完再跑一次。")
                    failed.append(poem)
                    continue

                out_dir.mkdir(parents=True, exist_ok=True)
                out_path.write_text(json.dumps(poem_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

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
def generate_exercises(only: str | None = None):
    log("信息", "=" * 30 + " 阶段二：生成 exercise.json " + "=" * 30)
    template = PROMPT_EXERCISE_PATH.read_text(encoding="utf-8")
    poems = load_poems_txt(POEMS_TXT)

    if only:
        picked = [p for p in poems if p[0] == only]
        if picked:
            poems = picked
        else:
            level = _level_of_poem(only)
            if level is not None:
                poems = [(only, level, "诗词", "", "")]
        log("信息", f"单诗模式：只处理《{only}》")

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
            line_count = sum(len(c) for c in couplets)
            if line_count > LONG_POEM_LINE_LIMIT and not _ask_manual_long_poem(
                    poem, grade, line_count, "题库", LONG_POEM_LINE_LIMIT):
                log("警告", f"《{poem}》共 {line_count} 句（超过 {LONG_POEM_LINE_LIMIT} 句），"
                           f"已跳过自动生成题库——请手动编写 {exercise_path}，写完再跑一次。")
                failed.append(poem)
                continue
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
            print(f"[DEBUG] 清理后的 JSON 文本：\n{cleaned[:100]}\n")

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
def _guess_poem_type(poem_dir: Path) -> str:
    """判断是「诗词」还是「古文」：先看 poems.txt 里的登记，再看诗句长度。"""
    for name, _, typ, _, _ in load_poems_txt(POEMS_TXT):
        if name == poem_dir.name:
            return "古文" if any(k in typ for k in ("古文", "文言")) else "诗词"
    # 没登记过：古文句子普遍偏长，诗词一般 ≤ 9 字
    try:
        data = json.loads((poem_dir / "poem.json").read_text(encoding="utf-8"))
        lengths = [len(strip_all_punct(line))
                   for couplet in data.get("couplets") or [] for line in couplet]
        if lengths and sum(lengths) / len(lengths) > 10:
            return "古文"
    except Exception:
        pass
    return "诗词"


def generate_index(only: str | None = None) -> None:
    """
    重建索引 poems.json。

    only=None：按 poems.txt 全量重建（原有的全量行为，适合批量新增诗篇后一次性刷新）。
    only="诗名"：**只把这一首加进去/更新它**，其余条目一律原样保留 —— 单项调试用。
                 不会因为 poems.txt 只登记了部分诗而把其它诗刷掉。

    为什么不按磁盘全量重建：js/data 下有不少诗是手工补的、从未登记进 poems.txt
    （一次扫描就会多出 45 首）。索引代表「对外发布的诗单」，不该被调试动作改变规模。
    """
    log("信息", "=" * 30 + " 阶段三：生成索引 poems.json " + "=" * 30)

    # 1) 读旧索引 —— 它是「其他诗的索引」的唯一来源，单项模式下原样保留
    existing: dict[str, dict[str, dict]] = {}
    if INDEX_FILE.is_file():
        try:
            for group in json.loads(INDEX_FILE.read_text(encoding="utf-8")):
                for entry in group.get("poem") or []:
                    existing.setdefault(group["level"], {})[entry["name"]] = entry
        except Exception as e:  # noqa: BLE001 索引坏了不该阻断生成
            log("警告", f"旧索引读取失败，将按 poems.txt 重建：{e}")

    if only is None:
        # 全量模式：以 poems.txt 为准（和改动前行为一致）
        merged: dict[str, dict[str, dict]] = {}
        for name, grade, typ, _, _ in load_poems_txt(POEMS_TXT):
            norm = "古文" if any(k in typ for k in ("古文", "文言")) else "诗词"
            merged.setdefault(grade, {})[name] = {"name": name, "type": norm}
        if existing:
            log("信息", f"全量模式：按 poems.txt 重建（旧索引 {sum(len(v) for v in existing.values())} 篇）")
    else:
        # 单项模式：只碰这一首
        merged = {level: dict(names) for level, names in existing.items()}
        level = _level_of_poem(only)
        if level is None:
            log("错误", f"找不到《{only}》：js/data/<年级>/{only}/ 下需要 poem.json 与 exercise.json，索引未改动。")
            return
        poem_type = _guess_poem_type(DATA_DIR / level / only)

        # 如果它已经在别的年级下登记过，先摘掉（防止换年级后出现两份）
        moved = [lv for lv, names in merged.items() if only in names and lv != level]
        for lv in moved:
            del merged[lv][only]
            if not merged[lv]:
                del merged[lv]
        if moved:
            log("信息", f"《{only}》从「{'、'.join(moved)}」移到「{level}」")

        is_new = only not in merged.get(level, {})
        merged.setdefault(level, {})[only] = {"name": only, "type": poem_type}
        others = sum(len(v) for v in existing.values())
        log("信息", f"单项模式：{'新增' if is_new else '更新'}《{only}》（{level}，{poem_type}），"
                   f"其余 {others} 篇原样保留")

    # 2) 排序输出
    result = {}
    for level in sorted(merged, key=lambda g: (GRADE_ORDER.get(g, 50), g)):
        uniq = [{"name": name, "type": merged[level][name].get("type", "诗词")}
                for name in sorted(merged[level])]
        if uniq:
            result[level] = uniq

    payload = [{"level": g, "poem": p} for g, p in result.items()]
    before = sum(len(v) for v in existing.values())
    INDEX_FILE.parent.mkdir(parents=True, exist_ok=True)
    INDEX_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    total = sum(len(v) for v in result.values())
    log("成功", f"已写入索引文件 {INDEX_FILE}")
    if only:
        log("完成", f"本次只更新《{only}》；索引共 {len(payload)} 个年级、{total} 篇（改动前 {before} 篇）。")
    else:
        log("完成", f"共收录 {len(payload)} 个年级、{total} 篇（改动前 {before} 篇）。")


def _level_of_poem(name: str) -> str | None:
    """在磁盘上找这首诗属于哪个年级目录。"""
    if not DATA_DIR.is_dir():
        return None
    for level_dir in sorted(DATA_DIR.iterdir()):
        if not level_dir.is_dir() or level_dir.name == "src":
            continue
        if (level_dir / name / "poem.json").is_file():
            return level_dir.name
    return None


def _clean_pinyin(pinyin: str) -> str:
    """把题库里的拼音整理成 TTS 可读的字符串，保留声调符号。"""
    text = unicodedata.normalize("NFC", pinyin)
    text = re.sub(r"\s+", " ", text).strip()
    return text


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


def generate_audio(force: bool = False,
                   only: list[tuple[str, str]] | None = None) -> tuple[int, list[str]]:
    """
    阶段四：逐句生成朗读音频，一个诗句一个文件。
        输出 src/audio/{诗名}/{序号}.mp3
        序号 = 该句在 s1 中是第几个 read 题，从 0 开始（与前端 audioIndex 对齐）
    整句合成比逐字拼接自然得多：有语调、不顿挫，多音字由该句拼音决定。

    返回 (成功句数, 失败报告列表)。
    force=False 时跳过已存在且非空的 mp3，只补新增的句子；
    only 给定时只处理这些 (年级, 诗名)，不扫描全站。
    """
    log("信息", "=" * 30 + " 阶段四：生成朗读音频 " + "=" * 30)

    try:
        import edge_tts  # noqa: F401
    except ImportError:
        log("警告", "未安装 edge-tts，已跳过音频生成。安装后重跑：pip install -r scripts/data/requirements.txt")
        return 0, []

    targets = only if only is not None else list_poem_directories()
    jobs: list[tuple[str, dict, Path]] = []
    failed_poems: list[str] = []

    for idx, (level, poem) in enumerate(targets, start=1):
        exercise_path = DATA_DIR / level / poem / "exercise.json"
        poem_path = DATA_DIR / level / poem / "poem.json"
        if not exercise_path.exists():
            log("警告", f"[{idx}/{len(targets)}] 《{poem}》的 exercise.json 不存在，跳过音频")
            if poem not in failed_poems:
                failed_poems.append(poem)
            continue
        try:
            lines = collect_audio_lines(exercise_path, poem_path)
        except Exception as e:  # noqa: BLE001 坏文件不该中断整批
            log("错误", f"《{poem}》读取 exercise.json 失败，跳过音频：{e}")
            if poem not in failed_poems:
                failed_poems.append(poem)
            continue
        if not lines:
            log("警告", f"《{poem}》的 {AUDIO_SECTION_ID} 中没有 read 题，跳过音频")
            continue
        log("信息", f"[{idx}/{len(targets)}] 《{poem}》共 {len(lines)} 句待检查")
        for item in lines:
            jobs.append((poem, item, AUDIO_DIR / poem / f"{item['index']}.mp3"))

    if not jobs:
        log("警告", "没有可生成的朗读句子。")
        return 0, failed_poems

    if force:
        todo = jobs
        log("信息", f"共 {len(jobs)} 句，已指定 --audio-force：全部重新生成并覆盖。"
                   f"音色 {VOICE}，语速 {AUDIO_RATE}")
    else:
        todo = [(poem, item, path) for poem, item, path in jobs
                if not path.is_file() or path.stat().st_size == 0]
        log("信息", f"共 {len(jobs)} 句，本次需生成 {len(todo)} 句，"
                   f"跳过已存在 {len(jobs) - len(todo)} 句。音色 {VOICE}，语速 {AUDIO_RATE}")

    async def run() -> tuple[int, list[str]]:
        ok = 0
        failed: list[str] = []
        for position, (poem, item, path) in enumerate(todo, start=1):
            label = f"[{position}/{len(todo)}] {poem}/{item['index']}.mp3"
            if not item["text"]:
                log("警告", f"{label} 没有可朗读文本，跳过")
                if poem not in failed:
                    failed.append(poem)
                continue
            if item["source"] == "汉字原文（缺拼音）":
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
    parser.add_argument("--poem", metavar="诗名",
                        help="只处理这一首诗（不修改 poems.txt），索引只增量更新这一首。"
                             "可配合 --skip-audio 跳过音频。需先有该诗的 poem.json 或 poems.txt 登记。")
    parser.add_argument("--skip-audio", action="store_true",
                        help="跳过阶段四（不生成朗读音频）")
    parser.add_argument("--audio-only", action="store_true",
                        help="只生成朗读音频，不调用 AI 接口（配合 --poem 可只补一首）")
    parser.add_argument("--audio-force", action="store_true",
                        help="朗读音频全部重新生成（默认只补缺失的句子）")
    args = parser.parse_args(argv)

    start_time = time.time()
    only = (args.poem or "").strip() or None

    if args.audio_only:
        targets = None
        if only:
            level = _level_of_poem(only)
            if level is None:
                log("错误", f"找不到《{only}》：js/data/<年级>/{only}/ 下需要 poem.json 与 exercise.json")
                return 1
            targets = [(level, only)]
        a_ok, a_fail = generate_audio(force=args.audio_force, only=targets)
        elapsed = time.time() - start_time
        log("总完成", f"耗时 {elapsed:.1f} 秒。Audio: 成功 {a_ok} 句 失败 {len(a_fail)} 首")
        if a_fail:
            log("列表", "Audio 失败诗目：" + "，".join(a_fail))
        return 0 if not a_fail else 1

    p_ok, p_fail = generate_poems(only)
    print("\n")

    e_ok, e_fail = generate_exercises(only)
    print("\n")

    generate_index(only)
    print("\n")

    a_ok, a_fail = 0, []
    if args.skip_audio:
        log("信息", "已跳过阶段四：朗读音频生成（--skip-audio）")
    else:
        targets = None
        if only:
            level = _level_of_poem(only)
            targets = [(level, only)] if level else []
            if not targets:
                log("警告", f"《{only}》没有落到磁盘上，跳过音频")
        a_ok, a_fail = generate_audio(force=args.audio_force, only=targets)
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