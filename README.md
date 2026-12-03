# 磨坊工作台

本机运行的个人效率工具集：待办、日历、客户管理、笔记、信息管理、资料库、小说创作、自媒体解析与发布、AI 创作（图片、视频、桌宠）和多格式文件转换。浏览器版只监听 `127.0.0.1`。桌面版基于 Tauri 2，支持 Windows 和 macOS，可以完全离线安装，另外还有灵动岛和桌宠。

- [功能](#功能)
- [技术栈](#技术栈)
- [快速开始](#快速开始)
- [目录结构](#目录结构)
- [常用脚本](#常用脚本)
- [配置与环境变量](#配置与环境变量)
- [数据与备份](#数据与备份)
- [外部引擎](#外部引擎)
- [测试](#测试)
- [桌面版构建与发布](#桌面版构建与发布)
- [开发约定](#开发约定)
- [相关文档](#相关文档)

## 功能

| 路由 | 模块 | 说明 |
|---|---|---|
| `/` | 总览 | 可编辑布局的卡片：笔记、书架/资料库、档案库、工具、倒数日、天气、订阅源等 |
| `/tasks` | 待办任务 | 快速添加、详情、提醒 |
| `/calendar` | 日历 | 任务、到期日与费用汇总 |
| `/customers` | 客户管理 | 客户档案：姓名、手机号、微信号（可存二维码）、来源、标签、备注；手机号或微信号重复时提醒；身份证号要先设置并解锁主密码，加密保存 |
| `/info` | 信息管理 | 账号、订阅、服务器、域名等记录；密码字段可用主密码加密 |
| `/notes` | 每日笔记 | TipTap 富文本，按日期、分类、关键字分页查询，可导出 |
| `/canvas` | 无限画布 | 可缩放、拖动的 AI 创作白板：文本、笔记、图片、视频四种卡片，连线传递提示词、参考图和视频首帧，图片卡和视频卡直接调用生成接口，可一键按顺序运行整条流程；自动保存、撤销重做，见 [说明](docs/canvas.md) |
| `/library` | 资料库 | 多级文件夹、批量上传（单文件 ≤ 2GB）、常用格式本地预览 |
| `/bookshelf` | 小说创作 | 长短篇小说创作工作台（向导开书、世界观/人物设定、三级大纲、按章最小上下文流式写作、去 AI 味体检、伏笔与双时间线、全书审读、AI 封面与 TXT/MD 导出），顶部子标签保留原本地 TXT 电子书阅读，见 [说明](docs/novel-studio.md) |
| `/media/works`、`/media/jobs`、`/media/accounts` | 自媒体大师 | 作品管理、抖音/小红书/快手/B站/微信视频号/公众号浏览器分发、账号登录与发布队列，支持视频号/公众号同步平台草稿箱，见 [接入说明](docs/media-publishing.md) |
| `/media/rewrite` | 稿子转写 | 把文字稿（解析结果“提取字幕”后带入，或直接粘贴）整理成通顺文字稿、按目标平台（抖音/快手口播、视频号口播、小红书笔记、公众号文章）改写，或提炼要点；也可以只写一个想法或主题直接出稿；需在“设置 → 模型配置”填写 OpenAI 协议的接口地址、Key 和模型名称，结果流式显示，可编辑、复制、存为笔记（归入“转写稿”分类）；每次转写完成会自动存入历史记录（最近 100 条，可随时恢复），系统提示词可在页面上查看和修改 |
| `/ai/image` | 图片生成 | OpenAI 协议（`/images/generations`、带参考图用 `/images/edits`）；提示词、比例与分辨率、质量、参考图，支持 PNG / JPEG / WebP 以及 gpt-image-2.6 系列的 GIF 动图和 SVG 矢量图，结果保存在本机，可回看、复用、下载；在“设置 → 模型配置”里填地址、Key 和模型（可沿用语言模型的地址和 Key），见 [说明](docs/ai-studio.md) |
| `/ai/reverse` | 反推提示词 | 放一张图片（拖入、粘贴或点选），用支持识图的对话模型反推出能画出类似画面的提示词；可选通用 / Midjourney / 标签三种格式、完整复刻或只要风格、详细程度和语言，结果一键带到“图片生成”；用“设置 → 模型配置”的地址和 Key，识图模型可单独填，见 [说明](docs/ai-studio.md#反推提示词) |
| `/ai/video` | 视频生成 | OpenAI 协议（Sora：`/videos` 创建、查询进度、下载内容）；可附首帧参考图，完成后视频和封面保存在本机，刷新页面会接上未完成的任务 |
| `/ai/pet` | 桌宠工坊 | 像聊天一样说一句想要的桌宠，或附一张自家宠物照片，用图片接口自动生成 5 个动作，一键换上桌宠。待机、走路、睡觉带动画帧，走路最多 12 帧 |
| `/media-parser` | 自媒体解析 | 抖音、小红书、B 站、快手、TikTok、YouTube、X；可选实测最高画质 |
| `/toolbox/images` | 图片处理 | 批量压缩、缩放、格式转换（≤ 20 张，单张 ≤ 20MB） |
| `/toolbox/gif` | GIF 制作 | 多张图片按顺序合成 GIF，可调比例、尺寸、帧间隔、颜色数（≤ 20 帧） |
| `/toolbox/files` | 文件转换 | 文档、表格、演示、图片、音视频、EPUB、数据、字幕互转；多图合并 PDF；PDF 转 Word |
| `/toolbox/test-video` | 测试视频生成 | |
| `/toolbox/food` | 今天吃什么 | |

全局支持壁纸与毛玻璃主题、深浅色、自动备份。旧路由 `/accounts`、`/servers`、`/domains` 重定向到 `/info`。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | Vue 3、Vue Router、Vite、Element Plus（中文）、Tailwind CSS 4、TipTap、Tabler Icons |
| 后端 | Node.js 22+、Fastify 5、better-sqlite3、sharp |
| 媒体与转换 | youtubei.js、mediabunny、pdf-lib、exceljs、docx；外部引擎 LibreOffice / FFmpeg / Pandoc / Python |
| 桌面 | Tauri 2（Rust）、NSIS 安装包、内置 WebView2 离线安装器 |

## 快速开始

环境要求：Node.js ≥ 22。外部引擎按需安装，见[外部引擎](#外部引擎)。

```bash
npm install
npm start
```

打开 <http://127.0.0.1:5173>。`npm start` 同时启动：

- 后端 Fastify：`127.0.0.1:3001`（`server/index.js`）
- 前端 Vite：`127.0.0.1:5173`，`/api` 代理到 3001

桌面开发运行 `npm run desktop:dev`（需要 Rust）。这个命令同时启动本地后端和 Vite。主窗口、灵动岛和桌宠的前端都能热更新，开发数据用 `server/data`。启动前先退出已经在运行的 `npm start`，或其他占用 3001、5173 端口的开发服务。**后端不热更新**，改了 `server/` 下的代码要重启这个命令。窗口结构和通信方式见 [桌面端开发说明](docs/desktop-architecture.md)。

也可分开启动：`npm run server` 和 `npm run dev`。

### 桌宠

桌面端在任务栏 / Dock 上方有一只桌宠（设置 → 桌宠）：会走动、犯困睡觉，可以拖起来松手掉回地面；待办和倒数日提醒、后台任务完成时冒气泡，点气泡回到对应页面；右键是快捷菜单。形象可以换成自己的素材：待机、走路、睡觉、开心、被拎起来五个动作各传一张 GIF / APNG / WebP 动图或横向序列帧（`/api/pet`，存在 `<数据目录>/pet/`），没传的用待机图，都没有就用内置形象；也可以在“桌宠工坊”（`/ai/pet`）说一句话自动生成整套。窗口透明部分会让鼠标穿过去，不挡后面的窗口。

### 灵动岛

桌面端屏幕顶部有一个灵动岛（设置 → 灵动岛）：收起时是一个胶囊，悬停或有新动态时展开成面板。面板里显示待办和倒数日提醒、后台任务进度（如字幕提取），以及微信、QQ 的未读数（只看有几条，不读内容）。形态、皮肤、要显示哪些活动、是否固定展开都可以在设置里改。关闭主窗口后可以继续在后台运行。

把文件拖到灵动岛上，会展开出两个落点：

- **资料库**：服务端按本机路径保存一份副本到资料库根目录（`POST /api/library/import`，重名自动加 `(1)`；暂不支持文件夹）。
- **回收站**：把原文件移到系统回收站，可在系统里还原。macOS 调用 `NSFileManager.trashItemAtURL`（废纸篓），Windows 通过 PowerShell 的 `SendToRecycleBin`。只有刚拖进来的路径才会被处理（`island_trash` 校验授权）。

## 目录结构

```text
src/                    前端
  pages/                路由页面
  components/           组件（overview/ info/ tasks/ settings/ 按模块分组）
  state/                共享状态（响应式 store）
  utils/                前端工具函数
  css/                  全局与页面样式
server/
  index.js              Fastify 入口，注册各模块路由
  lib/                  业务模块，每个模块导出 registerXxx(app, db)
  python/               PDF 转 Word / PDF 导出脚本
  data/                 SQLite 数据库、资料库原件、备份（不提交）
desktop/                桌面版准备脚本、后端引导、NSIS 钩子、冒烟测试
src-tauri/              Tauri 壳（Rust）：主窗口、灵动岛、桌宠、聊天未读
island.html、pet.html   灵动岛、桌宠窗口的页面入口
tests/                  node:test 测试；*-live.js 为联网验证
docs/                   专题说明
public/                 静态资源
artifacts/              构建产物、截图、报告（不提交）
```

后端模块与路由前缀一一对应，例如 `server/lib/notes.js` → `/api/notes`、`server/lib/engines.js` → `/api/engines`。

## 常用脚本

| 命令 | 作用 |
|---|---|
| `npm start` | 同时启动后端与前端开发服务器 |
| `npm run dev` / `npm run server` | 只启动前端 / 只启动后端 |
| `npm run build` | 构建前端到 `dist/` |
| `npm test` | 运行全部离线测试 |
| `npm run desktop:engines` | 生成离线引擎包（Windows / macOS） |
| `npm run desktop:build` | 构建核心安装包（Windows） |
| `npm run desktop:release` | 引擎包 + 核心安装包（Windows） |
| `npm run desktop:mac` | 构建 macOS `.app` / `.dmg`（当前架构） |
| `npm run desktop:test` | 桌面产物冒烟测试（Windows / macOS） |

## 配置与环境变量

开发模式无需任何配置。以下变量主要由桌面引导脚本设置，也可用于自定义部署或调试：

| 变量 | 说明 |
|---|---|
| `WORKBENCH_PUBLISHER_CHROME` | 发布引擎使用的 Chrome/Chromium 可执行文件；默认自动发现 |
| `WORKBENCH_PUBLISHER_PYTHON` | 发布引擎安装时使用的 Python 3.10–3.12 解释器 |
| `WORKBENCH_DATA_DIR` | 数据目录，默认 `server/data` |
| `WORKBENCH_DESKTOP` | `1` 时启用桌面模式：托管 `dist`、要求会话令牌 |
| `WORKBENCH_PORT` | 桌面模式端口，默认 `38641` |
| `WORKBENCH_SESSION_TOKEN` | 桌面模式会话令牌，经 `/__desktop/start?token=` 换取 HttpOnly Cookie |
| `WORKBENCH_READY_FILE` | 后端就绪后写入监听地址的文件 |
| `WORKBENCH_SOFFICE` / `WORKBENCH_FFMPEG` / `WORKBENCH_PANDOC` / `WORKBENCH_CALIBRE` | 指定外部引擎可执行文件 |
| `WORKBENCH_PDF_PYTHON` | PDF 转 Word 使用的 Python，默认 `.venv-pdf` |
| `WORKBENCH_ASR_PYTHON` / `WORKBENCH_ASR_MODELS` | 语音转文字的 Python 与模型目录，默认 `.venv-asr`、`artifacts/asr-models` |
| `WORKBENCH_BUNDLED_ENGINES` | 安装目录内的引擎目录 |
| `WORKBENCH_PACK_DIRS` | 扫描离线引擎包的目录，按系统路径分隔符分隔 |
| `WORKBENCH_7Z` | 解压引擎包用的 7z，缺省时依次尝试 PATH 中的 7z/7zz 和 tar |

AI 接口（Base URL、API Key）、壁纸等在应用内“设置”中配置。

## 数据与备份

| 数据 | 位置 |
|---|---|
| 待办、客户、笔记、信息管理、书签、倒数日、订阅源、解析历史、资料库元数据 | `<数据目录>/workbench.db`（SQLite，明文） |
| 资料库原件 | `<数据目录>/library/` |
| 桌宠素材 | `<数据目录>/pet/`（不进备份） |
| 桌宠工坊记录 | `<数据目录>/pet-studio/`（不进备份） |
| 生成的图片、视频 | `<数据目录>/generated/images`、`generated/videos`（记录在 SQLite 的 `gen_images`、`gen_videos`） |
| 自动备份 | `<数据目录>/backups/`，每天一次，保留 14 份 |
| 部分界面偏好 | 浏览器 IndexedDB / localStorage |

- 设置 → 数据备份可导出、导入和恢复；恢复前会自动另存一份当前数据。
- 备份 **不包含** 资料库原件、生成的图片和视频文件、书架电子书和浏览器 IndexedDB 中的数据，需另外保存。
- 信息管理的密码字段在设置主密码后加密存储，否则为明文。
- 桌面版数据目录：Windows 在 `%LOCALAPPDATA%/com.personal.workbench/`，macOS 在 `~/Library/Application Support/com.personal.workbench/`。和浏览器版的数据互相不迁移。

## 外部引擎

文件转换页只列出本机实际可用的目标格式，缺少引擎不影响其他功能。

| 引擎 | 用途 | 开发环境安装 |
|---|---|---|
| LibreOffice | Word / Excel / PPT / ODF 互转、导出 PDF | Scoop 或官方安装包 |
| FFmpeg + FFprobe | 音视频、字幕转换；最高画质探测与合并 | Scoop / Homebrew，加入 PATH |
| Pandoc | Markdown / HTML / EPUB / RST / LaTeX 互转 | Scoop / Homebrew |
| Python + pdf2docx | PDF 转 Word、提取文字、分页图片 | `.venv-pdf`，见 [PDF 转 Word 说明](docs/pdf-to-word-sources.md) |
| FunASR SeACo-Paraformer（ONNX） | 视频/音频转文字稿和 SRT 字幕，支持热词；仅普通话 | `.venv-asr` + `artifacts/asr-models`，见下文“语音转文字” |

桌面版不内置引擎，以离线引擎包（`.wbpack`）单独分发，可在安装时勾选或在“设置 → 转换引擎”中导入，见[桌面发行说明](docs/desktop-windows.md)。

### 语音转文字

解析结果的视频和资料库里的音视频都有“提取字幕”（语音转文字）：FFmpeg 抽出 16kHz 单声道音频，`server/python/asr_transcribe.py` 在本机识别，输出带时间的字幕行，可复制、下载 SRT/TXT 或存为每日笔记。

- 模型：SeACo-Paraformer（支持热词，默认取标题里的 #话题 和书名号）+ FSMN 语音检测 + CT 标点，均为 ONNX 量化版，共约 640MB，CPU 即可，6 分钟视频约 10–20 秒。
- 切分用 FSMN 的逐帧分数自行在 ≥800ms 停顿处断开（funasr-onnx 自带的后处理在背景音乐下只会按时长硬切），超过 60 秒的段在最长停顿处再切。
- 长时间却字很少的段（多为背景音乐、音效被识别成字）标记为 `sparse`，界面标黄提示。
- 同一时间只跑一个转写。转写任务本身保存在内存、一小时后清除；但**解析结果里的视频**提取完字幕后，后端会自动把字幕存进那条解析历史（`parse_transcripts` 表，按“历史记录 + 第几个视频”），再次打开历史记录时按钮带对勾，点开直接看到保存的字幕，SRT/TXT 也从保存的字幕导出；删除历史记录或超出 200 条时一并清除。资料库里的文件目前不保存。
- 解析结果的视频还有“提取音频”：`POST /api/extract-audio` 用 FFmpeg 把音轨抽成 m4a 下载（优先直接拷贝音轨，不重新编码；不是 AAC 时重新编码成 192k AAC），不占用转写引擎。

本地开发：

```bash
python3.12 -m venv .venv-asr
.venv-asr/bin/python -m pip install -r server/python/requirements-asr.lock.txt
.venv-asr/bin/python -m pip install --no-deps funasr-onnx==0.4.9
```

模型放在 `artifacts/asr-models/{seaco,vad,punc}`，每个目录含 `model_quant.onnx`、`config.yaml` 等（seaco 另含 `model_eb_quant.onnx`）。

### 自媒体解析

由项目内 Node 模块实现，只读取公开页面，不绕过登录、付费或 DRM，不依赖 Python、yt-dlp 或外部 skills。平台改版、登录要求、地域与网络限制可能导致解析失败。

- **标准画质**：直接使用接口返回的地址。
- **最高可用画质**：逐个下载候选，用 FFprobe 实测像素、码率、帧率和大小排序；音视频分离时由 FFmpeg 流复制合并。单个候选 ≤ 512MB，总下载 ≤ 1GB / 180 秒。报告在 API 的 `quality_report` 字段。
- 解析历史按链接与画质去重，保留最近 200 条。

可独立调用：

```js
import { parseMedia } from './server/lib/media-parser.js'
import { prepareMedia } from './server/lib/media-quality.js'
import { platformReferer } from './server/lib/platforms.js'

const result = await parseMedia('作品链接或分享内容')
const highest = await prepareMedia(result, { original: true, referer: platformReferer(result.platform) })
```

## 测试

```bash
npm test                                  # 全部离线测试
node --test tests/engines.test.js         # 单个文件
node tests/media-parser-live.js           # 联网验证（不进 CI，结果受平台影响）
```

- 依赖外部引擎的用例在引擎缺失时自动跳过。
- `*-live.js` 访问真实平台，只用于手动验证适配器，不保证公开链接长期可用。
- 桌面产物用 `npm run desktop:test` 在清空 PATH 的环境下验证。

## 桌面版构建与发布

Windows 包只能在 Windows x64 上构建，需要 Rust（MSVC）、Visual Studio C++ 构建工具，以及 Scoop 中的 7-Zip、FFmpeg、Pandoc、LibreOffice。

```bash
npm run desktop:release
```

产物位于 `artifacts/release/`：

```text
磨坊工作台_x.y.z_x64-setup.exe   核心安装包（Tauri + Node + 前端 + 后端）
engines/office.wbpack            LibreOffice
engines/media.wbpack             FFmpeg / FFprobe
engines/pandoc.wbpack            Pandoc
engines/pdf-word.wbpack          Python + pdf2docx
engines/asr.wbpack               语音转文字（Python + ONNX Runtime + 模型）
```

整个目录拷贝分发即可离线安装，不需要的引擎包可以不带。后端仅监听本机端口，并用每次启动生成的会话令牌限制访问。详细步骤、目录约定和验证方法见 [docs/desktop-windows.md](docs/desktop-windows.md)。

### macOS

在 macOS 上需要 Xcode 命令行工具和 Rust（rustup），然后运行：

```bash
npm run desktop:mac
```

产物为 `artifacts/release/磨坊工作台_x.y.z_aarch64.dmg`，只包含当前机器架构的核心功能（Node 和原生模块按本机架构裁剪），不含转换引擎。

macOS 引擎包由同一个脚本生成，来源是官方安装包和 Homebrew：

```bash
brew install ffmpeg dylibbundler
# 下载到 artifacts/engine-sources/：
#   LibreOffice_<版本>_MacOS_aarch64.dmg                    download.documentfoundation.org
#   pandoc-<版本>-arm64-macOS.zip                           github.com/jgm/pandoc/releases
#   cpython-<版本>-aarch64-apple-darwin-install_only.tar.gz github.com/astral-sh/python-build-standalone/releases
npm run desktop:engines
```

macOS 引擎包为 tar.xz 归档，保留 LibreOffice 的官方签名。FFmpeg 依赖的 Homebrew 动态库会被复制进包内，并改为相对路径加载；PDF 依赖按 `server/python/requirements-pdf.lock.txt` 安装。安装后在“设置 → 转换引擎”中导入，`npm run desktop:test` 会验证完整流程。

安装包使用 ad-hoc 签名，没有经过苹果公证，适合自用或发给朋友测试。只能在和构建机同架构的 Mac 上运行，在 Apple 芯片的 Mac 上打的包，Intel Mac 打不开。

第一次打开会被系统拦下，处理方法：

1. 把应用拖进“应用程序”，双击一次，提示无法打开时点“完成”。
2. 打开“系统设置 → 隐私与安全性”，往下拉，点“仍要打开”。
3. 如果还是打不开，在终端运行：

```bash
xattr -dr com.apple.quarantine /Applications/磨坊工作台.app
```

打包时只扫描 `server/index.js` 和 `server/lib/` 的依赖，不会把开发机的 `server/data` 打进去，详见[桌面端开发说明](docs/desktop-architecture.md#打包注意)。

## 开发约定

- **后端模块**：一个文件一个领域，导出 `registerXxx(app, db, …)`，在 `server/index.js` 注册；路由统一以 `/api/<模块>` 开头，错误返回 `{ error: '中文提示' }`。
- **数据库变更**：在模块内做幂等迁移（`CREATE TABLE IF NOT EXISTS`、`upgradeXxx(db)`），从备份恢复后也会执行。
- **外部进程**：使用 `execFile` 和参数数组，设置超时和 `windowsHide`，不拼接 shell 命令。
- **前端状态**：跨页面状态放在 `src/state/`，纯函数放在 `src/utils/` 以便测试。
- **回车提交**：输入框按回车提交时，先用 `src/utils/ime.js` 的 `isImeEnter(event)` 判断，避免中文输入法选词的回车被当成提交。
- **下载链接**：要带 `download` 属性，桌面端才会弹出“存储为”对话框；没带的话 macOS 会把整个窗口跳到文件上，回不来。
- **错误提示**：后端用 `server/lib/http-error.js` 抛带状态码的中文错误；网络错误用 `server/lib/network-error.js` 转成中文说明。
- **测试**：新增后端模块或纯函数时，在 `tests/` 下补充 `node:test` 用例；依赖外部工具的用例要能自动跳过。
- **提交**：不提交 `server/data/`、`artifacts/`、`.venv-pdf/` 和任何个人数据。

## 相关文档

| 文档 | 内容 |
|---|---|
| [desktop-windows.md](docs/desktop-windows.md) | Windows 桌面版构建、离线引擎包与验证 |
| [desktop-architecture.md](docs/desktop-architecture.md) | 桌面端开发：三个窗口、权限与通信、下载处理、桌宠、开发和打包的坑 |
| [media-publishing.md](docs/media-publishing.md) | 自媒体大师：各平台浏览器发布的选型与接入 |
| [ai-studio.md](docs/ai-studio.md) | 图片生成、视频生成、桌宠工坊：接口协议、配置、任务流程与限制 |
| [canvas.md](docs/canvas.md) | 无限画布：卡片与连线规则、生成流程、操作与快捷键、接口、备份范围与已知限制 |
| [novel-studio.md](docs/novel-studio.md) | 小说创作工作台：SQLite 8 表模型、最小上下文组装、去 AI 味与全书审读引擎、入账机制与接口 |
| [file-conversion-engines.md](docs/file-conversion-engines.md) | 多格式转换的引擎、支持范围与限制 |
| [pdf-to-word-sources.md](docs/pdf-to-word-sources.md) | PDF 转 Word 的 Python 环境 |
| [native-file-reveal.md](docs/native-file-reveal.md) | 在系统文件管理器中定位文件 |
| [design-qa.md](docs/design-qa.md) | 界面设计检查记录 |
