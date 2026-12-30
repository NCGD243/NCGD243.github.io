import { shuffle } from "../utils/shuffle.js";

const libraryUrl = new URL("./src/characterinfo/common_characters.txt", import.meta.url);
const initialsUrl = new URL("./src/characterinfo/initials_by_letter.json", import.meta.url);
let characterLibrary;
let charactersByInitial;

export async function getCharacterSea(answer) {
  if (!characterLibrary) {
    characterLibrary = fetch(libraryUrl).then(response => {
      if (!response.ok) throw new Error(`Unable to load character library: ${response.status}`);
      return response.text();
    }).then(text => {
      const characters = [...new Set(Array.from(text.trim()).filter(character => /\p{Script=Han}/u.test(character)))];
      if (characters.length === 0) throw new Error("Character library is empty");
      return characters;
    });
  }

  const characters = await characterLibrary;
  const answerCharacters = Array.from(answer);
  const requiredCharacters = [...new Set(answerCharacters)];
  const distractors = shuffle(characters.filter(character => !requiredCharacters.includes(character)));
  const seaSize = Math.max(20, 2 * answerCharacters.length);
  const sea = [...answerCharacters, ...distractors.slice(0, seaSize - answerCharacters.length)];
  return sea.sort((first, second) => pinyinCollator.compare(first, second));
}

/** 返回 拼音首字母 -> 汉字数组 的映射（由 pinyin.json 转换生成） */
export async function getCharactersByInitial() {
  if (!charactersByInitial) {
    charactersByInitial = fetch(initialsUrl).then(response => {
      if (!response.ok) throw new Error(`Unable to load character initials: ${response.status}`);
      return response.json();
    });
  }
  return charactersByInitial;
}

const pinyinCollator = new Intl.Collator("zh-CN-u-co-pinyin");
