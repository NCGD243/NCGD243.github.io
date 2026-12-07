import json
import os
import re
import sys
import time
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
LOG_FILE = ROOT / "log.txt" # 新增日志路径

GRADE_ORDER = {
    "一年级": 1, "二年级": 2, "三年级": 3, "四年级": 4, "五年级": 5,
    "六年级": 6, "七年级": 7, "八年级": 8, "九年级": 9,
    "未分类": 99,
}

if not API_KEY:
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


# ============ 主控流水线 ============
if __name__ == "__main__":
    start_time = time.time()

    p_ok, p_fail = generate_poems()
    print("\n")

    e_ok, e_fail = generate_exercises()
    print("\n")

    generate_index()
    print("\n")

    elapsed = time.time() - start_time
    log("总完成", f"耗时 {elapsed:.1f} 秒。Poem: 成功 {p_ok} 失败 {len(p_fail)} | Exercise: 成功 {e_ok} 失败 {len(e_fail)}")
    if p_fail: log("列表", "Poem 失败诗目：" + "，".join(p_fail))
    if e_fail: log("列表", "Exercise 失败诗目：" + "，".join(e_fail))