import poemIndex from "./poems.json" with { type: "json" };

const poemLoads = new Map();

export const POEMS = poemIndex.flatMap(({ level, poem }) =>
  poem.map(({ name }) => ({ level, name }))
);

/**
 * poem.json 里的诗句带标点（"床前明月光，"），一个诗句内部还可能有逗号
 * （"鹅，鹅，鹅，曲项向天歌。"）。题库、拼音、朗读、逐字格都只认纯汉字，
 * 需要时用它去掉全部标点；显示时直接用带标点的原字符串。
 */
export function stripLinePunct(line) {
  return String(line ?? "").replace(/[。！？；!?;，,、：:…—·\s]+/gu, "");
}

export function poemDataUrl({ level, name }, fileName) {
  if (!level || !name) {
    throw new TypeError("Poem level and name are required");
  }
  return new URL(
    `${encodeURIComponent(level)}/${encodeURIComponent(name)}/${fileName}`,
    import.meta.url
  );
}

/**
 * 整句朗读音频的地址：js/data/src/audio/{诗名}/{行序号}.mp3
 * 行序号与 exercise.json 中 s1 的 read 题顺序一致，从 0 开始。
 * 由 scripts/main.py 阶段四生成（朗读文本为该句拼音，避免多音字读错）。
 */
export function poemAudioUrl(poemEntry, lineIndex) {
  if (!poemEntry?.name) {
    throw new TypeError("Poem name is required to resolve audio url");
  }
  return new URL(
    `src/audio/${encodeURIComponent(poemEntry.name)}/${lineIndex}.mp3`,
    import.meta.url
  ).href;
}

/**
 * 单字音频：js/data/src/audio/chars/{声调}/{无声调拼音}.mp3
 * 例：鹅 é → 2/e.mp3，重 zhòng → 4/zhong.mp3，重 chóng → 2/chong.mp3。
 * 由 scripts/main.py 阶段四生成：一字一个音频，朗读时按字序缝合成整句。
 */
export function charAudioUrl(relativePath) {
  return new URL(
    `src/audio/chars/${relativePath}`,
    import.meta.url
  ).href;
}

/** 单字索引：{ 汉字: { 带声调拼音: "声调/文件名.mp3" } }，与 mp3 同目录。 */
let charIndexPromise = null;

export function loadCharIndex() {
  if (!charIndexPromise) {
    const url = new URL("src/audio/chars/index.json", import.meta.url);
    charIndexPromise = fetch(url)
      .then(response => {
        if (!response.ok) throw new Error(`单字索引不可用：${response.status}`);
        return response.json();
      })
      .catch(error => {
        // 索引缺失不影响其它功能，朗读会退回浏览器语音合成
        console.warn("单字索引加载失败，朗读将退回浏览器语音：", error);
        charIndexPromise = null;
        return {};
      });
  }
  return charIndexPromise;
}

/**
 * 把一个诗句拆成逐个字的音频地址（一个字一个 mp3）。
 * 优先用题库给的 pinyinInfo.pinyin 选读音（与汉字逐字对齐，多音字才读得对）：
 *   「重」在「重重叠叠」里是 chóng，「体重」里是 zhòng。
 * 缺拼音时退回该字的任一读音。
 *
 * 任何一个字找不到音频就返回 null —— 宁可整句退回浏览器朗读，
 * 也不播半句话（前面的字念了、后面的字没声，孩子会以为听漏了）。
 *
 * @param {string} line 诗句原文（可带标点，内部会去掉）
 * @param {string} [pinyin] 空格分隔的带声调拼音，与 line 去掉标点后逐字对应
 * @returns {Promise<{char: string, url: string}[] | null>} 每个元素就是「一个字」
 */
export async function resolveCharAudio(line, pinyin) {
  const chars = [...stripLinePunct(line)];
  if (!chars.length) return null;
  const index = await loadCharIndex();
  if (!index || !Object.keys(index).length) return null;

  const readings = String(pinyin ?? "").trim().split(/\s+/).filter(Boolean);
  const aligned = readings.length === chars.length ? readings : null;

  const segments = [];
  for (let i = 0; i < chars.length; i += 1) {
    const char = chars[i];
    const variants = index[char];
    if (!variants) return null;
    const candidates = aligned ? [aligned[i]] : Object.keys(variants);
    const relative = candidates.map(reading => variants[reading]).find(Boolean);
    if (!relative) return null;
    segments.push({ char, url: charAudioUrl(relative) });
  }
  return segments;
}

/**
 * author 约定为 [朝代, 作者]；个别老数据写成字符串，这里统一成数组。
 */
function normalizeAuthor(author) {
  if (Array.isArray(author)) return author;
  if (typeof author === "string" && author.trim()) {
    return author.trim().split(/[·\s]+/).filter(Boolean);
  }
  return ["佚名"];
}

/**
 * 与 scripts/main.py 的 generate_poems() 保持一致：
 * poem_ + md5("{年级}/{诗名}") 前 16 位。老数据缺 id 时前端用它兜底。
 */
function fallbackPoemId({ level, name }) {
  const seed = `${level}/${name}`;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const raw =
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0");
  return `poem_${raw.slice(0, 16)}`;
}

export function loadPoem(poemEntry) {
  const cacheKey = JSON.stringify([poemEntry.level, poemEntry.name]);
  if (!poemLoads.has(cacheKey)) {
    const url = poemDataUrl(poemEntry, "poem.json");
    const request = fetch(url).then(async response => {
      if (!response.ok) {
        throw new Error(`Failed to load poem data for "${poemEntry.name}": ${response.status}`);
      }
      const poem = await response.json();
      // 只有 couplets 是渲染必需的；author 容忍为字符串，id 缺失时用「年级/诗名」兜底，
      // 避免老数据因为没有 id 整首诗都读不出来。
      if (!Array.isArray(poem.couplets)) {
        throw new TypeError(`Invalid poem data in folder "${poemEntry.name}"`);
      }
      poem.title ||= poemEntry.name;
      poem.author = normalizeAuthor(poem.author);
      poem.id ||= fallbackPoemId(poemEntry);
      return poem;
    }).catch(error => {
      poemLoads.delete(cacheKey);
      throw error;
    });
    poemLoads.set(cacheKey, request);
  }
  return poemLoads.get(cacheKey);
}
