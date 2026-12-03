# 小说创作工作台

`/bookshelf`：集长短篇小说创作与本地电子书阅读于一体的工作台。顶部提供「小说创作 / 本地阅读」切换标签：主视图为完整的小说创作工作台，同时保留原本地 TXT 电子书导入与阅读体验（从总览携带 `?book=<id>` 进入时自动切入「本地阅读」）。

## 设计来源与融合

核心工程规则和状态机融合自以下 MIT 开源项目并按本工作台技术栈（Fastify + Vue 3 + SQLite）独立重写：

- [zenstory-ai/oh-story-claudecode](https://github.com/zenstory-ai/oh-story-claudecode)（MIT）：确定性去 AI 味句式扫描、退化与工程词泄漏检测、中文标点规范化、按章最小上下文组装、「作者真相 vs 读者已知」双时间线隔离。
- [alonegg/novel-suite](https://github.com/alonegg/novel-suite)（MIT）：段落长度变异系数（CV）与对话占比统计、四态伏笔账（`open / advance / resolve / defer`）、章节检查点快照与安全回滚。
- [PenglongHuang/chinese-novelist-skill](https://github.com/PenglongHuang/chinese-novelist-skill) v2.4.0（MIT）：三步向导式开书、跨作品创作偏好记忆、全书跨章节机械审读（节奏突变、人物断档、口头禅落实、高频重复短语、引号配对）。
- [lingfengQAQ/webnovel-writer](https://github.com/lingfengQAQ/webnovel-writer)（仅借鉴思想）：章节定稿后的「入账（Chapter Commit）」状态回写闭环。

## 数据模型（SQLite）

后端模块 `server/lib/novel.js` 在主库 `workbench.db` 中幂等创建 8 张关系表（开启外键级联删除）：

| 表名 | 作用 | 核心字段 |
|---|---|---|
| `novels` | 作品元信息 | `id, title, subtitle, genre, platform, pov, tone, premise, world_summary, outline, style_rules, target_words, chapter_words, status, cover_url` |
| `novel_world_entries` | 世界观与设定集 | `category (worldview/faction/location/system/rule), title, summary, content, tags_json` |
| `novel_characters` | 人物档案与实时状态 | `name, role (protagonist/antagonist/supporting/minor), archetype, personality, motivation, flaw, catchphrase, current_state, relationships` |
| `novel_volumes` | 卷纲 | `idx, title, summary, arc_goal, emotion_arc` |
| `novel_chapters` | 章节与细纲 | `volume_id, idx, title, outline, beats_json, cast_json, hook, target_words, content, summary, word_count, status (outline/draft/revised/committed), committed_at` |
| `novel_checkpoints` | 章节历史快照 | `chapter_id, label, content, word_count, created_at` |
| `novel_foreshadowing` | 伏笔账 | `code (F001…), title, detail, status (open/advance/resolve/defer), importance (high/medium/low), planted_chapter, target_chapter, resolved_chapter` |
| `novel_timelines` | 双时间线 | `layer (author_truth/reader_known), chapter_idx, story_time, title, detail, revealed` |

## 核心机制

### 1. 按章最小上下文组装（`buildChapterContext`）

为防止长篇连载后期上下文膨胀和设定遗忘，AI 生成细纲/正文/续写/扩写/润色时**不传入全书正文**，而是由后端精确拼接当前章节所需的最小上下文：

1. 作品基础设定、核心梗、世界观总览、本书文风约束（`style_rules`）与前 6 条关键世界观设定；
2. 当前卷纲与**最近 3 章的滚动摘要及上章钩子**（严格 `idx < 当前章`）；
3. **本章出场角色**（优先按 `cast_json` 过滤 + 主角，未指定时取前 6 名主要角色）的性格、动机、缺陷、口头禅与最新 `current_state`；
4. 活跃伏笔（`open / advance`，按重要度排序最多 10 条）；
5. 读者已知时间线（`chapter_idx <= 当前章`）；
6. **未揭示的作者真相**（`layer = 'author_truth' AND revealed = 0`），显式标记为隔离区，禁止角色未卜先知或旁白提前剧透。

### 2. 确定性去 AI 味与退化检查（`server/lib/novel-quality.js`）

纯 ESM 确定性规则引擎，不消耗大模型额度，毫秒级返回 0–100 自然度评分与逐行定位：

- **文本统计（`analyzeStats`）**：有效字数、段落数、均段长、段落长度变异系数 `paragraphCV`（`< 0.18` 提示机械均匀节奏）、对话占比。
- **退化与硬错误（`checkDegeneration`，`blocking`，每项 -20 分）**：相邻段复读、长句（≥12 字）复读 ≥3 次、半截断章（结尾缺少合法标点）、AI 自指/占位符/乱码泄漏、大纲工程词（`细纲/情节点/卷纲/章尾钩子` 等）漏入正文。
- **AI 高危句式（`checkAiPatterns`，`review_required` -8 分 / `advisory` -3 分）**：`不是…而是…` 对比腔、否定排比、音量反差腔（`声音不大，却…`）、文末预告片式收尾（`才刚刚开始/没人知道/命运的齿轮`）、叙述破折号密度、AI 套词密度、套式微动作、抽象总结、长段落提醒。
- **中文标点规范化（`normalizePunctuation`）**：统一省略号为 `……`、破折号为 `——`、清理正文误插的 Markdown 分隔线 `---` 与多余空行。

### 3. 全书跨章节机械审读（`runBookAudit`）

按整部作品跨章节扫描，供「全书审读」面板展示：

- **节奏突变检测**：基于已写章节中位字数，标记低于目标门槛 65%（`short`）、高于中位数 1.45×（`spike`）或低于 0.62×（`drop`）的章节；
- **人物在场度与断档预警**：统计每位角色的出场章数与总提及次数；对前期提及 ≥3 次的非主角，若连续 ≥4 章未出场后再次现身，标出断档区间；
- **口头禅落实核对**：检查角色档案中填写的 `catchphrase` 在全书正文中的实际出现次数，标出尚未落实的口头禅；
- **全书高频重复短语**：两段式 O(N) 种子延展算法提取 4–12 字高频重复短语（出现 ≥4 次）；
- **引号配对与章尾形态**：检查每章 `「」`/`『』`/`“”` 是否成对闭合。

### 4. 章节一键入账（Chapter Commit）与检查点回滚

- **检查点**：每次执行 AI 去味、扩写、重写、入账或回滚前，系统自动把当前正文存为一条 `novel_checkpoints` 快照，支持随时安全回滚。
- **章节入账**：调用语言模型从本章正文提取结构化 JSON（滚动摘要、章尾钩子、出场角色状态变更、新埋/推进/回收的伏笔、读者已知事件与作者真相候选），在单个 SQLite 事务中原子写入全部关联表并将章节标记为 `committed`。

## 后端接口

模块：`server/lib/novel.js`，注册于 `server/index.js`。所有 AI 接口复用 `server/lib/rewrite.js` 的 `cleanConfig`、`upstreamError`、`readDeltas`，模型配置取自前端「设置 → 模型配置」的语言模型（`workbench-openai`）与图片模型（`workbench-image-api`），API Key 仅随请求转发、不落盘。

| 方法与路径 | 说明 |
|---|---|
| `GET /api/novels` | 作品列表（附总字数、章数、最新章名、活跃伏笔数） |
| `POST /api/novels` | 新建作品（支持向导一次性写入世界观、角色、首卷与初始章节） |
| `GET /api/novels/:id` | 读取单书完整工作台数据 |
| `PUT /api/novels/:id`、`DELETE /api/novels/:id` | 更新作品元信息 / 删除作品（级联清理） |
| `GET /api/novels/:id/export?format=txt\|md` | 导出整书 TXT 或完整 Markdown 作品圣经（含设定、角色、伏笔与正文） |
| `GET /api/novels/:id/report` | 全书跨章节机械审读报告 |
| `POST/PUT/DELETE /api/novels/:id/world[/:wid]` | 世界观与设定集 CRUD |
| `POST/PUT/DELETE /api/novels/:id/characters[/:cid]` | 角色档案与实时状态 CRUD |
| `POST/PUT/DELETE /api/novels/:id/volumes[/:vid]` | 卷纲 CRUD |
| `GET/POST/PUT/DELETE /api/novels/:id/chapters[/:cid]` | 章节 CRUD（`GET` 附带检查点列表与最小上下文预览） |
| `POST /api/novels/:id/chapters/:cid/checkpoints` | 创建检查点快照 |
| `POST /api/novels/:id/chapters/:cid/checkpoints/:cpId/restore` | 回滚检查点（回滚前自动备份当前版本） |
| `POST /api/novels/:id/chapters/:cid/commit` | 章节一键入账（AI 提取事实并事务回写） |
| `POST/PUT/DELETE /api/novels/:id/foreshadowing[/:fid]` | 伏笔账 CRUD |
| `POST/PUT/DELETE /api/novels/:id/timelines[/:tid]` | 双时间线 CRUD（支持切换 `revealed` 揭示状态） |
| `POST /api/novels/quality/check` | 单章去 AI 味与退化体检 |
| `POST /api/novels/quality/normalize` | 单章中文标点规范化 |
| `POST /api/novels/ai/wizard` | 向导开书 AI 生成（`step: 'titles'` 候选书名 / `step: 'bible'` 初始设定包） |
| `POST /api/novels/:id/ai/stream` | NDJSON 流式创作（`mode: outline \| write \| continue \| expand \| deslop`） |

## 前端模块

| 文件 | 职责 |
|---|---|
| `src/pages/BookshelfPage.vue` | 顶层容器，提供「小说创作 / 本地阅读」切换 |
| `src/components/novel/NovelShelfView.vue` | 作品书架网格、AI 封面生成、导出与删除 |
| `src/components/novel/NovelWizardDialog.vue` | 3 步向导式开书，支持跨作品创作偏好记忆（`localStorage['workbench-novel-prefs']`） |
| `src/components/novel/NovelWorkspace.vue` | 单书 6 大分区工作台（三栏写作台 / 三级大纲 / 设定与角色 / 伏笔与双时间线 / 全书审读 / 设置与导出） |
| `src/components/novel/LocalReaderView.vue` | 原本地 TXT 电子书导入与阅读器（兼容总览书架跳转） |
| `src/utils/novel-genres.js` | 6 大分组 26 个细分题材库（含盗墓探险、民俗志怪等），内置基调与文风约束 |
| `src/utils/novel-cover.js` | 小说 3:4 竖版封面异步生成与 `/api/images/jobs/:id` 轮询封装 |
| `src/css/novel-studio.css` | 工作台样式（自适应浅色 / 深色 / 毛玻璃主题） |

## 测试

单测位于 `tests/novel.test.js`（`node --test tests/novel.test.js`），覆盖：

- 确定性去 AI 味、退化检测、标点规范化与文本统计；
- 全量 CRUD、检查点安全回滚、最小上下文作者真相隔离、Mock LLM 章节入账与 TXT/Markdown 导出；
- `runBookAudit` 人物断档、口头禅未落实、引号失衡与高频重复短语检测，以及 `GET /api/novels/:id/report`。

## 后续规划（二期）

- **写法引擎（Style Engine）**：投喂参考样章 → 客观统计与 LLM 抽取写法特征 → 按写作/润色/去味场景编译注入约束；
- **拆文库**：导入参考章节自动拆解情节点、情绪弧线与写作手法；
- **人物关系可视化图谱**：基于角色档案与势力关系渲染交互式关系网。
