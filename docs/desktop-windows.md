# Windows 桌面发行

桌面壳使用 Tauri 2，前端复用 Vue，随安装包携带同版本 Node 和生产依赖。转换引擎（LibreOffice、FFmpeg、Pandoc、PDF 转 Word 的 Python、语音转文字）不在核心安装包内，以离线引擎包单独分发，见下文。后台只监听本机 38641 端口（稳定来源以保留 IndexedDB 和配置），通过每次启动生成的 HttpOnly 会话令牌限制访问；关闭应用时结束后台进程树。端口占用时启动失败，不连接已有不明服务。

## 构建

在 Windows x64、Rust MSVC 和 Visual Studio C++ 构建工具已安装的开发环境执行：

```pwsh
npm install
npm run build
node desktop/prepare-windows.js
pwsh -NoProfile -File desktop/prepare-crt.ps1
pwsh -NoProfile -File desktop/download-webview2.ps1
pwsh -NoProfile -File desktop/prepare-archive.ps1
npm exec tauri icon -- src-tauri/icons/icon.png
npm exec tauri build -- --bundles nsis
node desktop/collect-release.js
node desktop/prepare-engines.js        # 生成离线引擎包，可只传需要的 id
```

或一步完成：`npm run desktop:release`（引擎包 + 核心安装包）。

## 离线发布目录

```text
artifacts/release/
  个人工作台_x.y.z_x64-setup.exe   核心：Tauri + Node + 前端 + 后端
  engines/
    office.wbpack                  LibreOffice：Word/Excel/PPT/ODF 互转、导出 PDF
    media.wbpack                   FFmpeg/FFprobe：音视频与字幕转换、最高画质探测与合并
    pandoc.wbpack                  Pandoc：Markdown/HTML/EPUB/RST/LaTeX 互转
    pdf-word.wbpack                Python + pdf2docx/PyMuPDF：PDF 转 Word、提取文字、分页图片
    asr.wbpack                     语音转文字：Python + ONNX Runtime + SeACo-Paraformer 模型（约 640MB，需同时装 media）
```

整个目录拷到 U 盘或共享目录分发，只需要的引擎可以不带。安装时，安装程序在自身旁边的 `engines` 文件夹找到引擎包就逐个询问是否安装（静默安装 `/S` 默认全装），解压到 `安装目录\payload\engines\<id>`。没装的引擎之后可在应用“设置 → 转换引擎”中导入：

- 自动发现：安装包旁的 `engines` 文件夹、`安装目录\engines`、数据目录下的 `engine-packs` 文件夹，刷新即可看到并一键安装；
- 选择文件：直接选 `.wbpack` 上传导入，解压到数据目录 `engines\<id>`，导入后立即生效，无需重启。

引擎包是 7z 归档，根目录为 `manifest.json`（`format: workbench-engine`、`id`、`version`、`platform`）和引擎文件。导入时检查格式、平台和关键可执行文件，不完整的包会被拒绝。查找顺序：数据目录导入 > 安装时勾选 > 系统 PATH / Scoop。卸载应用会删除安装目录内的引擎；数据目录中导入的引擎随用户数据保留。

构建资源压缩需要 Scoop 中的 7-Zip；解压程序及许可证随包提供，用户不需要安装 7-Zip。

`prepare-windows.js` 从开发机提取 Node 和后端用到的生产 npm 包；`prepare-engines.js` 从 Scoop 提取 FFmpeg、Pandoc、LibreOffice（去掉帮助文档），以及 `.venv-pdf` 对应的完整 Python 运行时和 PDF 包（去掉 Tk、测试、pip 等）。不会把虚拟环境启动器作为可移植 Python。构建机器需要这些来源；用户安装后不需要配置 PATH 或自行安装它们。

Windows 安装程序内置 WebView2 离线安装器。目标 Windows 10/11 x64。联网解析和天气仍需要网络；没有在线平台授权或资源可用性保证。

Visual C++ 可分发运行库以应用本地 DLL 方式包含于安装包，不要求目标机安装开发工具。核心包不含引擎；全部引擎安装后需预留数 GB 空间；本版本未配置发布者代码签名证书。

## 在线下载引擎

设置 → 转换引擎 → “在线获取”：只在点击时联网，读取 GitHub Release（tag `engines`）里当前平台的目录 `engines-<platform>.json`，列出未安装或有新版本的引擎。下载在后台进行，显示进度，可取消；中断后重试从断点继续。下载完成后先校验目录里的 SHA-256，通过才解压安装，不一致则丢弃。目录里的下载地址必须是 https。

发布流程（每个平台各做一次，目录文件按平台分开，互不覆盖）：

```bash
npm run desktop:engines          # 生成 artifacts/release/engines/*.wbpack
npm run desktop:catalog          # 生成 artifacts/release/engine-assets/（引擎包硬链接 + 目录），可只传需要的 id
# 按脚本末尾打印的 gh release create / upload 命令上传
```

GitHub Release 单个文件上限 2GB，目前最大的 asr 约 650MB。想换镜像或内网地址，设置环境变量 `WORKBENCH_ENGINE_CATALOG` 指向别处的目录文件，目录里的 `file`（或 `url`）按该地址解析。

注意：目录和引擎包都来自同一个源，SHA-256 只能防下载损坏，不能防源本身被替换；公开发行前建议给目录加签名。国内访问 GitHub 大文件可能很慢，下载失败时仍可用离线引擎包导入。

## 数据

正式数据位于 `%LOCALAPPDATA%/com.personal.workbench/`，SQLite、资料库和上传图片均在该目录下，不写安装目录。安装包不包含开发机 `server/data` 数据。浏览器中的 IndexedDB、localStorage 不会自动迁入桌面端；桌面 WebView 独立保存浏览器数据。

## 验证

`node desktop/smoke-test.js [payload] [引擎包目录]` 使用打包目录内 Node，在临时工作目录、清空开发工具 PATH 的环境验证前端、接口、访问令牌、全新数据库；确认核心包不含引擎后，通过接口逐个导入 `artifacts/release/engines` 中的引擎包并实际执行各类转换。不等于全新虚拟机安装验证；公开发行前仍需在没有开发工具、没有 WebView2 的 Windows 虚拟机执行安装及卸载测试。

播放器配置目前只保存选项；Windows/macOS 音频设备监听尚未实现。此桌面封装不改变该状态。

macOS 包用 `npm run desktop:mac` 在 Mac 上构建，说明见 README 的“macOS”一节。窗口结构、权限和开发注意事项见 [desktop-architecture.md](desktop-architecture.md)。


