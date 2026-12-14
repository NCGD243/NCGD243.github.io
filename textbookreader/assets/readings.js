/* Reading layer: make the engine say what the teacher says.

   A browser TTS engine reads one character at a time from its own dictionary,
   and it gets textbook lines wrong where the dictionary does: 「为是其智弗若与」
   comes out wéi, 「汤汤乎若流水」 tāng tāng, 「军士吏被甲」 bèi, 「军中发炮」 páo,
   「送元二使安西」 biàn, and 血 is always xuè where Mandarin says xiě.

   The engine exposes no "read this character that way" switch, so the only lever
   that works everywhere is the text we hand it. Three ways, applied in order:

   1. A pinyin syllable in the data is an instruction, not a word. Chinese SAPI
      and the Apple/Android engines both read 「为（wéi）是」 as wéi. So the data
      stays the single source of truth: annotate the character in the JSON and
      no table can drift away from the text it describes.

   2. EXCEPTIONS below lists the lines the bundle is known to get wrong, keyed
      by the word that fixes them. A general dictionary can be trusted with
      「以为」「血液」「学习」 but not with 「军中发炮」「选贤与能」「可汗」, so these are
      written down rather than guessed at from the character.

   3. Everything else is the bundle's business, and it does it well: 气「得」de,
      「结实」jiē, 「便宜」pián, 「一行白鹭」háng, 「着」zhe.

   None of this reaches the display or the 写字 grid: say() returns the text to
   speak separately from the text to show, and every counting formula uses the
   latter. */
(function () {
  const DICT = window.pinyinPro || null;
  /* A hint is a single syllable, optionally with the tone spelled as a digit:
     「（wéi）」「（xiě）」「（kè）」「（wei2）」. A parenthetical word is ordinary
     prose -- 元宵（汤圆）, 光绪十五年（1889）, （鼓掌） -- and must survive. */
  const HINT = /（\s*([a-zü]*[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ][a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]*|[a-zü]+[1-5])\s*）|\/\s*([a-zü]+[1-5])/gi;

  /* 字 -> [[含该字的词, 正确读音], ...]

     Every word here appears in a textbook line where the bundle's answer is
     wrong. The hint goes inside the word so it keeps its shape:
     可（kè）汗, 选贤与（jǔ）能. This is a patch list, not a model: when a wrong
     reading turns up, add the word (better still, annotate the data), and do
     not try to infer it -- the bundle is right far more often than not. */
  const EXCEPTIONS = {
    '与': [['选贤与能', 'jǔ'], ['吾与点也', 'yǔ']],
    '为': [['为是其智', 'wéi'], ['此不为', 'wéi'], ['孰为汝', 'wéi'], ['之为听', 'wéi'], ['为人谋', 'wéi']],
    // 乐 in these four is yuè; 不亦乐乎 is lè and needs no entry
    '乐': [['钟鼓乐之', 'yuè'], ['乐之者', 'yuè'], ['乐之', 'yuè'], ['礼乐', 'yuè']],
    '说': [['不亦说乎', 'yuè']],
    '恶': [['恶乎', 'wū'], ['货恶', 'wù'], ['恶其弃', 'wù']],
    '女': [['诲女', 'rǔ']],
    // 亡赖 = wú lài (顽皮), from 清平乐·村居
    '亡': [['亡赖', 'wú']],
    '要': [['便要还家', 'yāo']],
    // 可汗 = kè hán (khan). The bundle reads 可 kě.
    '可': [['可汗', 'kè']],
    // 处暑 = chǔ shǔ (the solar term). The bundle reads 处 chù everywhere.
    '处': [['处暑', 'chǔ'], ['处置', 'chǔ'], ['处境', 'chǔ'], ['处在', 'chǔ'], ['处世', 'chǔ']],
    '被': [['被甲', 'pī']],
    '曾': [['曾不能', 'zēng'], ['曾益', 'zēng'], ['曾不盈寸', 'zēng']],
    '省': [['三省', 'xǐng']],
    '骑': [['千骑', 'jì'], ['铁骑', 'jì'], ['胡骑', 'jì']],
    '还': [['还来就菊花', 'huán'], ['还乡', 'huán']],
    '炮': [['发炮', 'pào']],
    // 卧剥莲蓬 = bō (剥开) in this line; the bundle says bāo
    '剥': [['卧剥', 'bō']],
    /* 血 is xiě when it stands alone or ends a phrase (流血/淌血/鲜血), and xuè
       inside a compound (血液/血管/血泪/血色). Words, not a character rule. */
    '血': [['血', 'xiě']],
  };
  /* the compounds that must stay xuè, checked before the 血 word above.
     血 also ends some of them (大出血, 白血球), so the tail is checked too. */
  const BLOOD_XUE = ['血液', '血管', '血泪', '血色', '血泊', '血小板', '鲜血', '血型', '血统',
    '血肉', '血清', '血丝', '血汗', '血雨', '血性', '血书', '血缘', '血本', '血癌', '血糖', '血脂', '血压', '血球'];
  const BLOOD_XUE_TAIL = ['大出血', '出血', '白血球'];

  /* Two reads a character-by-character dictionary cannot produce at all. */
  const RULES = [
    // 汤汤 = shāng shāng (rushing water); the hint goes before the word
    [/汤汤/g, () => '（shāng）汤汤'],
    // 乐 in a tune title is yuè, whatever follows the dot
    [/(清平乐|水调歌头|念奴娇|满江红|破阵子|卜算子|虞美人|蝶恋花)(?=[·\s（(]|$)/g, (m) => `${m}（yuè）`],
  ];

  function dict() {
    return DICT && typeof DICT.pinyin === 'function' ? DICT : null;
  }

  /** One syllable per code point, or null when the bundle is unavailable.
      `nonZh:'consecutive'` keeps Latin runs ("V", "d-o-l-l") in one slot. */
  function syllables(text) {
    const d = dict();
    if (!d) return null;
    try {
      return d.pinyin(text, { toneType: 'num', type: 'array', nonZh: 'consecutive' });
    } catch (e) {
      return null;
    }
  }

  /**
   * @returns {{say:string, plain:string, marks:{i:number,ch:string,py:string}[]}}
   *   say   text to hand the engine (hints included)
   *   plain the text to display and count (hints removed)
   *   marks characters an exception changed
   */
  function say(text) {
    let src = String(text || '');
    for (const [re, fn] of RULES) src = src.replace(re, fn);

    /* ① every hint (the data's or a rule's) becomes an anchor attached to the
       character in front of it, so the bundle only ever sees plain text */
    const pending = [];
    src = src.replace(HINT, (m, a, b) => {
      pending.push((a || b || '').trim());
      return '\u0000';
    });
    let plain = '';
    const where = [];               // index into `plain` -> hint text, or null
    for (const ch of Array.from(src)) {
      if (ch === '\u0000') { where.push(pending.shift() || null); continue; }
      plain += ch;
      where.push(null);
    }
    const put = new Map();          // char index -> [hint, ...]
    const add = (i, py) => {
      if (!put.has(i)) put.set(i, []);
      put.get(i).push(py);
    };
    /* A hint normally sits AFTER the character it fixes (为（wéi）是), but a
       RULE may put it before (（shāng）汤汤). `i - 1 < 0` means "there is no
       character in front", and that hint belongs to the character after it --
       attaching it to index -1 silently dropped it, which is why 汤汤 came out
       tāng tāng no matter what the rule said. */
    const late = [];                // leading hints, belonging to char 0
    for (let i = 0; i < where.length; i++) {
      if (!where[i]) continue;
      if (i === 0) late.push(where[i]);
      else add(i - 1, where[i]);
    }
    if (late.length && plain.length) late.forEach((py) => add(0, py));

    /* ② exceptions: words in this line whose reading the bundle gets wrong */
    const chars = Array.from(plain);
    const marks = [];
    for (const ch in EXCEPTIONS) {
      for (const [word, reading] of EXCEPTIONS[ch]) {
        const off = word.indexOf(ch);
        if (off === -1) continue;
        for (let at = plain.indexOf(word); at !== -1; at = plain.indexOf(word, at + 1)) {
          const i = at + off;
          if (put.has(i)) continue;      // the data's own hint wins
          if (ch === '血' && bloodIsXue(plain, i)) continue;
          /* "already right" must compare the TONE, not just the spelling: the
             bundle says 为 wèi in 为是其智 and the reading we want is wéi, and
             wèi/wéi look identical once the tone mark is stripped -- which is
             how every tonal correction here used to be skipped in silence.
             Ask for the WHOLE WORD so the bundle's word-level answer counts
             (为 alone is always wèi, but 为是 / 以为 resolve differently). */
          const got = syllables(word);
          if (got && got[off] && sameReading(got[off], reading)) continue;
          marks.push({ i, ch, py: reading });
          add(i, reading);
        }
      }
    }

    let out = '';
    for (let i = 0; i < chars.length; i++) {
      out += chars[i];
      if (put.has(i)) out += '（' + put.get(i).join(' ') + '）';
    }
    return { say: out, plain, marks: marks.sort((a, b) => a.i - b.i) };
  }

  /** Is the 血 at `i` part of a xuè compound (血液), rather than the xiě that
      ends a phrase (流血, 一滴血)? */
  function bloodIsXue(text, i) {
    const before = text.slice(Math.max(0, i - 3), i + 1);
    const after = text.slice(i, i + 4);
    return BLOOD_XUE.some((w) => after.startsWith(w))
      || BLOOD_XUE_TAIL.some((w) => before.endsWith(w));
  }

  /* 读音比较：比「不带调的音节 + 声调」。
     只比不带调的形会把 wèi 和 wéi 判成同一个音，于是为是其智(wéi)、此不为(wéi)
     这类只差声调的修正会被当成「本来就对」而静默跳过 —— 这是之前大部分词条
     失效的真正原因。调号与数字调都要归一，中性轻声(5 / 无号)单独算作一档。 */
  const FLAT = {
    'ā': 'a1', 'á': 'a2', 'ǎ': 'a3', 'à': 'a4',
    'ō': 'o1', 'ó': 'o2', 'ǒ': 'o3', 'ò': 'o4',
    'ē': 'e1', 'é': 'e2', 'ě': 'e3', 'è': 'e4',
    'ī': 'i1', 'í': 'i2', 'ǐ': 'i3', 'ì': 'i4',
    'ū': 'u1', 'ú': 'u2', 'ǔ': 'u3', 'ù': 'u4',
    'ǖ': 'ü1', 'ǘ': 'ü2', 'ǚ': 'ü3', 'ǜ': 'ü4',
  };
  const TONE_DIGIT = { '1': 1, '2': 2, '3': 3, '4': 4 };
  function sameReading(a, b) {
    const toneOf = (s) => {
      s = String(s || '').trim().toLowerCase();
      const num = s.match(/([1-5])$/);
      if (num) return TONE_DIGIT[num[1]] || 0;      // 5 = 轻声 -> 0
      return 0;
    };
    const base = (s) => String(s || '').trim().toLowerCase()
      .replace(/[1-5]$/, '')
      .replace(/[āáǎàōóǒòēéěèīíǐìūúǔùǖǘǚǜ]/g, (c) => FLAT[c].slice(0, -1))
      .replace(/ü/g, 'v');
    return base(a) === base(b) && toneOf(a) === toneOf(b);
  }

  window.Readings = { say, available: () => !!dict() };
})();
