import poemIndex from "./poems.json" with { type: "json" };

const poemLoads = new Map();

export const POEMS = poemIndex.flatMap(({ level, poem }) =>
  poem.map(({ name }) => ({ level, name }))
);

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
 * 预生成朗读音频的地址：js/data/src/audio/{诗名}/{行序号}.mp3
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

export function loadPoem(poemEntry) {
  const cacheKey = JSON.stringify([poemEntry.level, poemEntry.name]);
  if (!poemLoads.has(cacheKey)) {
    const url = poemDataUrl(poemEntry, "poem.json");
    const request = fetch(url).then(async response => {
      if (!response.ok) {
        throw new Error(`Failed to load poem data for "${poemEntry.name}": ${response.status}`);
      }
      const poem = await response.json();
      if (!poem.id || !Array.isArray(poem.author) || !Array.isArray(poem.couplets)) {
        throw new TypeError(`Invalid poem data in folder "${poemEntry.name}"`);
      }
      return poem;
    }).catch(error => {
      poemLoads.delete(cacheKey);
      throw error;
    });
    poemLoads.set(cacheKey, request);
  }
  return poemLoads.get(cacheKey);
}
