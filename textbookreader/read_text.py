import json
import re
import sys
import time
from pathlib import Path

import pyttsx3


DEFAULT_WPM = 120
DEFAULT_PAUSE_SECONDS = 2
DEFAULT_VOLUME = 1.0
DEFAULT_READING_FILE = "你的课本_纯文本.txt"
SENTENCE_READ_LENGTH_FACTOR = 0.15
MINREADCOUNT = 1
CONTINUE_PROMPT = "按 Enter 键继续阅读下一句……"
PROGRESS_FILE = "reading_progress.json"
RESUME_MESSAGE_TEMPLATE = "正在从第 {}/{} 句继续。"

ENCODING = "utf-8-sig"
TXT_SUFFIX = ".txt"
WHITESPACE_PATTERN = r"\s+"
SENTENCE_PATTERN = r"(?<=[.!?。！？])\s*"
VOICE_PATTERN = r"(?<=[.!?。！？])\s+"
CHINESE_VOICE_NAMES = ("chinese", "huihui", "yaoyao")
CHINESE_LANGUAGE_MARKER = "zh"

RATE_PROPERTY = "rate"
VOLUME_PROPERTY = "volume"
VOICE_PROPERTY = "voice"
VOICES_PROPERTY = "voices"
LANGUAGES_PROPERTY = "languages"
NAME_PROPERTY = "name"
ID_PROPERTY = "id"

INVALID_WPM_MESSAGE = "朗读速度必须大于零。"
INTERRUPTED_MESSAGE = "\n朗读已被用户中断。"
FILE_PROMPT = "TXT 文件路径："
FILE_NOT_FOUND_TEMPLATE = "错误：找不到文件：{}"
INVALID_FILE_MESSAGE = "错误：请选择 TXT 文件。"
EMPTY_FILE_MESSAGE = "该文件不包含可朗读的文本。"
ERROR_TEMPLATE = "错误：{}"


def split_sentences(text):
    """Split text on sentence-ending punctuation for both Chinese and English.
    Newlines, tabs, and other whitespace are collapsed to a single space first,
    so no sentence ever contains '\n'."""
    text = re.sub(WHITESPACE_PATTERN, " ", text).strip()
    sentences = re.split(SENTENCE_PATTERN, text)
    return [s.strip() for s in sentences if s.strip()]


def speak_sentence(sentence, wpm):
    """Create a fresh engine per sentence to avoid pyttsx3 stalling on Windows."""
    engine = pyttsx3.init()
    engine.setProperty(RATE_PROPERTY, int(wpm))
    engine.setProperty(VOLUME_PROPERTY, DEFAULT_VOLUME)
    try:
        for voice in engine.getProperty(VOICES_PROPERTY):
            name = (getattr(voice, NAME_PROPERTY, None) or "").lower()
            langs = " ".join(str(lang) for lang in (getattr(voice, LANGUAGES_PROPERTY, None) or [])).lower()
            if any(marker in name for marker in CHINESE_VOICE_NAMES) or CHINESE_LANGUAGE_MARKER in langs:
                engine.setProperty(VOICE_PROPERTY, getattr(voice, ID_PROPERTY))
                break
    except Exception:
        pass
    engine.say(sentence)
    engine.runAndWait()
    engine.stop()


def get_local_directory():
    return Path(__file__).resolve().parent


def get_progress_path():
    return get_local_directory() / PROGRESS_FILE


def find_txt_files():
    return sorted(
        (path for path in get_local_directory().glob("*" + TXT_SUFFIX)
         if path.is_file()),
        key=lambda path: path.name.lower()
    )


def load_saved_file():
    progress_path = get_progress_path()
    if not progress_path.is_file():
        return None

    try:
        progress = json.loads(progress_path.read_text(encoding=ENCODING))
        return progress.get("file")
    except (json.JSONDecodeError, OSError, TypeError):
        return None


def choose_txt_file(txt_files):
    if not txt_files:
        print("当前目录没有找到 TXT 文件。", file=sys.stderr)
        return None

    saved_file = load_saved_file()
    print("请选择要朗读的 TXT 文件：")
    for index, file_path in enumerate(txt_files, start=1):
        marker = "（上次使用）" if str(file_path.resolve()) == saved_file else ""
        print(f"  {index}. {file_path.name} {marker}")

    while True:
        try:
            choice = input("请输入序号：").strip()
            selected_index = int(choice)
            if 1 <= selected_index <= len(txt_files):
                return txt_files[selected_index - 1]
            print("序号超出范围，请重试。")
        except ValueError:
            print("请输入有效数字。")
        except KeyboardInterrupt:
            print(INTERRUPTED_MESSAGE, flush=True)
            return None


def load_progress(file_path):
    progress_path = get_progress_path()
    if not progress_path.is_file():
        return 0

    try:
        progress = json.loads(progress_path.read_text(encoding=ENCODING))
        if progress.get("file") == str(file_path.resolve()):
            return max(0, int(progress.get("sentence", progress.get("part", 0))))
    except (json.JSONDecodeError, OSError, ValueError, TypeError):
        pass
    return 0


def save_progress(file_path, sentence_index):
    progress_path = get_progress_path()
    data = {"file": str(file_path.resolve()), "sentence": sentence_index}
    progress_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding=ENCODING)


def read_sentences(text, wpm, pause_seconds, file_path, start_sentence=0):
    if wpm <= 0:
        raise ValueError(INVALID_WPM_MESSAGE)

    sentences = split_sentences(text)
    try:
        for index, sentence in enumerate(sentences[start_sentence:], start=start_sentence):
            save_progress(file_path, index)
            print(f"[第 {index + 1}/{len(sentences)} 句] {sentence}", flush=True)

            sentence_length = len(sentence)
            read_howmanytimes = max(MINREADCOUNT, round(SENTENCE_READ_LENGTH_FACTOR * sentence_length))

            for repeat_index in range(read_howmanytimes):
                speak_sentence(sentence, wpm)
                if repeat_index + 1 < read_howmanytimes and pause_seconds > 0:
                    time.sleep(pause_seconds)

            if pause_seconds > 0:
                time.sleep(pause_seconds)

            if index + 1 < len(sentences):
                input(CONTINUE_PROMPT)

        save_progress(file_path, len(sentences))
    except KeyboardInterrupt:
        print(INTERRUPTED_MESSAGE, flush=True)


def main():
    txt_files = find_txt_files()
    file_path = choose_txt_file(txt_files)
    if file_path is None:
        return 1

    try:
        text = file_path.read_text(encoding=ENCODING)
        if not text.strip():
            print(EMPTY_FILE_MESSAGE, file=sys.stderr)
            return 1

        sentences = split_sentences(text)
        if not sentences:
            print(EMPTY_FILE_MESSAGE, file=sys.stderr)
            return 1

        start_sentence = load_progress(file_path)
        if start_sentence >= len(sentences):
            start_sentence = 0
        if start_sentence > 0:
            print(RESUME_MESSAGE_TEMPLATE.format(start_sentence + 1, len(sentences)))

        print(f"正在以每分钟 {DEFAULT_WPM:g} 个单词的速度朗读 {file_path.name}")
        read_sentences(text, DEFAULT_WPM, DEFAULT_PAUSE_SECONDS, file_path, start_sentence)
    except (UnicodeDecodeError, ValueError) as error:
        print(ERROR_TEMPLATE.format(error), file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())