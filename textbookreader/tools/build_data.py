"""Build site data: books.json (article list) + data/vol_*.json (article text + characters)."""
import json
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, 'tools')
OUT = os.path.join(ROOT, 'data')

# grade -> (volume label, file stem, dataset json name)
VOLUMES = [
    (4, '上', '小学语文 四年级上册', '四年级上册'),
    (4, '下', '小学语文 四年级下册', '四年级下册'),
    (5, '上', '小学语文 五年级上册', '五年级上册'),
    (5, '下', '小学语文 五年级下册', '五年级下册'),
    (6, '上', '小学语文 六年级上册', '六年级上册'),
    (6, '下', '小学语文 六年级下册', '六年级下册'),
]

ZH_NUM = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8}


def strip_number(title):
    t = title.strip()
    t = re.sub(r'^[\d]+\s*', '', t)
    t = re.sub(r'^\*+\s*', '', t)
    return t.strip()


def split_sentences(text):
    text = re.sub(r'[ \t\u3000]+', ' ', text)
    text = re.sub(r'\n+', '\n', text).strip()
    sents = re.split(r'(?<=[。！？；!?])|\n', text)
    return [s.strip() for s in sents if s.strip()]


SKIP = re.compile(r'^(语文园地|快乐读书吧|习作例文|习作|综合性学习|课外古诗词诵读|识字表|写字表|词语表|口语交际)')


def is_lesson(title):
    if not title:
        return False
    if SKIP.match(title):
        return False
    return True


def book_articles(files, stem):
    arts = []
    seen = set()
    for i, f in enumerate(files):
        title = strip_number(f['title'])
        if not is_lesson(title):
            continue
        if title in seen:
            continue
        seen.add(title)
        content = f['content'].replace('\r', '')
        arts.append({'id': f'{stem}-{i}', 'title': title, 'author': '', 'text': content})
    return arts


def jsname(s):
    return s


def main():
    os.makedirs(OUT, exist_ok=True)
    z = zipfile.ZipFile(os.path.join(TOOLS, 'yuwen.zip'))
    # remembered so that volumes this script no longer builds (g8下) keep their entry
    old_path = os.path.join(ROOT, 'books.json')
    prev = {}
    if os.path.exists(old_path):
        try:
            prev = {b['file']: b for b in json.load(open(old_path, encoding='utf-8'))}
        except Exception:
            prev = {}
    books = []
    for grade, vol, stem, jsonname in VOLUMES:
        raw = json.loads(z.read('yuwen_text-main/' + jsonname + '.json').decode('utf-8-sig'))
        arts = book_articles(raw, stem)
        fname = f'g{grade}{vol}.json'
        with open(os.path.join(OUT, fname), 'w', encoding='utf-8') as fh:
            json.dump(arts, fh, ensure_ascii=False, separators=(',', ':'))
        books.append({'grade': grade, 'volume': vol, 'name': stem, 'file': fname,
                      'count': len(arts), 'chars': sum(len(a['text']) for a in arts)})
        print(grade, vol, len(arts), sum(len(a['text']) for a in arts))

    # grades 7-8 from fetched volumes
    #
    # 08b is deliberately NOT rebuilt here. The raw scrape (vol_08b.json) had its
    # page routing splice footnote blocks and 课后题 into the body -- all 24 lessons
    # contaminated, 56321 raw chars vs the clean 38069. That file has been deleted;
    # data/g8下.json now comes from tools/rebuild_08b.py, fed by vol_08b_v2.json
    # (see that script's docstring). Rerunning this loop would overwrite the
    # repaired volume, so we skip it and carry the existing books.json entry forward.
    for key, grade, vol, stem in [('07a', 7, '上', '初中语文 七年级上册'), ('07b', 7, '下', '初中语文 七年级下册'),
                                  ('08a', 8, '上', '初中语文 八年级上册')]:
        path = os.path.join(TOOLS, f'vol_{key}.json')
        if not os.path.exists(path):
            print(f'  ! missing {path}; keeping existing books.json entry for g{grade}{vol}', file=sys.stderr)
            keep = prev.get(f'g{grade}{vol}.json')
            if keep:
                books.append(keep)
            continue
        lessons = json.load(open(path, encoding='utf-8'))
        arts = []
        seen = set()
        for i, l in enumerate(lessons):
            title = strip_number(l['title'])
            if not is_lesson(title) or title in seen:
                continue
            seen.add(title)
            text = l['text']
            # first line repeats the title in many files
            lines = text.split('\n')
            if lines and lines[0].strip() == l['title'].strip():
                text = '\n'.join(lines[1:]).strip()
            if len(text) < 20:
                continue
            arts.append({'id': f'{key}-{i}', 'title': title,
                         'author': l.get('author', ''), 'text': text})
        fname = f'g{grade}{vol}.json'
        with open(os.path.join(OUT, fname), 'w', encoding='utf-8') as fh:
            json.dump(arts, fh, ensure_ascii=False, separators=(',', ':'))
        books.append({'grade': grade, 'volume': vol, 'name': stem, 'file': fname,
                      'count': len(arts), 'chars': sum(len(a['text']) for a in arts)})
        print(grade, vol, len(arts), sum(len(a['text']) for a in arts))

    # g8下 is built by rebuild_08b.py, not here -- carry its existing entry forward
    g8b = prev.get('g8下.json')
    if g8b and not any(b['file'] == 'g8下.json' for b in books):
        books.append(g8b)

    books.sort(key=lambda b: (b['grade'], b['volume']))

    with open(os.path.join(ROOT, 'books.json'), 'w', encoding='utf-8') as fh:
        json.dump(books, fh, ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main()
