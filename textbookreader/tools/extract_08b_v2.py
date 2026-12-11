"""Extract grade 8 volume-B (八年级下册) lesson bodies from the official PDF.

Why this exists
---------------
`extract_08b.py` concatenated whole pages, so every lesson swallowed its marginal
annotations, the 预习 block, the 思考·探究·积累 exercises and often the next
lesson too.  The dictation corpus ended up with footnote text inside it and
truncated openings ("们年纪都相仿……" instead of "我们鲁镇的习惯……").

Layout facts (verified by dumping text-visitor matrices)
-------------------------------------------------------
* Body lines run the full text width -- this book is **single column**, so line
  order == block order and we never have to interleave columns.
* Annotation markers (a, b, c...) are drawn as separate runs ~9pt **above** the
  body baseline, so they can be dropped by position.
* The annotation block sits at the bottom of the page: it starts at column 0
  with "<letter> 选自《...》" or "<letter>" followed by "〔词条〕..." at
  `letter_x + 9.3pt`, and every line of it either contains 〔...〕 or continues
  one.
* Furniture: page number (y < 60, digits only), running head (y > 655 with 阅/读
  or "第X单元"), and -- on the first page of a lesson -- the inline head
  "1  社 戏" plus author name, the 预习 block and its ◎ bullets.

Pipeline per page: collect runs -> drop superscripts -> group by baseline ->
drop furniture -> find the first annotation-block line and cut there (a body
line never opens with a bare marker letter) -> clean residuals.

Paragraph structure is not recoverable from the PDF, so the body is emitted as
one sentence per line -- exactly what the site needs.
"""
import json
import re

from pypdf import PdfReader

PDF = 'tools/g8b.pdf'
OUT = 'tools/vol_08b_v2.json'

# title, author, printed start page, printed end page, first-sentence anchor
#
# The anchor is the opening fragment of the lesson's real first sentence.  It
# is needed because a page's header block (title, author, 预习 bullets) is not
# always separable by position: 关雎/石壕吏 titles are typeset *inside* the
# annotation band, and a page break can split a 预习 bullet so its tail lands
# before the bullet.  Matching forwards to a known opening is exact.
LESSONS = [
    ('社戏', '鲁迅', 2, 9, '我们鲁镇的习惯'),
    ('回延安', '贺敬之', 10, 16, '心口呀莫要这么厉害地跳'),
    ('安塞腰鼓', '刘成章', 17, 20, '一群茂腾腾的后生'),
    ('灯笼', '吴伯箫', 21, 24, '虽不像扑灯蛾'),
    ('大自然的语言', '竺可桢 宛敏渭', 30, 33, '立春过后'),
    ('阿西莫夫短文两篇', '艾萨克·阿西莫夫', 34, 39, '不同科学领域之间是紧密相连的'),
    ('月亮是从哪里来的', '卞毓麟', 40, 44, '茫茫太空中'),
    ('时间的脚印', '陶世龙', 45, 49, '时间一年一年地过去'),
    ('桃花源记', '陶渊明', 62, 65, '晋太元中'),
    ('小石潭记', '柳宗元', 66, 67, '从小丘西行百二十步'),
    ('核舟记', '魏学洢', 68, 70, '明有奇巧人'),
    ('《诗经》二首', '', 71, 73, '关关雎鸠'),
    ('最后一次讲演', '闻一多', 85, 88, '这几天，大家晓得'),
    ('敬业与乐业', '梁启超', 89, 94, '我这题目'),
    ('应有格物致知精神', '丁肇中', 95, 98, '我非常荣幸地接受'),
    ('我一生中的重要抉择', '王选', 99, 103, '我在五年前脱离技术第一线'),
    ('壶口瀑布', '梁衡', 110, 113, '壶口在晋陕两省的边境上'),
    ('在长江源头各拉丹冬', '马丽华', 114, 118, '走向各拉丹冬'),
    ('登勃朗峰', '马克·吐温', 119, 122, '前往勃朗峰的途中'),
    ('一滴水经过丽江', '阿来', 123, 126, '我是一片雪'),
    ('《庄子》二则', '', 134, 136, '北冥有鱼'),
    ('《礼记》二则', '', 137, 139, '虽有嘉肴，弗食'),
    ('马说', '韩愈', 140, 141, '世有伯乐'),
    ('唐诗三首', '', 142, 145, '暮投石壕村'),
]

INDEX_OFFSET = 6  # printed page N == pdf index N+6 (verified on p.62 -> idx 68)

HANZI = re.compile(r'[\u4e00-\u9fff]')
MARKER = re.compile(r'^(?:[a-z]|@\d+|\d{1,2})$')
LINE_TOL = 2.0
# A line that opens the marginal annotation block.  Deliberately narrow: a
# body line may legitimately *start* with a marker letter left over from an
# inline note ("b " grafted onto the next sentence on reflow), so requiring
# 选自 / 〔...〕 / 语出 keeps that from cutting the lesson short.
NOTE_HEAD = re.compile(r'^(?:[a-z]|@\d+)\s*(?:选自|〔|\[|语出|据《)')
# a line that only leans on a nested parenthesis, e.g. "a （选自《…》" -- not a body start
NOTE_TAIL = re.compile(r'(年版）。|页）。|年版，|有删节|略有改动|孟庆任译)')
NOTE_HEAD_LOOSE = re.compile(r'^(?:[a-z]|@\d+)\s*（[^）]{0,4}(?:选自|语出|〔)')


def hanzi_count(s):
    return len(HANZI.findall(s))


# ---------------------------------------------------------------- run collection
def page_runs(page):
    runs = []

    def visit(text, cm, tm, font_dict, font_size):
        if not text or not text.strip():
            return
        runs.append({'y': tm[5], 'x': tm[4], 'text': text})

    page.extract_text(visitor_text=visit)
    return runs


def drop_superscripts(runs):
    """Annotation markers are 1-char latin runs drawn as superscripts."""
    body = [r for r in runs if not (MARKER.match(r['text'].strip()) and len(r['text'].strip()) <= 3)]
    if not body:
        return runs
    return body


def group_by_baseline(runs):
    runs = sorted(runs, key=lambda r: -r['y'])
    groups = []
    for r in runs:
        if groups and abs(groups[-1]['y'] - r['y']) <= LINE_TOL:
            groups[-1]['runs'].append(r)
        else:
            groups.append({'y': r['y'], 'runs': [r]})
    for g in groups:
        g['runs'].sort(key=lambda r: r['x'])
        g['x'] = g['runs'][0]['x']
        g['text'] = ''.join(r['text'] for r in g['runs'])
    return groups


def is_furniture(g):
    t = g['text'].strip()
    if not t:
        return True
    if re.fullmatch(r'\d{1,3}', t) and g['y'] < 60:
        return True
    if g['y'] > 655 and ('阅' in t or '读' in t) and hanzi_count(t) <= 6:
        return True
    if re.fullmatch(r'第[一二三四五六七八]单元', t.replace(' ', '')):
        return True
    if re.fullmatch(r'\d{1,3}\s*第[一二三四五六七八]单元', t):
        return True
    return False


def clean_text(text):
    t = text.replace('\u3000', '').replace('\n', ' ').strip()
    t = re.sub(r'@\d+', '', t)
    # annotation markers that share the body baseline: "晋太元b 中，", "青树翠蔓k"
    t = re.sub(r'(?<=[\u4e00-\u9fff])[a-z](?=[\s\u4e00-\u9fff，。、；：？！”’])', '', t)
    t = re.sub(r'(?<=[\u4e00-\u9fff])[a-z]$', '', t)
    # the typesetter's hair space after closing quotes
    t = re.sub(r'(?<=[”’》）])\s+(?=[\u4e00-\u9fff])', '', t)
    t = re.sub(r'\s{2,}', ' ', t)
    return t.strip()


def page_rows(page):
    """Group one page's text into visual rows.

    Rows are found **geometrically** (runs sharing a baseline within 1.5pt),
    never by paint order: on 文言文 pages the typesetter interleaves the
    annotation letters with the body fragments so that the same baseline is
    touched many times ("晋太元" / marker "b" / "中，武陵" / marker "c" ...).
    Sorting the runs of a row by x rebuilds the line correctly.

    The note block uses two side-by-side columns whose baselines can coincide
    within 0.15pt, so runs are additionally split whenever the horizontal gap
    between neighbours exceeds 12pt (an inter-column gutter is >= 40pt, a
    normal inter-character gap is < 6pt).

    Returns [{'y': float, 'segments': [text, ...]}] top to bottom; each segment
    is one column of that baseline.
    """
    runs = []

    def visit(text, cm, tm, font_dict, font_size):
        if not text or not text.strip():
            return
        # page foot furniture: printed page number, "阅读 第X单元"
        if tm[5] <= 50:
            return
        for i, part in enumerate(text.split('\n')):
            if part.strip():
                runs.append({'y': round(tm[5], 1), 'x': tm[4], 'text': part})

    page.extract_text(visitor_text=visit)

    rows, cur = [], []
    for r in sorted(runs, key=lambda r: -r['y']):
        if cur and abs(cur[-1]['y'] - r['y']) <= 1.5:
            cur.append(r)
            continue
        if cur:
            rows.append(cur)
        cur = [r]
    if cur:
        rows.append(cur)

    out = []
    for row in rows:
        row.sort(key=lambda r: (r['x'], -r['y']))
        # Concatenate neighbours whose horizontal gap is a normal
        # inter-character gap.  Only a very wide gap starts a new segment --
        # that is how the two annotation columns are told apart (their gutter
        # is >= 45pt, while a body line can index ~13pt between a character
        # and a trailing comma, so anything below 120pt must stay glued).
        segs, seg_x, buf, buf_x, last_end = [], [], [], None, None
        for r in row:
            if last_end is not None and r['x'] - last_end > 120.0:
                segs.append(''.join(buf))
                seg_x.append(buf_x)
                buf, buf_x = [], None
            if not buf:
                buf_x = r['x']
            buf.append(r['text'])
            last_end = r['x']
        if buf:
            segs.append(''.join(buf))
            seg_x.append(buf_x)
        # a segment holding only annotation letters ("ij", "b") is not text
        pairs = [(t, x) for t, x in zip(segs, seg_x)
                 if t.strip() and not re.fullmatch(r'(?:[a-z]|@\d+)+', re.sub(r'\s', '', t))]
        if pairs:
            out.append({'y': row[0]['y'], 'x': row[0]['x'],
                        'segments': [t for t, _ in pairs],
                        'seg_x': [x for _, x in pairs]})
    return out


def note_rows(rows):
    """Indices of rows that belong to the page-foot annotation block.

    Facts that make this work on every page of this book:

    * the note block always occupies the **foot** of the page: its baselines
      run from the topmost note down to y ~ 91, at a 15pt pitch, while the
      body is set at a 21pt pitch;
    * on 文言文 pages the body is painted first, so the body sits *above* the
      note block (y >= 321) -- the notes are added afterwards into the space
      left free at the foot.  Therefore notes must be removed by y-value, and a
      plain "cut below y0" rule would delete the body instead.
    """
    ys = [r['y'] for r in rows if r['y'] > 50]      # skip page number / 单元
    if not ys:
        return set()
    # runs of baselines at (roughly) the 15pt note pitch; a run is the note
    # block if it reaches the page foot
    runs, run = [], []
    for y in ys:
        if run and run[-1] - y > 17.5:
            runs.append(run)
            run = []
        run.append(y)
    if run:
        runs.append(run)
    band = None
    for r in reversed(runs):
        if r[-1] < 120 and len(r) >= 2:
            band = r
            break
    if not band:
        return set()
    lo, hi = band[-1], band[0]
    keep = set()
    inband = [(i, r) for i, r in enumerate(rows)
              if lo - 0.6 <= r['y'] <= hi + 0.6]
    for i, r in inband:
        txt = ''.join(r['segments'])
        # Inside the band, notes occupy two side-by-side columns whose left
        # edges are far right of the text column (《诗经》 verse at x=110 vs
        # notes at x>=276; 唐诗 verse at x=78 vs notes at x>=297).
        if r.get('x', 0) >= 270 or '〔' in txt:
            keep.add(i)
            continue
        # A wrapped continuation of a note starts at the *left* edge of a
        # column, directly below a note line ("系，使之和睦相亲。 ⌗ 修，修
        # 治（使趋于完善）。").  Its predecessor is a kept note row.
        prev = rows[i - 1] if i else None
        if prev is not None and abs((prev['y'] - r['y']) - 15.0) <= 1.5 \
                and (i - 1) in keep:
            keep.add(i)
    # A marker hanging above the band's top line belongs to it too -- but only
    # if that row holds nothing but marker letters.  On 文言文 pages the body's
    # own marker rows sit 5.7pt above body text (y=390.2 above y=384.5) and
    # must never be swallowed here, so the band's top line also has to be a
    # real note row (the band already is, by construction).
    for i, r in enumerate(rows):
        if i in keep or not (0 < r['y'] - hi <= 6.4):
            continue
        txt = ''.join(r['segments'])
        if re.fullmatch(r'(?:[a-z]|@\d+)+', re.sub(r'\s', '', txt)):
            keep.add(i)
    return keep


NOTE_OPEN = re.compile(r'^(?:[a-z]|@\d+)\s*(?:选自|〔|\[|语出|据《|（[^）]{0,6}选自)')


def page_body(page, title='', author='', anchor=None, is_first=False):
    """Body text lines of one page, top to bottom, notes / furniture removed."""
    title_key = re.sub(r'\s', '', title).replace('《', '').replace('》', '')
    author_key = re.sub(r'\s', '', author)
    rows = page_rows(page)
    notes = note_rows(rows)

    out = []
    stopped = False
    for i, row in enumerate(rows):
        if stopped:
            break
        if i in notes:
            continue
        # A row can carry the body on the left and a note column on the right
        # (唐诗: verse at x=54 with "e〔何所营〕做什么用。" at x=292).  Only
        # treat the right-hand segments as notes when the row really holds
        # annotation text; otherwise a ragged right-aligned body line
        # (社戏: closing quotes at x=395) would be dropped as a note.
        note_row = any('〔' in s or re.match(r'^(?:[a-z]|@\d+)\s*(?:选自|语出)', s)
                       for s in row['segments'])
        for j, raw in enumerate(row['segments']):
            if note_row and row.get('seg_x') and row['seg_x'][j] >= 270:
                continue
            t = raw.replace('\u2002', ' ').strip()
            tight = re.sub(r'\s', '', t)
            if not tight:
                continue
            if re.fullmatch(r'\d{1,3}', tight):
                continue
            if re.match(r'^阅\s*读', tight):
                continue
            if re.fullmatch(r'\d{1,3}阅\s*读', tight):
                continue
            if re.fullmatch(r'^第[一二三四五六七八]单元', tight):
                continue
            if re.fullmatch(r'(?:[a-z]|@\d+)', tight):
                continue
            bare = re.sub(r'^\d{1,3}', '', tight)
            if title_key and bare.replace('　', '') == title_key:
                continue
            if title_key and bare.endswith(title_key) and len(bare) <= len(title_key) + 3:
                continue
            if author_key and tight == author_key:
                continue
            if ('思考' in tight and '探究' in tight) or tight.startswith('阅读综合实践') \
                    or re.fullmatch(r'读读写写|积累拓展', tight):
                stopped = True
                break
            if re.fullmatch(r'预\s*习|阅读提示|读读写写|思考探究|积累拓展|阅读', tight):
                continue
            out.append(tight)
    return drop_prep(out, anchor if is_first else None)


LEADIN = re.compile(r'(带着|结合|通读|快速浏览|朗读|诵读|默读|借助|搜集|查找|了解|感受|体会|思考|讨论|说说|想一想)')


def _is_leadin(line):
    """A 预习 tail such as "……带着这个问题通读全文，了解课文的主要内容。" """
    return bool(LEADIN.search(line)) and len(line) <= 40


def drop_prep(lines, anchor=None):
    """Drop the 预习/front-matter at the head of a lesson.

    `anchor` is an explicit first-sentence fragment supplied per lesson in
    LESSONS.  Everything before the line containing it is discarded, which is
    exact and immune to layout variation (titles and authors sometimes get
    typeset inside the annotation band, and a page break can split a 预习
    bullet so its tail arrives before the bullet itself).

    Without an anchor, fall back to dropping a leading run of ◎ bullets and
    their wrapped tails.
    """
    if anchor:
        # The anchor may span several physical lines (文言文 lines are short
        # fragments: "虽有嘉肴" / "虽有嘉肴" / "，弗食，不知其旨"), so match it
        # against the running concatenation and keep from the line where it
        # starts.
        acc = ''
        starts = []
        for t in lines:
            starts.append(len(acc))
            acc += re.sub(r'\s', '', t)
        pos = acc.find(re.sub(r'\s', '', anchor))
        if pos < 0:
            return lines
        for i, st in enumerate(starts):
            if st + len(re.sub(r'\s', '', lines[i])) > pos:
                return lines[i:]
        return lines

    idx = next((i for i, t in enumerate(lines[:12]) if t.startswith('◎')), None)
    if idx is None:
        return lines
    i = idx
    for _ in range(14):
        if i >= len(lines):
            break
        t = lines[i]
        if t.startswith('◎'):
            i += 1
            continue
        nxt = lines[i + 1] if i + 1 < len(lines) else ''
        if nxt.startswith('◎') or _is_leadin(t):
            i += 1
            continue
        break
    return lines[i:]


# -------------------------------------------------------------- lesson assembly
# Sentence-final punctuation in this corpus.  文言文 pages are set with the
# punctuation on the *next* physical line ("取道" / "，下见小潭"), so joining by
# lines (not by '' ) is essential.
TERM = '。！？；…'


def join_lines(lines):
    """Concatenate physical lines into paragraphs, dropping no punctuation.

    A physical line that ends mid-sentence must be joined to the next with no
    separator; a line that already ends a sentence is kept as its own unit.
    """
    para, out = [], []
    for t in lines:
        para.append(t)
        if re.search(r'[。！？…]$', t):
            out.append(''.join(para))
            para = []
    if para:
        out.append(''.join(para))
    return out


def split_sentences(text):
    """Split a paragraph into dictation units on terminal punctuation."""
    parts = re.split(r'(?<=[。！？…])', text)
    out = []
    for p in parts:
        p = p.strip()
        if not p:
            continue
        if out and hanzi_count(p) <= 3 and not re.search(r'[。！？…]$', out[-1]):
            out[-1] += p
        else:
            out.append(p)
    return [s for s in out if hanzi_count(s) >= 2]


EX_HEAD = re.compile(r'(?:^|[。！？…"”])\s*[一二三四五六七八九十]\s*[^，。]{0,16}[。？：]')
EX_ITEM = re.compile(r'(?:^|[。！？…"”])\s*(?:[一二三四五六七八九十]|[1-4]\.)\s*[^，。]{0,16}[。？：]')


def strip_exercises(lines):
    """Cut the 思考·探究·积累 / 阅读综合实践 section off the tail.

    The section header itself is reliable ("思考·探究·积累" mid-line), but on a
    few pages it is dropped, leaving the exercise items attached to the body.
    The fallback therefore demands *evidence that the outline continues*: the
    candidate item must be followed by at least two more numbered items.  A
    single "一 " inside a narrative (社戏: "一出门，便望见月下的平桥内…") never
    qualifies.
    """
    for i, t in enumerate(lines):
        if ('思考' in t and '探究' in t) or t.startswith('阅读综合实践'):
            return lines[:i]
    total = sum(len(x) for x in lines)
    acc = 0
    for i, t in enumerate(lines):
        acc += len(t)
        if acc < total * 0.5:
            continue
        if not EX_HEAD.search(t):
            continue
        rest = ''.join(lines[i:])
        if len(EX_ITEM.findall(rest)) >= 3:
            return lines[:i]
    return lines


def to_sentences(lines):
    lines = strip_exercises(lines)
    body = ''.join(join_lines(lines))
    body = re.sub(r'\s+', '', body)
    return split_sentences(body)


def normalize_line(line):
    """Remove annotation markers that share a body baseline or lead a line."""
    t = line
    # trailing marker glued to a word: "如外人a" / "青树翠蔓k"
    t = re.sub(r'(?<=[\u4e00-\u9fff])[a-z]$', '', t)
    # leading marker: "a大惊，问所从来" (marker painted on its own line before)
    t = re.sub(r'^[a-z](?=[\u4e00-\u9fff，。、；：？！”’])', '', t)
    # dangling marker at line start followed by punctuation: "，"
    t = re.sub(r'@\d+', '', t)
    return t


def extract_lesson(reader, title, author, start, end, anchor=None):
    """Collect the lesson body across its pages.

    The last page of a lesson carries 思考·探究·积累 / 读读写写, and on some
    pages that header is painted *above* the remaining body rows, so a
    per-page "break" is not enough -- once the exercise section starts, no
    later page can add body text.  Stop the whole lesson there.
    """
    body = []
    for p in range(start, end + 1):
        idx = p + INDEX_OFFSET
        if idx >= len(reader.pages):
            break
        page = reader.pages[idx]
        rows = page_rows(page)
        has_header = any(
            ('思考' in s and '探究' in s) or s.startswith('阅读综合实践')
            or re.fullmatch(r'读读写写|积累拓展', re.sub(r'\s', '', s))
            for row in rows for s in row['segments']
        )
        # page_body stops *at* the header row, so everything painted above it
        # (桃花源记 ends "遂无问津者。" just above 思考·探究·积累) is kept.
        body.extend(page_body(page, title, author, anchor,
                              is_first=(p == start)))
        if has_header:
            break
    body = [normalize_line(x) for x in body]
    body = [x for x in body if x and hanzi_count(x) > 0]
    sents = to_sentences(body)
    return {'title': title, 'author': author, 'text': '\n'.join(sents), 'index': start}


def main():
    reader = PdfReader(PDF)
    results = []
    for spec in LESSONS:
        r = extract_lesson(reader, *spec)
        results.append(r)
        print(f"{r['title']:<22} {len(r['text']):>6}")
        print('    ', r['text'][:80].replace('\n', ' | '))
        print('  …  ', r['text'][-60:].replace('\n', ' | '))
    with open(OUT, 'w', encoding='utf-8') as fh:
        json.dump(results, fh, ensure_ascii=False, indent=1)
    print('\nwrote', OUT)


if __name__ == '__main__':
    main()
