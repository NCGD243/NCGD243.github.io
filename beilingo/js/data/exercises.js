import { poemDataUrl, stripLinePunct } from "./poem.js";

export async function loadExercises(poemEntry, couplets) {
  if (!Array.isArray(couplets) || couplets.some(couplet =>
    !Array.isArray(couplet) || couplet.some(line => typeof line !== "string"))) {
    throw new TypeError(`Invalid poem lines for "${poemEntry.name}"`);
  }
  // poem.json 里的诗句带标点（"床前明月光，"）；题库里的 line / lines 是纯汉字，
  // 这里统一去掉标点再对齐，避免排序题永远判错。
  couplets = couplets.map(couplet => couplet.map(stripLinePunct));

  const url = poemDataUrl(poemEntry, "exercise.json");
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load exercises for "${poemEntry.name}": ${response.status}`);
  }
  const exerciseData = await response.json();
  if (!exerciseData.sections || typeof exerciseData.sections !== "object" ||
      Array.isArray(exerciseData.sections)) {
    throw new TypeError(`Invalid exercise data for "${poemEntry.name}"`);
  }

  const lineOffsets = [];
  let totalLines = 0;
  for (const couplet of couplets) {
    lineOffsets.push(totalLines);
    totalLines += couplet.length;
  }

  // 题库里 line / lines / content 是纯汉字，这里也统一去掉标点，保证能和 couplets 对上
  const stripPlain = value => typeof value === "string" ? stripLinePunct(value) : value;
  const questions = Object.values(exerciseData.sections).flatMap(section => {
    if (!Array.isArray(section.lessons)) {
      throw new TypeError(`Invalid lessons for "${poemEntry.name}"`);
    }
    return section.lessons.flatMap(lesson => {
      if (!Array.isArray(lesson.questions)) {
        throw new TypeError(`Invalid questions for "${poemEntry.name}"`);
      }
      return lesson.questions;
    });
  });
  const coordinates = questions.flatMap(question => {
    const covered = question.covered ?? [];
    const highlighted = question.highlight ?? question.highlighted ?? [];
    if (!Array.isArray(covered) || !Array.isArray(highlighted)) {
      throw new TypeError(`Invalid line coordinates for ${question.id}`);
    }
    return [...covered, ...highlighted];
  });
  if (coordinates.some(coordinate => !Array.isArray(coordinate) || coordinate.length !== 2 ||
      !coordinate.every(Number.isInteger))) {
    throw new TypeError(`Invalid line coordinates for "${poemEntry.name}"`);
  }
  const zeroBasedCoordinates = coordinates.some(([couplet, line]) => couplet === 0 || line === 0);
  const legacyPairCoordinates = !zeroBasedCoordinates && coordinates.some(([couplet, line]) =>
    couplet < 1 || couplet > couplets.length ||
    line < 1 || line > (couplets[couplet - 1]?.length ?? 0)
  );
  const resolveLineIndex = ([couplet, line], questionId) => {
    if (!Number.isInteger(couplet) || !Number.isInteger(line)) {
      throw new TypeError(`Invalid line coordinate for ${questionId}`);
    }

    let lineIndex;
    if (zeroBasedCoordinates) {
      lineIndex = lineOffsets[couplet] + line;
    } else if (legacyPairCoordinates) {
      // Older exercise banks encode coordinates against two-line pairs.
      lineIndex = (couplet - 1) * 2 + line - 1;
    } else {
      lineIndex = lineOffsets[couplet - 1] + line - 1;
    }
    if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex >= totalLines) {
      throw new RangeError(`Line coordinate is out of range for ${questionId}`);
    }
    return lineIndex;
  };

  const sections = Object.entries(exerciseData.sections).map(([id, section]) => ({
    id,
    name: section.name,
    lessons: section.lessons
  }));
  const sectionLessons = Object.fromEntries(
    sections.map(section => [section.id, section.lessons])
  );
  const sectionExercises = Object.fromEntries(
    sections.map(section => [
      section.id,
      section.lessons.flatMap((lesson, lessonIndex) => lesson.questions.map(question => ({
        ...question,
        highlight: question.highlight ?? question.highlighted,
        highlightLineIndices: (question.highlight ?? question.highlighted ?? [])
          .map(coordinate => resolveLineIndex(coordinate, question.id)),
        coveredLineIndices: (question.covered ?? [])
          .map(coordinate => resolveLineIndex(coordinate, question.id)),
        sectionId: section.id,
        lessonId: lesson.id,
        lessonIndex,
        shuffle: lesson.shuffle,
        pinyin: question.pinyinInfo?.pinyin,
        showPinyin: question.pinyinInfo?.show === true,
        content: question.otherInfo?.content ?? "【空】",
        line: stripPlain(question.otherInfo?.line),
        lines: Array.isArray(question.otherInfo?.lines)
          ? question.otherInfo.lines.map(stripPlain)
          : question.otherInfo?.lines,
        options: question.otherInfo?.options,
        answer: question.otherInfo?.answer
      })))
    ])
  );

  // s1 的 read 题按出现顺序编号，与 scripts/data_generation/main.py 阶段四生成的
  // js/data/src/audio/{诗名}/{序号}.mp3 一一对应。只在内存里附加，不改 exercise.json。
  let audioIndex = 0;
  for (const exercise of sectionExercises.s1 ?? []) {
    if (exercise.type === "read") exercise.audioIndex = audioIndex++;
  }

  return { sections, sectionLessons, sectionExercises };
}
