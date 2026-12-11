#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Turn a lesson's PDF pages into clean body text.

What a page contains
--------------------
Four things at once: the lesson body, its title block, margin questions (旁批)
in a narrow right-hand gutter, and a footnote block (注释) -- sometimes below
the body as two columns, sometimes beside the first few body lines on the
right. Layout mode returns all of it in the correct reading order, so the
*order* is trustworthy but the *selection* is not.

Coordinates are not usable: this PDF shifts its geometry per chapter (one page
sets the body flush at x=77, the next indents it to x=198) and splits one
printed line across two baselines a point apart. They are used only to find
where a line starts.

Three rules separate the body
-----------------------------
1. Body lines start at the page's left margin. Layout mode preserves that
   indent as leading spaces, so min(indent) per page is the margin; a margin
   question starts far to the right and is out of range.

2. A note beside the body is separated by the gutter -- a space run of 15 to
   22 columns. Justification inside the body never exceeds 14 columns (that
   is the widest possible tear around a lone comma). So GUTTER = 15 cuts a
   printed line into body and note pieces. But justification also produces
   wide runs:

       `整个黑首道上，到处瀑布` + 14 spaces + `倾泻，轰鸣作响。`
       `雪穹顶骤然映入` + 17 spaces + `眼帘，日照其上…`

   Both of those are body. What tells them apart is completeness: a justified
   body line fills the measure, so its body must be at least MEASURE_LOW of
   it. When the first piece already reaches that width it *is* the body and
   the rest is a note; when it does not, the body continues after the gap.

3. The footnote block is set a point smaller, so its space runs are shorter
   and its lines are invisible to rule 2. It gives itself away textually
   (`a 选自《…`, `a〔…`, `@7 〔虞山王…`) and by living below the body: once
   it opens, nothing below it on that page belongs to the lesson.

What the rules still cannot reconstruct: a 旁批 that falls *between* two
pieces of body on the same printed line leaves the two halves with no room
to be told apart by width. Those are patched by exact text in SPLICES.

Usage:
    python tools/pdfread.py --text 125-128 --after 马克·吐温 --title 登勃朗峰
    python tools/pdfread.py --layout 125         # see the raw lines
"""
import io
import os
import re
import sys

from pypdf import PdfReader

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PDF = os.path.join(ROOT, 'tools', 'g8b.pdf')

# First word of every block that follows a lesson body.
SECTION_WORDS = ('思考·探究·积累', '读读写写', '阅读提示', '积累拓展', '名著导读',
                 '课外古诗词诵读', '写作', '口语交际', '综合性学习')

GUTTER = 15         # spaces: narrower than this is justification, wider is a note
MEASURE_LOW = 0.65  # a line reaching this fraction of the measure is justified
MARGIN_TOL = 6      # cols: how far a body line may be indented past the margin
CLAUSE_END = '，。！？；：、”』）》'


def layout(page):
    """[(indent, text)] for the page, in reading order."""
    out = []
    for line in page.extract_text(extraction_mode="layout").split('\n'):
        s = line.rstrip()
        if s.strip():
            out.append((len(s) - len(s.lstrip()), s.strip()))
    return out


def is_section(text):
    return any(w in text for w in SECTION_WORDS)


FOOTNOTE = re.compile(r'^(?:@?\d+|[a-z])\s*(?:选自《|〔)')


def is_footnote_open(text):
    return bool(FOOTNOTE.match(text))


def body_pieces(text, measure):
    """Body fragments of a layout line, with the note pieces dropped.

    Returns the body as consecutive fragments: a single element when the note
    sat entirely to the right of the body, two or more when a note fell inside
    the line and the body resumes after it.
    """
    parts = [p for p in (p.strip() for p in re.split(r' {%d,}' % GUTTER, text)) if p]
    # Fragment 0 is always the body: on a page whose lines are all short
    # (indented title + footnote block) the measure is far wider than the body
    # column, so the completeness test below would otherwise misfire; and a
    # note beside the body can only follow it in reading order.
    if len(parts) <= 1:
        return parts

    # The test is on the first fragment alone -- a note beside the body can
    # only follow it, so if that fragment already fills the measure the rest
    # is the note. Testing the accumulated length instead would cut a body
    # that merely opens with a short line (`卧右膝，` ... `诎p 右臂支船，`)
    # because the body really does continue past the gutter there.
    if len(text) >= MEASURE_LOW * measure and len(parts[0]) >= MEASURE_LOW * measure:
        return parts[:1]
    return parts


# Some lessons print a section heading *below* the title and only then start
# the body: 核舟记 opens with 阅读提示, then the title, then the story. `after`
# names the title line, so those blocks fall after it and would otherwise be
# kept. Maps lesson -> the leading lines to drop, in order, before the body.
SKIP_AFTER_TITLE = {
    '核舟记': [
        '阅读提示',
        '一个长不盈寸', '人赞叹。本文', '理解内容的基础上',   # 阅读提示 body
        '中轩敞者为舱', '卷，如有所语',                    # lost at the page break
    ],
}


def page_fragments(page, after=None, stop=True, title=None):
    """[[fragment, ...]] -- one entry per body line of the page."""
    lines = layout(page)
    if not lines:
        return []
    margin = min(ind for ind, _ in lines)
    measure = max(len(t) for _, t in lines)

    start = 0
    if after:
        # exact-ish match, so the author's name broken across a line in the
        # footnote block (魏学 / 洢) is not mistaken for the title
        hit = next((i for i, (_, t) in enumerate(lines)
                    if after in t and len(t) <= len(after) + 2), None)
        if hit is None:
            return []
        start = hit + 1

    # front matter printed after the title: its heading, then its prose
    pending = list(SKIP_AFTER_TITLE.get(title, ()))
    out = []
    for ind, text in lines[start:]:
        if pending:
            pending.pop(0)
            continue
        if is_section(text):
            break
        if stop and is_footnote_open(text):
            break
        if ind <= margin + MARGIN_TOL:
            frags = body_pieces(text, measure)
            if frags:
                out.append(frags)
    return out



def clean(text):
    text = re.sub(r'@\d+', '', text)
    # a lone footnote superscript wedged between characters: "相望a 焉"
    text = re.sub(r'(?<=[\u4e00-\u9fff])[a-z]{1,3}(?=[\u4e00-\u9fff\u3000-\u303f])', '', text)
    text = re.sub(r'(?<=[\u3000-\u303f])[a-z]{1,3}(?=[\u4e00-\u9fff])', '', text)
    text = re.sub(r'[\u00a0\u2002\u2003]', '', text)
    return text


# Lines where the width rules cannot win. A 旁批 that falls inside a printed
# line of *short* body leaves two body-length halves with no distinguishing
# run between them (`虽有颠簸之苦，` + gutter + note + gutter +
# `那车王果然信守诺言——` + gutter + note). These are transcribed from the
# page: key is the lesson, value maps what the rules produce to what the page
# actually prints. Removing a note leaves ''.
# Some 旁批 sit inside a *short* printed line, between two fragments of body
# with nothing but justification space around them -- `我们可在` + gutter +
# note + gutter + ... No width test can tell those halves from prose, so each
# is transcribed from the page: key is the lesson, value maps the joined text
# the rules produce to the text the page prints. Applied in order, and only to
# the region before the first body line that already reads correctly.
# A 旁批 that falls *inside* a short printed line leaves two fragments of
# body with nothing but justification between them, and a note page break can
# leave a body line with its own tail appended. Neither is recoverable from
# widths, so both are transcribed from the page as regexes over the joined
# text. `\s*` is used wherever the PDF may or may not justify.
SPLICES = {
    '登勃朗峰': [
        # 旁批 “为什么作者认为骑骡乘车的游客“可怜可悯”？“
        (r'我们可在\s*为什么作者认为\s*', '我们可在'),
        (r'可那些人不行。既\s*骑骡乘车的游客“可\s*然花了钱', '可那些人不行。既然花了钱'),
        (r'物有所值。\s*怜可悯”？\s*', '物有所值。'),
        (r'骑骡子的——\s*因而', '骑骡子的——因而'),

        # 旁批 “山为什么会随“我们”拾级而上而“愈升愈高”？你有过类似的体验吗？“
        (r'骤然映入\s*“我们”拾级而上而\s*眼帘', '骤然映入眼帘'),
        (r'已目睹了\s*“愈升愈高”？你有过\s*被称为', '已目睹了被称为'),
        (r'的勃朗峰。我们拾级\s*g? ?而类似的体验吗？\s*仰面遥望', '的勃朗峰。我们拾级仰面遥望'),

        # 旁批 “仰面遥望，满目华彩，变幻无穷。“
        (r'仰面遥望，满目\s*彩霞满天', '仰面遥望，满目彩霞满天'),
        (r'那朵朵白云精\s*华彩，变幻无穷。\s*美柔细', '那朵朵白云精美柔细'),

        # 旁批 “这里联想到肥皂泡，抒发了什么感慨？“
        (r'五光十色中的粉红\s*这里联想到肥皂\s*及它们的无穷变幻', '五光十色中的粉红及它们的无穷变幻'),
        (r'肥皂泡中看\s*泡，抒发了什么感慨？\s*到的一切', '肥皂泡中看到的一切'),

        # 旁批 “旅途中不只有风景，奇人奇事亦可乐也。“
        (r'如此颠簸，我\s*旅途中不只有风\s*生平从未有过', '如此颠簸，我生平从未有过'),
        (r'几处路面，\s*景，奇人奇事亦可\s*但我们不停不歇', '几处路面，但我们不停不歇'),
        (r'速度，疾驰\s*乐也。\s*向前', '速度，疾驰向前'),

        # 旁批 “虽有颠簸之苦，也有意外之喜。“ and the car-king sentence:
        # the page prints 像疾风般赶上并超 / 过了… with the note cutting in
        (r'虽有颠簸之苦，\s*那车王果然信守诺言——像疾风般赶上并超\s*不测之险，也有意外'
         r'\s*过了那长长的游客车队。结果，到达沙蒙尼旅馆\s*之喜。',
         '虽有颠簸之苦，那车王果然信守诺言——像疾风般赶上并超越了那长长的游客车队。'
         '结果，到达沙蒙尼旅馆后，'),

        # 旁批 “那朋友自称“勃朗队长”，要 / 求我们和他一同登山” shares its
        # line with the body, so the continuation is a duplicate
        (r'勃朗队长”，\s*要\s*求我们和他一同登山', '勃朗队长”，求我们和他一同登山'),
        (r'37 ?次。\s*除他外，他', '37次。除他外，他'),
        (r'他朋友也是法国人，\s*说的却是德语——但\s*标点系统毫无两样',
         '他朋友也是法国人，标点系统毫无两样'),
    ],
    '核舟记': [
        # page 74 closes with 中轩敞者为舱 l，箬篷m 覆之。旁 and page 75
        # opens with 开小窗…, but page 75's own footnote block runs down the
        # right of the first two lines, so the body's continuation (printed in
        # the left column) has to be supplied here
        (r'箬篷m 覆之。\s*旁\s*闭之，则右刻', '箬篷m 覆之。旁开小窗，左右各四，共八扇。启窗而观，'
         '雕栏相望a 焉。闭之，则右刻'),
        (r'诎p 右臂支船，\s*舟尾横卧一楫。\s*木，\s*右手攀右趾',
         '诎p 右臂支船，而竖其左膝，左臂挂念珠q 倚之——珠可历历数r 也。'
         '舟尾横卧一楫。楫左右舟子s 各一人。居右者椎髻t 仰面，左手倚一衡u'
         '木，右手攀右趾'),
    ],
}


def lesson(pages, after=None, stop_on_footnote=True, title=None, join=''):
    """Body text of a lesson, stitched from its page fragments.

    `join` is text already known to sit at a page break that rule 1 cannot
    bridge -- e.g. when the footnote block opens before the body finishes on
    the previous page.
    """
    reader = PdfReader(PDF)
    chunks = [join] if join else []
    for n, pi in enumerate(pages):
        for f in page_fragments(reader.pages[pi],
                                after=after if n == 0 else None,
                                stop=stop_on_footnote,
                                title=title if n == 0 else None):
            f = [clean(x) for x in f if clean(x)]
            if f:
                head = f[0]
                # a note that cut the body in two leaves the tail as the
                # continuation, unless the head already ended a clause
                if len(f) > 1 and head[-1:] not in CLAUSE_END:
                    head += f[-1]
                chunks.append(head)
    text = ''.join(chunks)
    text = re.sub(r'[ \u3000]+', ' ', text)
    for pattern, right in SPLICES.get(title or '', ()):
        text = re.sub(pattern, right, text)
    return text


def sentences(text):
    """Split prose into sentences, keeping each closing punctuation mark."""
    text = re.sub(r'\s+', '', text)
    parts = re.findall(r'[^。！？]*[。！？]+[”』》]?|[^。！？]+$', text)
    return [p for p in (x.strip() for x in parts) if p]


if __name__ == '__main__':
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
    argv = sys.argv[1:]

    def arg(name, default=None):
        return argv[argv.index(name) + 1] if name in argv else default

    if '--text' in argv:
        a, _, b = arg('--text').partition('-')
        pages = list(range(int(a), int(b or a) + 1))
        body = lesson(pages, after=arg('--after'), title=arg('--title'),
                      join=arg('--join', ''))
        print(body)
        print()
        print('---- sentences ----')
        for s in sentences(body):
            print(s)
    else:
        nums = [int(x) for x in argv if x.isdigit()]
        reader = PdfReader(PDF)
        for pi in nums or [125]:
            print(f'===== PAGE {pi} =====')
            for ind, text in layout(reader.pages[pi]):
                print(f'{ind:3d} |{text[:70]}')
            print()
