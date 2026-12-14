/**
 * 拼音声调工具。
 *
 * 用户打不出 ā á ǎ à 这些字符，所以编辑器接受「数字声调」写法：
 *     chuang2 qian2    →  chuáng qián
 *     lv4              →  lǜ
 *     nv3 hai2         →  nǚ hái
 *     lü4 / lu:4       →  lǜ      （ü 可写 v、u:、ü）
 * 不带数字的视为轻声，原样保留。
 *
 * 标调规则（国家标准）：有 a/o/e 就标在它上面；iu / ui 标在最后一个元音；
 * 否则标在唯一的元音（i/u/ü）上。这条规则能覆盖所有普通话音节。
 */

/** 每个元音四个声调对应的字符，下标 0 表示轻声（原字符） */
const TONE_TABLE = {
  a: ["a", "ā", "á", "ǎ", "à"],
  o: ["o", "ō", "ó", "ǒ", "ò"],
  e: ["e", "ē", "é", "ě", "è"],
  i: ["i", "ī", "í", "ǐ", "ì"],
  u: ["u", "ū", "ú", "ǔ", "ù"],
  ü: ["ü", "ǖ", "ǘ", "ǚ", "ǜ"]
};

/** 把用户输入的 e/u 变体统一成 ü */
function normalizeUmlaut(syllable) {
  return syllable
    .replace(/u:/gi, "ü")
    .replace(/v/g, "ü")
    .replace(/V/g, "ü");
}

/**
 * 判断声调符号该落在哪个字母上，返回该字母在字符串中的下标。
 *
 * 按《汉语拼音方案》的标调优先级，逐个匹配韵母：
 *   a / o / e 出现就标它（优先级本就是这个顺序）；
 *   iu → u，ui → u，其余落在 i / u / ü 上。
 * 注意不能用「找 a/e 以外的第一个元音」这种偷懒写法：
 *   xiong（iong）要标 o，luo（uo）要标 o，liu（iu）要标 u。
 */
const TONE_RULES = ["a", "o", "e", "iu", "ui"];

function toneIndex(syllable) {
  const lower = syllable.toLowerCase();

  for (const rule of TONE_RULES) {
    const index = lower.indexOf(rule);
    if (index < 0) continue;
    // iu / ui 标在后一个字母（u），其余标在该字母自己身上
    return rule.length === 2 ? index + 1 : index;
  }
  // 没有 a/o/e/iu/ui：只剩 i、u、ü 单独作韵母（shi、nu、lǜ、zi…）
  for (const vowel of ["ü", "i", "u"]) {
    const index = lower.indexOf(vowel);
    if (index >= 0) return index;
  }
  return -1;
}

/**
 * 给单个音节加声调。
 * @param {string} syllable 不含数字的音节，如 "chuang"、"lv"
 * @param {number} tone 0–4，0 表示轻声
 */
export function applyTone(syllable, tone) {
  if (!tone || tone < 1 || tone > 4 || !syllable) return syllable;
  const normalized = normalizeUmlaut(syllable);
  const index = toneIndex(normalized);
  if (index < 0) return normalized;

  const target = normalized[index].toLowerCase();
  const table = TONE_TABLE[target];
  if (!table) return normalized;

  const marked = table[tone];
  return normalized.slice(0, index) + marked + normalized.slice(index + 1);
}

/**
 * 把整串「数字声调拼音」转成带调拼音。
 *   "chuang2 qian2 ming2 yue4 guang1" → "chuáng qián míng yuè guāng"
 * 非拼音片段（数字、标点、已有声调的字符）保持原样。
 */
export function numbersToTone(text) {
  if (!text) return "";
  return String(text)
    .split(/(\s+)/) // 保留空白，避免破坏原有间距
    .map(chunk => {
      if (/^\s+$/.test(chunk) || !chunk) return chunk;
      // 允许音节后面跟标点（用户常写成 "guang1," "yue4."），标点原样保留。
      // 数字 1–4 是声调，5 或 0 表示轻声。
      const match = /^([a-zA-Zü:]+)([0-5])([^a-zA-Z]*)$/.exec(chunk);
      if (!match) return chunk;
      const [, body, digit, tail] = match;
      const tone = Number(digit);
      return applyTone(body, tone === 0 || tone === 5 ? 0 : tone) + tail;
    })
    .join("");
}

/**
 * 给面板上的输入框就地转换：把光标位置换算回转换后的位置，
 * 这样用户连续打字时光标不会乱跳。
 * 返回新的光标位置。
 */
export function convertInputInPlace(input) {
  const before = input.value;
  const caret = input.selectionStart ?? before.length;
  const after = numbersToTone(before);
  if (after === before) return caret;

  input.value = after;
  // 按「已转换的字符数」折算光标：转换只会把 "ang2" 变成 "áng"，
  // 长度可能变短，所以用同前缀转换后的长度来定位。
  const prefix = numbersToTone(before.slice(0, caret));
  const pos = prefix.length;
  input.setSelectionRange(pos, pos);
  return pos;
}

/** 判断一段拼音里是否还有未转换的数字声调 */
export function hasNumberTone(text) {
  return /[a-zA-Zü:]+[1-5](\s|$)/.test(text ?? "");
}
