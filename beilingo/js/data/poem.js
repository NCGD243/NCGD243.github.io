const indexResponse = await fetch(new URL("./poems.json", import.meta.url));
if (!indexResponse.ok) {
  throw new Error(`Failed to load poem index: ${indexResponse.status}`);
}
const poemIndex = await indexResponse.json();

const poemLoads = new Map();

export const POEMS = poemIndex.flatMap(({ level, poem }) =>
  poem.map(({ name, type }) => ({ level, name, type }))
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
 * 由 scripts/data_generation/main.py 阶段四生成（朗读文本为该句拼音，避免多音字读错）。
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
 * 与 scripts/data_generation/main.py 的 generate_poems() 保持一致：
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
