# 桌面端开发说明（Tauri 2）

桌面端的结构、窗口之间怎么通信，以及开发时容易踩的坑。打包和发行步骤见 [desktop-windows.md](desktop-windows.md) 和 README 的“桌面版构建与发布”。

## 结构

```text
src-tauri/src/
  main.rs           启动后台、建主窗口（含下载处理）、托盘与菜单、注册命令
  island.rs         灵动岛窗口：胶囊 / 面板尺寸、活动列表、拖入文件、移到回收站
  pet.rs            桌宠窗口：贴着任务栏 / Dock 移动、鼠标穿透、右键菜单、拖入文件
  chat.rs           微信、QQ 未读数（macOS 读 Dock 角标）
  chat_windows.rs   Windows 版：监听任务栏闪动和系统通知
src-tauri/permissions/   自定义命令的权限声明（chat / island / pet）
island.html + src/island.js   灵动岛页面入口
pet.html + src/pet.js         桌宠页面入口
```

启动顺序（正式包）：

1. `main.rs` 用安装包里的 Node 启动 `server/index.js`。环境变量有 `WORKBENCH_DESKTOP=1`、数据目录、会话令牌和就绪文件。
2. 等后台写出就绪文件，最多 90 秒。后台提前退出就报错，日志在数据目录的 `backend.log`。
3. 建三个窗口：`main`、`island`、`pet`。三个窗口加载的都是 `http://127.0.0.1:<端口>/__desktop/start?token=…`，灵动岛和桌宠多一个 `&view=island` 或 `&view=pet`。后台用令牌换成 HttpOnly Cookie，再跳到对应页面。
4. 关闭应用时结束后台进程树。

开发时（`npm run desktop:dev`）由 `tauri dev` 启动本地后端和 Vite，三个窗口都能热更新，数据用 `server/data`。

## 窗口通信

三个窗口加载的都是**外部地址**（127.0.0.1），Tauri 默认不给外部页面任何 IPC 权限。所以每个窗口能调的命令，都在 `grant_access` 里用 `CapabilityBuilder::remote(<后台地址>/*)` 按窗口单独放开：

| 窗口 | 能调的命令 | 能监听的事件 |
|---|---|---|
| `main` | `island_publish`、`pet_publish`、`chat_unread`、`chat_activate` | `island-action`、`pet-action` 等 |
| `island` | `island_ready / expand / action / trash / pointer*`、`island_debug` | 主窗口推过来的状态 |
| `pet` | `pet_ready / say / screen / move / hit / menu / action / trash` | `pet-state`、`pet-bubble`、`pet-command`、`pet-hover`、`pet-drag` |

数据流：

- **主窗口 → 灵动岛 / 桌宠**：主窗口把要显示的东西（活动、提醒、音乐、桌宠素材版本号）用 `*_publish` 交给 Rust。Rust 校验长度和格式后，用 `emit_to` 转给对应窗口。灵动岛和桌宠窗口不直接请求业务接口，只显示主窗口给的数据。
- **灵动岛 / 桌宠 → 主窗口**：用户的操作走 `island_action` / `pet_action`。Rust 只放行白名单里的操作：`open`、`music-open`、`quit`、`go:<路由名>`、`refresh-tasks`、`track-transcribe:<任务编号>`。之后发 `island-action` / `pet-action` 给主窗口执行。只有“打开某处”这类操作才把主窗口带到前台。
- **新增命令**时要同时改三处：
  1. `permissions/*.toml` 里加权限。
  2. 在 `grant_access` 里给对应窗口放开。
  3. 在 `main.rs` 的 `generate_handler!` 里注册。
  三处缺一处，页面调用都会报“not allowed”。
- 前端用 `window.__WORKBENCH_DESKTOP__`（主窗口的初始化脚本注入）判断是不是桌面端。设置里的“灵动岛”“桌宠”标签页只在桌面端显示。

### 下载

WebKit（macOS）遇到图片、视频这类能直接显示的文件，默认会把整个窗口跳到文件地址。跳过去以后没有返回按钮，窗口就卡住了。所以主窗口在 `main.rs` 里注册了 `on_download`：

- 带 `download` 属性的链接先弹出系统的“存储为”对话框（`rfd`）。默认位置是上次保存的文件夹，第一次是“下载”文件夹。用户点取消就不下载。
- 下载完成后，Rust 用 `webview.eval` 派发 `workbench-download` 事件（`{ success, name, folder }`）。不走 IPC，是因为下载完成的回调拿不到前端的 invoke 通道，`eval` 最简单。`App.vue` 收到事件后弹出“已保存到…”的提示。
- 因为桌面端会弹「存储为」对话框，图片生成详情里的按钮在桌面端叫“另存为”，浏览器里仍叫“下载”。旁边的“打开所在文件夹”定位的是数据目录里的原始图片（`POST /api/images/:id/reveal`），不是另存的副本。
- **所以前端所有“下载”链接都必须带 `download` 属性**（`<a :href :download="文件名">`）。没带的话，WebKit 不会走下载流程，又会把窗口跳走。目前带了的地方有：图片生成、视频生成、解析结果、资料库。

### macOS 标题栏

主窗口在 macOS 上用 `TitleBarStyle::Overlay` + `hidden_title`：没有灰色标题栏，红黄绿三个按钮浮在侧栏左上角（`traffic_light_position(28, 27)`），内容铺到窗口顶部。Windows 保持系统标题栏。

- 初始化脚本给 `<html>` 加 `data-titlebar="overlay"`，`sidebar.css` 据此把侧栏顶部留出 44px 给按钮，改按钮位置时两边一起改。
- 没有标题栏以后，靠页面上的 `data-tauri-drag-region` 拖动窗口、双击放大：侧栏（只限空白处）、侧栏品牌行和顶部工具栏（`deep`，按钮和输入框除外）。主窗口的权限里因此加了 `core:window:allow-start-dragging` 和 `core:window:allow-internal-toggle-maximize`（`island.rs` 的 `grant_access`）。

### 拖入文件

主窗口建窗时调用了 `disable_drag_drop_handler()`，关掉 Tauri 自带的文件拖放处理。开着的话，拖进主窗口的文件会被 Tauri 截走，网页收不到 HTML5 的 `drop` 事件，参考图、资料库上传、反推提示词的拖入都会失效。灵动岛和桌宠窗口要靠 Tauri 的 `DragDrop` 事件拿到文件路径，保持默认。

关掉以后，文件掉在页面上没有落点的地方时，WebKit 会把整个窗口跳到这个文件。`src/main.js` 在 `window` 上兜底：冒泡上来还没被处理的文件 `dragover` / `drop` 一律 `preventDefault`，鼠标显示“不能放”。所以**页面里的上传区必须自己 `preventDefault`**（`@dragover.prevent`、`@drop.prevent`），否则会被当成没人接收。

## 桌宠

- 窗口固定 360×440（`pet.rs` 的 `WINDOW`，和 `DesktopPet.vue` 的 `W/H` 要一致），贴着任务栏 / Dock 上沿左右走。
- **鼠标穿透**：页面把桌宠和气泡的矩形用 `pet_hit` 报给 Rust。Rust 每帧检查鼠标在不在这些矩形里，不在就让窗口忽略鼠标，所以透明部分不挡后面的窗口。
- 拖文件到桌宠上（`pet-drag`）和灵动岛一样，可以放进资料库或移到回收站。回收站只处理刚拖进来的路径。
- 显示尺寸的规则在 `src/utils/pet-brain.js`（`displayHeight`、`assetBox`），有单元测试：
  - 设置里的“大小”是普通形象的高度。
  - 瘦高形象（帧宽高比小于 0.75）按面积放大。
  - 最高、最宽都不超过 340。
- **素材换了以后桌宠窗口不会自己重新读**。素材只在桌宠窗口挂载时读一次，或者在主窗口发布新的 `assets` 版本号时重读。所以用 curl 直接调 `/api/pet-studio/jobs/:id/apply` 时，桌宠不会变，要从页面上点“设为我的桌宠”，或者重启应用。
- 素材生成（桌宠工坊）见 [ai-studio.md](ai-studio.md#桌宠工坊)。

## 开发时要注意

- **后台不热更新**。改了 `server/` 下的代码要重启 `npm run desktop:dev`：
  1. 先停掉 dev 进程。
  2. 确认没有残留的 `node server/index.js`、`target/debug/personal-workbench`、`vite` 进程，否则端口被占用，新的起不来。
  3. 重新运行。
- **改了 `src-tauri/src/*.rs` 只会重新编译、重启 Rust 程序**，后台和 Vite 不受影响。
- **中文输入法回车**：WebKit 上，输入法确认候选词的那次回车 `isComposing` 是 `false`，但 `keyCode === 229`。所有“回车提交”的输入框要用 `src/utils/ime.js` 的 `isImeEnter(event)` 先挡一下，否则会出现打拼音时按回车直接把消息发出去的问题。目前用到的地方有：桌宠工坊、每日笔记的新增分类、客户管理的标签、自媒体解析。
- 主窗口的 `on_new_window` 一律拒绝新窗口，改用系统默认浏览器打开链接。

## 打包注意

`desktop/prepare-dependencies.js` 和 `desktop/payload.js` 会扫描后台代码里的 `import`，决定要带哪些 npm 包。**只扫描会打进安装包的 `server/index.js` 和 `server/lib/`**。

以前把整个 `server/` 都扫了，`server/data` 里发布引擎的 Python 虚拟环境（含 patchright 的 JS 文件）也被扫进去，打包时报“缺少后台依赖 @playwright/test”。以后在 `server/` 下新增需要打包的目录，要同时加进这两个扫描列表。

macOS 包是 ad-hoc 签名，没有公证。别人第一次打开会被拦下来，处理方法见 README 的“macOS”一节。

## 验证范围

- 自动测试：
  - `tests/pet.test.js`：桌宠尺寸规则。
  - `chat.rs`、`pet.rs` 里的 Rust 单元测试：角标解析、鼠标命中矩形、气泡文字裁剪。在 `src-tauri` 下运行 `cargo test`。
- 冒烟测试 `node desktop/smoke-test.js <payload>` 只验证后台、前端和引擎，**不打开窗口**。
- 下载对话框、拖文件、鼠标穿透、输入法回车目前只在开发机的 macOS 上手动试过，没有在 Windows 上验证过。
