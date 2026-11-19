# 自媒体大师：调研与接入

调研日期：2026-11-11。目标是用户自有作品通过创作后台浏览器分发，不依赖官方开放接口。

## 选型结论

复用 [dreammis/social-auto-upload](https://github.com/dreammis/social-auto-upload) 的抖音、小红书、快手、微信视频号模块；固定 commit 3847fff01f5434a8a32829833163cd6723cabc59。上游 MIT 许可，安装目录保留 LICENSE。查询 GitHub API 时为 16,421 Star、未归档，最近默认分支提交为 2026-10-23 北京时间的文档更新。这些数据只证明社区关注与维护活动，不证明某个账号今天可以成功投稿。

阅读范围：pyproject.toml、sau_cli.py、sau_commands/{arguments,douyin,kuaishou,xiaohongshu,bilibili}.py、对应 uploader、conf.example.py、utils/base_social_media.py、bilibili runtime、CLI 文档和许可证。

其他参考：

- [atxinsky/multi-publisher](https://github.com/atxinsky/multi-publisher)：四平台 TypeScript/Playwright 适配器，包含页面上传与投稿成功检查；Windows 工程，公众号缺失。
- [hanshan0228/multi-platform-publisher](https://github.com/hanshan0228/multi-platform-publisher)：公众号 browser 模式和独立账号会话；源码主要实现保存草稿，不等同于最终发表。
- [JimLiu/baoyu-skills 的公众号文章脚本](https://github.com/JimLiu/baoyu-skills/blob/main/skills/baoyu-post-to-wechat/scripts/wechat-article.ts)：核对公众号 ProseMirror 正文编辑器、本地图片输入和草稿保存的页面特征。本项目没有安装或执行其 Skill。

## 需要修正的上游边界

1. 上游没有公众号适配器，tencent 指的是视频号。
2. B站使用 biliup，不是纯浏览器；登录要求交互终端，普通 Node 子进程不满足其 CLI 的 TTY 要求。工作台不调用这一实现，而使用自有浏览器适配器。
3. 上游多个投稿循环会在等待结果超时后再次点击发布。工作台包装 Locator.click 和 Page.click，每种最终提交动作只允许一次；不确定结果转为 unknown，禁止自动重投。
4. SAU 不统一提供结构化结果、任务生命周期和全部平台的作品链接。桥接层输出 WB_EVENT JSON 行，不将进程退出码 0 视为公开发表成功。
5. 上游完整安装依赖 Python >=3.10,<3.13、Patchright 1.58.2、OpenCV 等。工作台审查导入闭包后仅安装三个包：Patchright、Loguru、Requests；终端二维码解码由桌面二维码辅助层替换，保留浏览器扫码，不需要 OpenCV/NumPy。Node 原生集成仍需要独立 Python 环境和浏览器，不能只增加一个 npm 包。
6. conf.BASE_DIR 同时控制账号、日志、验证码文件和辅助脚本。包装层为每个账号建立独立可写目录，只导入需要的平台，避免应用签名目录写入、Cookie 串号和全平台初始化。

## 接入结构

Vue 作品/账号/发布页 → Fastify /api/publisher → SQLite 持久化串行队列 → Python 桥接 → Patchright Chromium → 创作后台。

- 我的作品：视频、图文、公众号文章；原稿、话题、封面、分平台标题/正文；B站分区与自制/转载来源。
- 账号管理：六个平台、多账号别名、扫码登录、登录检查、移除本机登录态；安装固定版本引擎。
- 发布中心：账号操作和投稿任务、阶段反馈、停止执行、结果人工核对。
- 保留原“自媒体解析”；解析得到的内容不自动转为自己的作品，也不会自动分发。

平台实现状态：

| 平台 | 内容 | 实现 |
|---|---|---|
| 抖音 | 视频、图文 | SAU 模块；可见浏览器、账号隔离、提交去重包装 |
| 小红书 | 视频、图文 | SAU 模块；可见浏览器、账号隔离、提交去重包装 |
| 快手 | 视频、图文 | SAU 模块；可见浏览器、账号隔离、提交去重包装 |
| 微信视频号 | 视频 | SAU tencent 模块；扫码登录、独立会话、视频/简介/话题/封面、保存草稿，单次提交后等待作品列表跳转 |
| B站 | 视频 | 自有页面适配器：上传、标题/简介/标签、封面、分区、原创类型、点击投稿 |
| 公众号 | 文章 | 自有页面适配器：纯文本正文及段落、末尾配图、封面、保存草稿、发表确认；管理员扫码需人工 |

上述是代码接入范围，不是六个平台真实账号投稿验收。自有适配器的选择器须在真实账号后台验证；页面变化或无法唯一定位时停止，不猜测点击。公众号正文目前不支持 Markdown/HTML 排版和原位插图，配图按素材顺序附在正文末尾。

## 状态与重复发布

- queued：等待；running：准备/上传；waiting_user：登录、验证或确认；submitting：已进入提交动作。
- submitted：上游已完成投稿流程或B站显示投稿成功，不保证审核通过或公开可见。
- draft：公众号保存返回草稿编号；published：公众号出现明确发表成功，或用户已在平台核对。
- unknown：提交结果无法确认；服务中断时不重放发布。用户须先在原平台核查，再标记“已发布”或“确认未发布”。
- 相同作品和账号的待执行、已提交、未知或已发布记录阻止重复分发；仅明确失败或取消后允许重新分发。
- 每次分发保存不可变内容快照；编辑原稿不改变已排队内容。
- 全局串行执行，减少带宽争用与账号浏览器互相影响。

## 本地运行与桌面打包

进入“自媒体大师 → 账号管理”，安装引擎，再添加账号并扫码登录。Windows/macOS 优先使用已安装的 Chrome/Edge，使用独立临时浏览器上下文与按账号存储的会话，不读取用户日常浏览器配置；未安装浏览器时由安装器下载专用 Chromium。

首次安装需要互联网及 Python 3.10–3.12。WORKBENCH_PUBLISHER_CHROME 可指定浏览器可执行文件。WORKBENCH_PUBLISHER_PYTHON 可指定用于创建虚拟环境的解释器。引擎不会静默追踪上游 main，也不自动更新 biliup。

可选手动安装命令（在 PowerShell 中）：

~~~powershell
pwsh -NoProfile -Command "python server/python/setup_publisher.py server/data/publisher/engine"
~~~

网络较慢时安装脚本支持 --index-url 指定 Python 包索引；该参数只影响本次安装，不修改系统 pip 配置。缺少本机浏览器时，Chromium 由 Patchright 官方安装器下载。

资源位置：

- <数据目录>/publisher/engine：固定版本源码、LICENSE、Python 虚拟环境和安装状态。
- <数据目录>/publisher/assets：导入的作品原件；单个文件最大 2GB。
- <数据目录>/publisher/sessions/<账号UUID>：Cookie、浏览器状态、上游运行日志；不上传到第三方。
- <数据目录>/publisher/runs/<任务UUID>：不可变请求快照与异常页面截图。
- SQLite publisher_* 表：作品、素材、账号元信息与任务。

desktop/payload.js 已复制 server/lib 和 server/python，桥接及安装器随核心包分发。Python/Chromium 引擎不放入签名的应用目录，须在目标机器安装；当前不提供独立离线引擎包。

备份恢复保留当前 publisher_* 表，与 library_items 相同，避免恢复旧任务触发重复投稿或还原不匹配的素材索引。数据库备份会包含元数据，普通恢复不会覆盖这组表；素材与会话目录需要单独备份。会话属于敏感本机文件，不应共享或提交 Git。

## 验证范围

自动测试覆盖真实 Fastify + SQLite：作品快照、多账号队列、素材与平台校验、标题覆盖、跨站请求拦截、重复投稿保护、提交未知状态、重启不重放、缺失文件。前端进行素材导入、作品保存、分发空态与账号管理联调。

真实登录、各平台投稿及审核结果依赖用户账号，需要后续扫码验收；离线测试不会发布内容。

本机联调：引擎安装完成，三个 SAU 平台的真实模块导入和参数解析通过；新增发布模块 Node 测试和 Python 提交去重测试通过。全量离线回归发现既有 tests/music.test.js 的 watcher 在测试结束后引用 document，单独复现同样失败。未修改该音乐模块。

## 微信视频号接入

账号管理选择“微信视频号”，添加账号后扫码登录。视频作品可选择该账号分发，支持简介、话题与可选竖版封面；短标题由上游根据作品标题生成。当前不开放图文、定时发布或合集；分发弹窗可选择“同步草稿”，通过上游 --draft 保存至视频号草稿箱。上游图文方法仍为未实现占位。

工作台替换 tencent 的 submit_publish：按操作只点击一次唯一可见的“发表”或“保存草稿”按钮，不使用 JavaScript 强制点击、不重试提交；只有跳转到视频号助手作品列表才记为 submitted（发布）或 draft（保存草稿）。超时、浏览器中断或管理员确认未完成时记为 unknown，需人工核对。真实账号扫码及投稿尚待验收。

## 平台草稿能力

分发操作提供“发布作品”和“同步草稿”。视频号视频与公众号文章支持平台草稿箱；前端在草稿模式禁用不支持的账号，后端在创建任何任务前验证全部账号，Python 桥接也拒绝不支持的 SAU 草稿任务。抖音、小红书、快手在当前固定版本的 CLI 和上传模块均无草稿实现，B站自有适配器暂未实现，因此不开放。工作台本地作品不等于平台草稿。

视频号草稿使用上游 --draft，并替换最终提交方法以避免重复保存；超时记为 unknown，可在原平台核对后标记草稿成功或未保存。草稿记录继续阻止相同作品和账号重复分发，需在平台草稿箱继续编辑、发表。自动测试验证了保存按钮选择、超时不重试、不支持平台拦截及真实上游参数解析；真实账号草稿箱保存尚未验收。
