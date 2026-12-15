# 龟虽寿 · 古诗背诵练习

原生 HTML、CSS 和 ES modules 实现的四阶段背诗练习，不依赖框架或构建工具。

## 启动

打开 WebStorm 使用内置服务器。 **不要直接双击 `index.html`，浏览器会限制本地 ES modules。**


## 学习进度

若需重新从头验收，可在浏览器开发者工具的 Application/Storage 面板删除 `poem_app_state_gsz`。

## 朗读音频（预生成 mp3 + `<audio>` 播放）

朗读不再依赖浏览器 `speechSynthesis`（iOS 受手势栈限制、Android 受 TTS 引擎影响），
改为播放预生成的 mp3，`speechSynthesis` 只作为降级方案。

### 目录结构

```
js/data/src/audio/
└── 咏鹅/
    ├── 0.mp3     # s1 第 1 个 read 题（"鹅"）
    ├── 1.mp3     # s1 第 2 个 read 题（"鹅"）
    ├── ...
    └── 5.mp3     # s1 第 6 个 read 题（"红掌拨清波"）
```

- 每首诗一个目录，目录名与 `poems.json` 中的诗名一致。
- 文件名是该句在 `exercise.json` 的 **s1 阶段 read 题中的出现顺序**，从 `0` 开始。
- 按 read 题逐题生成（不是 `poem.json` 的 couplets 分段），
  因此「鹅 / 鹅 / 鹅」会生成三个独立文件，`关雎` 里重复的「窈窕淑女」也是如此。

### 朗读文本用拼音

**朗读合成的是拼音，不是汉字**——多音字（长、行、重、乐、为……）由题库作者在
`pinyinInfo.pinyin` 里定好读音，TTS 只负责念，不会再自行判断读音。合成文本取自：

1. read 题的 `pinyinInfo.pinyin`，带声调，如 `qū xiàng xiàng tiān gē`；
2. 题库漏给拼音时，按朗读序号回到 `poem.json` 取同一句，用 `pypinyin` 补注音；
3. 以上都没有时才退回汉字原文，并在日志里打一条警告。

### 生成音频

音频生成是 `scripts/data_generation/main.py` 流水线的**阶段四**，跑完题库自动执行。依赖见 `scripts/data/requirements.txt`：

```bash
pip install -r scripts/data/requirements.txt
export DEEPSEEK_API_KEY=你的密钥     # 只跑 --audio-only 时可以不设
python scripts/data_generation/main.py
```

| 命令 | 说明 |
| --- | --- |
| `python scripts/data_generation/main.py` | 完整流水线：poem.json → exercise.json → poems.json → 朗读音频 |
| `python scripts/data_generation/main.py --skip-audio` | 跳过阶段四，只更新数据 |
| `python scripts/data_generation/main.py --audio-only` | 只生成音频，不调用 AI 接口、不需要 API Key |

- 音色 `zh-CN-XiaoxiaoNeural`，语速 `+0%`，输出**单句**音频。
- 每次运行都会重新生成并覆盖已有 mp3；单句失败重试 3 次，
  失败的诗名会汇总在最后的日志里，重跑一次即可补上。
- 音频阶段只在真正执行时才 `import edge_tts`，没装依赖会记一条警告并跳过，
  不影响前面三个阶段。
- 新增诗篇：把诗名加进 `scripts/data/poems.txt` 跑完整流水线即可，音频会一并生成。
  音频阶段只处理 `poems.txt` 中列出的诗篇。

### 前端播放与降级逻辑

朗读入口统一是 `QuestionRenderer.playLine(poemEntry, lineIndex, text)`（`js/ui/QuestionRenderer.js`）：

1. 先 `new Audio(js/data/src/audio/{诗名}/{序号}.mp3)` 并 `play()`；
2. `play()` 返回的 Promise 被 reject（文件缺失 404、解码失败、浏览器拒绝播放）时，
   `console.warn` 一条日志并调用 `speak(text)` 用 `speechSynthesis` 朗读；
3. 不弹窗、不 throw，答题流程照常进行。

调用点：

- **「🔊 朗读」按钮** → `playLine(..., { auto: false })`。
- **自动朗读**（`AUTO_PLAY_DELAY_MS` 后）→ `playLine(..., { auto: true })`。
  **桌面和平板走同一条路径**，不按设备类型区别对待：进入课程前用户已经点过
  「选诗 → 选阶段 → 选课」，页面手势已存在，自动播放通常成立。
  换题时若旧题的定时器还没触发，会通过 `container.isConnected` 跳过，不会朗读旧句。

自动播放被浏览器策略拦截时（`NotAllowedError`）：

- **不降级成 `speechSynthesis`**——它同样会被策略拦，还会和 mp3 抢播放；
- 该句挂起到 `pendingAutoPlay`，等页面上任意一次 `pointerdown / touchend / click / keydown`
  再补播；换题会清掉挂起项，不会补播旧句；
- 全程不 `throw`、不弹窗。

只有**文件真的有问题**（404、解码失败）才降级到 `speak()`，并在控制台留一条 `console.warn`。

序号来源：`js/data/exercises.js` 在加载题库时，按 s1 中 read 题的出现顺序给 exercise
附加内存字段 `audioIndex`（0 开始），**不修改 exercise.json**。诗名来自 `userState.poemEntry`，
经 `LessonView` 传给渲染器。

播放前会停掉上一句的音频并 `cancel()` 排队中的 `speechSynthesis`，连续点「朗读」不会叠音。
`js/utils/speech.js` 的 `speak` / `stopSpeaking` 保持原有导出，仅作为降级方案。
