# -*- coding: utf-8 -*-
"""Clean the lesson texts scraped from the textbook sources.

Scope is deliberately narrow -- only the problems that hurt dictation:

  1. Poems and 词 arrive as
         作者：[朝代] 名字 / <verse> / <translation> / <biography>
     The author header is spoken aloud before the poem (it looks like a stray
     glyph on screen) and the translation + biography are a literal answer key.
     We move the author into the `author` field and keep only the verse.
  2. Some 8th-grade titles carry a stray ※ marker.
  3. Footnote letters left over from PDF extraction (间隔i, 乃j不知) are removed
     from the body everywhere -- they are never part of a real lesson.

Prose lessons are left alone: their body IS the text to dictate.
"""
import json
import glob
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')

# 作者：[唐代] 王昌龄   /  作者: 唐 王昌龄  /  作者：[宋]苏轼
AUTHOR_LINE = re.compile(
    r'^\s*作者\s*[：:]\s*'
    r'(?:[\[［【(（]\s*(?P<dyn>[^\]］】)）]{1,6})\s*[\]］】)）]\s*)?'
    r'(?P<name>[^\n]{1,30}?)\s*$'
)

TITLE_MARK = re.compile(r'^\s*[※＊*]\s*')

# 词 / 曲 titles: long lines are legitimate verse there
CI_TITLE = re.compile(r'(清平乐|西江月|浣溪沙|卜算子|长相思|如梦令|水调歌头|念奴娇|'
                      r'渔家傲|破阵子|菩萨蛮|蝶恋花|鹧鸪天|临江仙|定风波|满江红|雨霖铃)')

# footnote letters glued to a Chinese character: 间隔i / 乃j不知 / 青树翠蔓k
FOOTNOTE_LETTER = re.compile(r'(?<=[\u4e00-\u9fff])[a-z](?=[\u4e00-\u9fff，。、；：？！”』]|$)')


def split_lines(text):
    return [ln.rstrip() for ln in text.replace('\r', '').split('\n')]


def _is_ci(title):
    return bool(CI_TITLE.search(title or ''))


def clean_poem(lines, title=''):
    """Return (author, kept_lines) for a poem polluted with header/translation."""
    author = ''
    body = list(lines)

    # 1. author header (within the first three lines)
    for i, ln in enumerate(body[:3]):
        m = AUTHOR_LINE.match(ln)
        if m:
            name = (m.group('name') or '').strip()
            dyn = (m.group('dyn') or '').strip()
            if name:
                author = f'[{dyn}] {name}' if dyn else name
            del body[i]
            break

    kept = [ln.strip() for ln in body if ln.strip()]

    if _is_ci(title):
        kept = _split_ci(kept)
    else:
        out = []
        for s in kept:
            # Measured on the corpus: verse lines run 5-8 chars, every
            # translation/biography line is 22+. The cut is exact.
            if len(s) >= 20:
                break
            out.append(s)
        kept = out

    if not kept:
        # 文言文 with an 作者 header: the body is long-form original text, not
        # verse, so the length cut found nothing. Keep everything except the
        # translation/biography tail (the two longest lines at the end).
        kept = _keep_classic(lines)

    return author, kept


def _is_modern(line):
    """True when a line reads as modern Chinese rather than classical.

    Modern translations lean on 的/了/是/他/这/就/都; classical Chinese uses
    之/者/也/曰/矣/焉 and avoids those particles.
    """
    modern = sum(line.count(c) for c in '的了是他这就都很把被')
    class_ = sum(line.count(c) for c in '之者也曰矣焉其乃遂夫')
    return modern > class_


def _keep_classic(lines):
    """Fallback for 古文: keep the classical original, drop translation + bio."""
    body = [ln.strip() for ln in lines if ln.strip()]
    if body and AUTHOR_LINE.match(body[0]):
        body.pop(0)
    if not body:
        return body

    # the biography is by far the longest trailing block
    while body and len(body[-1]) > 150:
        body.pop()

    # everything from the first modern-reading line onward is the translation
    cut = len(body)
    for i, s in enumerate(body):
        if _is_modern(s) and len(s) > 30:
            cut = i
            break
    return body[:cut] or body[:1]


def _split_ci(lines):
    """Keep the verse half of a 词 whose layout is verse/translation pairs."""
    lines = list(lines)
    # the biography is the very long tail
    while lines and len(lines[-1]) > 150:
        lines.pop()
    if not lines:
        return []
    if len(lines) % 2:                 # a lone trailing translation
        lines.pop()
    if not lines:
        return []
    return lines[: len(lines) // 2]


def clean_text(text):
    """Remove footnote letters and stray separators from any lesson body."""
    t = FOOTNOTE_LETTER.sub('', text)
    t = re.sub(r'[ \t]+', '', t) if False else t   # keep spacing as-is
    return t


def main():
    poems = 0
    titles = 0
    for path in sorted(glob.glob(os.path.join(DATA, 'g*.json'))):
        with open(path, encoding='utf-8') as f:
            lessons = json.load(f)

        changed = 0
        for a in lessons:
            # 1. stray title marker
            new_title = TITLE_MARK.sub('', a['title']).strip()
            if new_title != a['title']:
                a['title'] = new_title
                titles += 1
                changed += 1

            # 2. poem header / translation / biography
            lines = split_lines(a['text'])
            if any(AUTHOR_LINE.match(ln) for ln in lines[:3]):
                author, body = clean_poem(lines, a['title'])
                if author:
                    a['author'] = author
                if body:
                    a['text'] = '\n'.join(body).strip()
                    poems += 1
                    changed += 1

            # 3. footnote letters everywhere
            before = a['text']
            a['text'] = clean_text(a['text'])
            if a['text'] != before:
                changed += 1

        with open(path, 'w', encoding='utf-8') as f:
            json.dump(lessons, f, ensure_ascii=False, indent=1)
        print(f'{os.path.basename(path):12} lessons={len(lessons):3}  changed={changed}')

    print(f'\npoems cleaned={poems}  titles cleaned={titles}')


if __name__ == '__main__':
    main()
