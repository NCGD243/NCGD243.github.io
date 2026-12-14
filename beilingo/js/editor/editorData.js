/**
 * 题库编辑器的数据层：题目类型定义、字段读写、坐标校验。
 *
 * 与 js/data/exercises.js 的加载规则保持一致：
 *   - covered / highlighted 是 [联序号, 句序号]，1 开始；
 *   - read 题的 otherInfo.line 是纯汉字，pinyinInfo.pinyin 音节数要与字数一致；
 *   - option 题 options[0] 是正确答案，其余是干扰项；
 *   - order 题的 lines 顺序即正确顺序，covered 与 lines 一一对应；
 *   - spell 题 answer 是答案全文，content 用 __ 表示挖空。
 */

export const QUESTION_TYPES = [
  {
    value: "read",
    label: "朗读",
    hint: "跟读一句，展示逐字格与拼音，可播放音频。"
  },
  {
    value: "option",
    label: "选择题",
    hint: "给出若干选项，第一个选项视为正确答案。"
  },
  {
    value: "spell",
    label: "填空",
    hint: "把一句诗挖空若干字，用 __ 表示空位。"
  },
  {
    value: "order",
    label: "排序",
    hint: "把若干句诗拖回正确顺序。"
  }
];

export const PUNCT_RE = /[。！？；!?;，,、：:…—·\s]+/gu;

export function stripPunct(text) {
  return String(text ?? "").replace(PUNCT_RE, "");
}

export function countChars(text) {
  return Array.from(stripPunct(text)).length;
}

export function countSyllables(pinyin) {
  return String(pinyin ?? "").trim().split(/\s+/).filter(Boolean).length;
}

/* ------------------------------------------------------------------ */
/* 坐标                                                                */
/* ------------------------------------------------------------------ */

/**
 * 把坐标列表渲染成 "1-1、1-2" 这样的可读文本。
 */
export function formatCoordinates(list) {
  return (list ?? [])
    .filter(coordinate => Array.isArray(coordinate) && coordinate.length === 2)
    .map(([couplet, line]) => `${couplet}-${line}`)
    .join("、");
}

/**
 * 生成坐标下拉选项：每句一个，值形如 "1,1"。
 */
export function coordinateOptions(poem) {
  const options = [];
  (poem.couplets ?? []).forEach((couplet, coupletIndex) => {
    couplet.forEach((line, lineIndex) => {
      options.push({
        value: `${coupletIndex + 1},${lineIndex + 1}`,
        label: `${coupletIndex + 1}-${lineIndex + 1}　${stripPunct(line)}`,
        lineText: stripPunct(line)
      });
    });
  });
  return options;
}

export function parseCoordinate(value) {
  const [couplet, line] = String(value).split(",").map(Number);
  if (!Number.isInteger(couplet) || !Number.isInteger(line)) return null;
  return [couplet, line];
}

/**
 * 校验一个坐标数组是否都落在诗句范围内。
 */
export function validateCoordinates(list, poem, fieldName) {
  const errors = [];
  const coupletCount = poem.couplets?.length ?? 0;
  (list ?? []).forEach((coordinate, index) => {
    if (!Array.isArray(coordinate) || coordinate.length !== 2 ||
        !coordinate.every(Number.isInteger)) {
      errors.push(`${fieldName}第 ${index + 1} 项格式错误`);
      return;
    }
    const [couplet, line] = coordinate;
    if (couplet < 1 || couplet > coupletCount) {
      errors.push(`${fieldName}第 ${index + 1} 项的联序号 ${couplet} 超出范围（1-${coupletCount}）`);
      return;
    }
    const width = poem.couplets[couplet - 1].length;
    if (line < 1 || line > width) {
      errors.push(`${fieldName}第 ${index + 1} 项的句序号 ${line} 超出范围（1-${width}）`);
    }
  });
  return errors;
}

/* ------------------------------------------------------------------ */
/* 题目模型                                                            */
/* ------------------------------------------------------------------ */

/** 取某个题型的标准骨架（新增题目时用） */
export function createQuestion(type, poem) {
  const firstLine = stripPunct(poem.couplets?.[0]?.[0] ?? "");
  const secondLine = stripPunct(poem.couplets?.[0]?.[1] ?? poem.couplets?.[1]?.[0] ?? "");
  const base = {
    id: "",
    type,
    covered: [],
    highlighted: [[1, 1]],
    prompt: "朗读",
    otherInfo: {},
    pinyinInfo: { show: false }
  };

  switch (type) {
    case "option":
      return {
        ...base,
        prompt: "选词义",
        otherInfo: { content: "这里放题干", options: ["正确答案", "干扰项一", "干扰项二", "干扰项三"] },
        highlighted: []
      };
    case "spell":
      return {
        ...base,
        prompt: "填写句子",
        // 默认挖掉答案最后一个字，保证 content 非空、answer 与原文一致
        otherInfo: {
          content: firstLine.length > 1 ? `${firstLine.slice(0, -1)}__` : "__",
          answer: firstLine
        },
        pinyinInfo: { show: false }
      };
    case "order":
      return {
        ...base,
        prompt: "排序",
        otherInfo: { lines: [firstLine, secondLine] },
        covered: [[1, 1], [1, 2]],
        highlighted: []
      };
    case "read":
    default:
      return {
        ...base,
        prompt: "朗读",
        otherInfo: { line: firstLine },
        // 默认不开拼音：打开后就要填拼音，否则拼音数与字数对不上会直接报错
        pinyinInfo: { show: false, pinyin: "" }
      };
  }
}

/**
 * 把加载出来的 exercise（扁平结构）还原成编辑用的原始结构。
 */
export function fromLoadedExercise(exercise) {
  return {
    id: exercise.id,
    type: exercise.type,
    covered: cloneData(exercise.covered ?? []),
    highlighted: cloneData(exercise.highlight ?? exercise.highlighted ?? []),
    prompt: exercise.prompt,
    otherInfo: cloneData(exercise.otherInfo ?? {}),
    pinyinInfo: cloneData(exercise.pinyinInfo ?? { show: false })
  };
}

/* ------------------------------------------------------------------ */
/* 校验                                                                */
/* ------------------------------------------------------------------ */

/**
 * 校验一道题，返回错误信息数组（空数组表示通过）。
 * 规则与运行时渲染保持一致，避免「编辑器能存、线上会崩」。
 */
export function validateQuestion(question, poem) {
  const errors = [];
  const type = question.type;
  const typeDef = QUESTION_TYPES.find(item => item.value === type);

  if (!typeDef) {
    errors.push(`未知题型：${type}`);
    return errors;
  }
  if (!String(question.prompt ?? "").trim()) {
    errors.push("题干提示（prompt）不能为空");
  }

  errors.push(...validateCoordinates(question.covered, poem, "覆盖诗句 covered "));
  errors.push(...validateCoordinates(question.highlighted, poem, "高亮诗句 highlighted "));

  const info = question.otherInfo ?? {};

  if (type === "read") {
    const line = String(info.line ?? "");
    const plain = stripPunct(line);
    if (!plain) {
      errors.push("朗读内容不能为空");
    } else if (plain !== line) {
      errors.push("朗读内容必须是纯汉字，不能带标点");
    }
    if (question.pinyinInfo?.show) {
      const syllables = countSyllables(question.pinyinInfo.pinyin);
      if (syllables === 0) {
        errors.push("已开启拼音显示，请填写拼音");
      } else if (syllables !== countChars(plain)) {
        errors.push(`拼音音节数（${syllables}）与字数（${countChars(plain)}）不一致`);
      }
    }
  }

  if (type === "option") {
    if (!String(info.content ?? "").trim()) errors.push("题干不能为空");
    const options = Array.isArray(info.options) ? info.options : [];
    if (options.length < 2) {
      errors.push("至少需要 2 个选项");
    } else {
      if (options.some(option => !String(option ?? "").trim())) {
        errors.push("选项内容不能为空");
      }
      const normalized = options.map(option => String(option ?? "").trim());
      if (new Set(normalized).size !== normalized.length) {
        errors.push("选项内容不能重复");
      }
    }
  }

  if (type === "spell") {
    if (!String(info.answer ?? "").trim()) errors.push("答案不能为空");
    // 注意：s4l4「渐进挖空」的整句挖空题 content 就是空字符串（整句都不给提示），
    // 只要 data.js 里是有这个键的，运行时渲染为空段落是正常行为，这里不能算错。
    if (!("content" in info)) {
      errors.push("缺少题干字段 content（整句挖空时也要保留该字段，可以是空字符串）");
    }
    if (question.pinyinInfo?.show && !countSyllables(question.pinyinInfo.pinyin)) {
      errors.push("已开启拼音显示，请填写拼音");
    }
  }

  if (type === "order") {
    const lines = Array.isArray(info.lines) ? info.lines : [];
    if (lines.length < 2) {
      errors.push("排序题至少需要 2 句");
    }
    if (lines.some(line => !String(line ?? "").trim())) {
      errors.push("待排序的句子不能为空");
    }
    // 渲染器要求 lines 与 covered 一一对应
    if (lines.length !== question.covered.length) {
      errors.push(
        `待排序句子数（${lines.length}）与覆盖诗句数（${question.covered.length}）必须一致，` +
        "每句对应一个覆盖位置"
      );
    }
  }

  return errors;
}

/* ------------------------------------------------------------------ */
/* 题号                                                                */
/* ------------------------------------------------------------------ */

/**
 * 按「课程序号 + 题号」生成 id，例如 s2l3q4。
 * 改动题目顺序后调用，保证 id 与位置一致（Storage 按 id 记进度）。
 */
export function renumberQuestions(sections) {
  Object.entries(sections ?? {}).forEach(([sectionId, section]) => {
    (section.lessons ?? []).forEach((lesson, lessonIndex) => {
      const lessonId = `${sectionId}l${lessonIndex + 1}`;
      lesson.id = lessonId;
      (lesson.questions ?? []).forEach((question, questionIndex) => {
        question.id = `${lessonId}q${questionIndex + 1}`;
      });
    });
  });
  return sections;
}

export function cloneData(value) {
  return JSON.parse(JSON.stringify(value));
}
