#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;

mod chat;
mod island;
mod pet;

struct Backend(Mutex<Option<Child>>);
#[cfg_attr(not(windows), allow(unused_variables))]
fn hidden(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
}
fn open_browser_url(url: tauri::Url) -> std::io::Result<()> {
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "仅支持 HTTP 和 HTTPS 网址"));
    }

    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = Command::new("xdg-open");

    hidden(&mut command);
    command.arg(url.as_str()).spawn()?;
    Ok(())
}

// 注入主窗口的初始化脚本：标记桌面端；macOS 上标题栏是叠加在内容上的，再标记一下让页面给红黄绿按钮让位
#[cfg(target_os = "macos")]
const DESKTOP_SCRIPT: &str = "window.__WORKBENCH_DESKTOP__=true;document.documentElement.dataset.titlebar='overlay';";
#[cfg(not(target_os = "macos"))]
const DESKTOP_SCRIPT: &str = "window.__WORKBENCH_DESKTOP__=true;";

fn grant_picker_access(app: &tauri::AppHandle, address: &str) -> tauri::Result<()> {
    let origin = format!("{address}/*");
    let local = cfg!(debug_assertions) && app.config().build.dev_url.is_some();
    app.add_capability(
        tauri::ipc::CapabilityBuilder::new("picker-main")
            .local(local)
            .window("main")
            .remote(origin)
            .permission("allow-picker"),
    )
}

#[tauri::command]
fn pick_media_files(window: tauri::Window, kind: String, multiple: bool) -> Vec<String> {
    let mut dialog = rfd::FileDialog::new().set_parent(&window);
    dialog = match kind.as_str() {
        "video" => dialog
            .set_title("选择视频文件")
            .add_filter("视频文件", &["mp4", "mov", "webm", "m4v"]),
        "image" => dialog
            .set_title("选择图片文件")
            .add_filter("图片文件", &["png", "jpg", "jpeg", "webp"]),
        _ => dialog
            .set_title("选择本地素材")
            .add_filter("媒体文件", &["mp4", "mov", "webm", "m4v", "png", "jpg", "jpeg", "webp"]),
    };
    let chosen = if multiple {
        dialog.pick_files().unwrap_or_default()
    } else {
        dialog.pick_file().into_iter().collect()
    };
    chosen
        .into_iter()
        .map(|p| dunce::canonicalize(&p).unwrap_or(p).to_string_lossy().into_owned())
        .collect()
}

#[tauri::command]
fn pick_directory(window: tauri::Window, title: Option<String>) -> Option<String> {
    rfd::FileDialog::new()
        .set_title(title.as_deref().unwrap_or("选择文件夹"))
        .set_parent(&window)
        .pick_folder()
        .map(|p| dunce::canonicalize(&p).unwrap_or(p).to_string_lossy().into_owned())
}

fn main() {
    let app = tauri::Builder::default()
        .manage(island::Island::default())
        .manage(island::IslandPlacement::default())
        .manage(island::DropGrant::default())
        .manage(island::DragOffset::default())
        .manage(pet::Pet::default())
        .invoke_handler(tauri::generate_handler![
            island::island_publish,
            island::island_ready,
            island::island_expand,
            island::island_drag_start,
            island::island_drag_move,
            island::island_drag_end,
            island::island_action,
            island::island_trash,
            island::island_pointer_inside,
            island::island_pointer,
            chat::chat_unread,
            chat::chat_activate,
            island::island_debug,
            pet::pet_publish,
            pet::pet_say,
            pet::pet_ready,
            pet::pet_screen,
            pet::pet_move,
            pet::pet_hit,
            pet::pet_menu,
            pet::pet_action,
            pet::pet_trash,
            pick_media_files,
            pick_directory,
        ])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu};
                let menu = Menu::with_items(app, &[
                    &Submenu::with_items(app, "磨坊工作台", true, &[
                        &PredefinedMenuItem::about(app, Some("关于磨坊工作台"), Some(AboutMetadata {
                            name: Some("磨坊工作台".into()),
                            version: Some(app.package_info().version.to_string()),
                            ..Default::default()
                        }))?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::services(app, Some("服务"))?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::hide(app, Some("隐藏磨坊工作台"))?,
                        &PredefinedMenuItem::hide_others(app, Some("隐藏其他应用"))?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::quit(app, Some("退出磨坊工作台"))?,
                    ])?,
                    &Submenu::with_items(app, "文件", true, &[
                        &PredefinedMenuItem::close_window(app, Some("关闭窗口"))?,
                    ])?,
                    &Submenu::with_items(app, "编辑", true, &[
                        &PredefinedMenuItem::undo(app, Some("撤销"))?,
                        &PredefinedMenuItem::redo(app, Some("重做"))?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::cut(app, Some("剪切"))?,
                        &PredefinedMenuItem::copy(app, Some("复制"))?,
                        &PredefinedMenuItem::paste(app, Some("粘贴"))?,
                        &PredefinedMenuItem::select_all(app, Some("全选"))?,
                    ])?,
                    &Submenu::with_items(app, "显示", true, &[
                        &PredefinedMenuItem::fullscreen(app, Some("切换全屏"))?,
                    ])?,
                    &Submenu::with_id_and_items(app, "__tauri_window_menu__", "窗口", true, &[
                        &PredefinedMenuItem::minimize(app, Some("最小化"))?,
                        &PredefinedMenuItem::maximize(app, Some("缩放"))?,
                        &PredefinedMenuItem::separator(app)?,
                        &PredefinedMenuItem::close_window(app, Some("关闭窗口"))?,
                    ])?,
                    &Submenu::with_id_and_items(app, "__tauri_help_menu__", "帮助", true, &[])?,
                ])?;
                app.set_menu(menu)?;
            }
            let (address, main_url, island_url, pet_url) = if let Some(dev_url) =
                app.config().build.dev_url.as_ref().filter(|_| cfg!(debug_assertions))
            {
                (
                    dev_url.origin().ascii_serialization(),
                    dev_url.clone(),
                    dev_url.join("island.html")?,
                    dev_url.join("pet.html")?,
                )
            } else {
                let payload = dunce::simplified(&app.path().resource_dir()?).join("payload");
                let data = dunce::simplified(&app.path().app_local_data_dir()?).to_path_buf();
                fs::create_dir_all(&data)?;
                let token = uuid::Uuid::new_v4().to_string();
                let ready = data.join(format!("ready-{}.txt", token));
                let log = fs::File::create(data.join("backend.log"))?;
                let runtime = payload.join(if cfg!(windows) { "node.exe" } else { "node" });
                let mut command = Command::new(runtime);
                command
                    .arg(payload.join("desktop/server-bootstrap.js"))
                    .current_dir(&payload)
                    .env("WORKBENCH_DESKTOP", "1")
                    .env("WORKBENCH_DATA_DIR", &data)
                    .env("WORKBENCH_SESSION_TOKEN", &token)
                    .env("WORKBENCH_READY_FILE", &ready)
                    .stdout(Stdio::from(log.try_clone()?))
                    .stderr(Stdio::from(log));
                #[cfg(unix)]
                {
                    use std::os::unix::process::CommandExt;
                    // 让后端及其派生子进程（如 FFmpeg / Python）运行在独立进程组中，退出时可整体回收
                    command.process_group(0);
                }
                hidden(&mut command);
                let mut child = command.spawn()?;
                let start = Instant::now();
                let address = loop {
                    if let Ok(address) = fs::read_to_string(&ready) {
                        let _ = fs::remove_file(&ready);
                        break address;
                    }
                    if child.try_wait()?.is_some() {
                        return Err("后台启动失败，请查看应用数据目录 backend.log".into());
                    }
                    if start.elapsed() > Duration::from_secs(90) {
                        let _ = child.kill();
                        return Err("后台启动超时".into());
                    }
                    std::thread::sleep(Duration::from_millis(100));
                };
                app.manage(Backend(Mutex::new(Some(child))));
                let main_url = format!("{}/__desktop/start?token={}", address, token).parse()?;
                let island_url =
                    format!("{}/__desktop/start?token={}&view=island", address, token).parse()?;
                let pet_url =
                    format!("{}/__desktop/start?token={}&view=pet", address, token).parse()?;
                (address, main_url, island_url, pet_url)
            };
            island::grant_access(app.handle(), &address)?;
            pet::grant_access(app.handle(), &address)?;
            grant_picker_access(app.handle(), &address)?;
            let main = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::External(main_url),
            )
            // 关掉 Tauri 自带的文件拖放处理：开着的话，拖进主窗口的文件会被 Tauri 截走，
            // 网页收不到 HTML5 的 drop 事件（参考图、资料库上传、反推提示词的拖入都会失效）。
            // 灵动岛和桌宠窗口要靠 Tauri 的拖放事件拿到文件路径，它们保持默认。
            .disable_drag_drop_handler()
            .on_new_window(|url, _| {
                if let Err(error) = open_browser_url(url) {
                    eprintln!("无法打开默认浏览器: {error}");
                }
                tauri::webview::NewWindowResponse::Deny
            })
            // 下载：图片、视频这类网页能直接显示的文件，WebKit 默认会把整个窗口跳到文件地址（没有返回按钮，就卡住了）。
            // 有了下载处理后，带 download 属性的链接先弹出系统的「存储为」对话框让用户选位置和文件名
            // （默认在上次保存的文件夹，第一次是「下载」文件夹）；点取消就不下载。完成后通知页面弹提示。
            .on_download({
                // url → 用户选的保存路径；None 表示用户取消了，结束时不提示
                let pending: Arc<Mutex<HashMap<String, Option<PathBuf>>>> = Default::default();
                let last_dir: Arc<Mutex<Option<PathBuf>>> = Default::default();
                move |webview, event| match event {
                    tauri::webview::DownloadEvent::Requested { url, destination } => {
                        let name = destination
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or_else(|| "下载的文件".into());
                        let start = last_dir
                            .lock()
                            .ok()
                            .and_then(|dir| dir.clone())
                            .or_else(|| destination.parent().map(PathBuf::from));
                        let mut dialog = rfd::FileDialog::new().set_title("保存到").set_file_name(&name).set_parent(&webview.window());
                        if let Some(dir) = start {
                            dialog = dialog.set_directory(dir);
                        }
                        let chosen = dialog.save_file();
                        if let Some(path) = &chosen {
                            *destination = path.clone();
                            if let Ok(mut dir) = last_dir.lock() {
                                *dir = path.parent().map(PathBuf::from);
                            }
                        }
                        if let Ok(mut map) = pending.lock() {
                            map.insert(url.to_string(), chosen.clone());
                        }
                        chosen.is_some()
                    }
                    tauri::webview::DownloadEvent::Finished { url, path, success } => {
                        let saved = pending.lock().ok().and_then(|mut map| map.remove(url.as_str()));
                        // 用户在对话框里点了取消
                        if matches!(saved, Some(None)) {
                            return true;
                        }
                        let file = path.or(saved.flatten());
                        let name = file
                            .as_ref()
                            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
                            .unwrap_or_default();
                        let folder = file
                            .as_ref()
                            .and_then(|p| p.parent().map(|d| d.display().to_string()))
                            .unwrap_or_default();
                        let detail = serde_json::json!({ "success": success, "name": name, "folder": folder });
                        let _ = webview.eval(format!(
                            "window.dispatchEvent(new CustomEvent('workbench-download',{{detail:{detail}}}))"
                        ));
                        true
                    }
                    _ => true,
                }
            })
            .title("磨坊工作台")
            .inner_size(1360.0, 900.0)
            .min_inner_size(900.0, 640.0)
            .initialization_script(DESKTOP_SCRIPT);
            let main = if let Some(icon) = app.default_window_icon() {
                main.icon(icon.clone())?
            } else {
                main
            };
            // macOS：去掉灰色标题栏，红黄绿三个按钮浮在侧栏左上角，内容一直铺到窗口顶部。
            // 页面据 data-titlebar="overlay" 给按钮让出位置，并用 data-tauri-drag-region 标出能拖动窗口的地方。
            #[cfg(target_os = "macos")]
            let main = main
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(28.0, 27.0));
            let main = main.build()?;
            // macOS：点红色按钮只隐藏主窗口，应用留在后台（灵动岛、桌宠、提醒照常），点 Dock 图标回来，⌘Q 才真正退出。
            // 全屏时先退出全屏再隐藏，否则会留下一个黑色的空桌面。
            #[cfg(target_os = "macos")]
            {
                let window = main.clone();
                main.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        if window.is_fullscreen().unwrap_or(false) {
                            let _ = window.set_fullscreen(false);
                        }
                        let _ = window.hide();
                    }
                });
            }
            #[cfg(windows)]
            chat::start();
            if let Err(error) = island::create(
                app.handle(),
                &main,
                island_url,
            ) {
                eprintln!("无法启动灵动岛: {error}");
            }
            if let Err(error) = pet::create(app.handle(), &main, pet_url) {
                eprintln!("无法启动桌宠: {error}");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("无法启动磨坊工作台");
    app.run(|handle, event| {
        // macOS：主窗口被隐藏后，点击 Dock 图标把它带回来
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            if let Some(main) = handle.get_webview_window("main") {
                let _ = main.show();
                let _ = main.unminimize();
                let _ = main.set_focus();
            }
        }
        if let tauri::RunEvent::Exit = event {
            if let Some(state) = handle.try_state::<Backend>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut child) = guard.take() {
                        #[cfg(windows)]
                        {
                            let mut c = Command::new("taskkill");
                            c.args(["/PID", &child.id().to_string(), "/T", "/F"]);
                            hidden(&mut c);
                            let _ = c.output();
                        }
                        #[cfg(unix)]
                        {
                            // 先向整个进程组发送 SIGTERM，给后端留出优雅关闭与 SQLite 落盘时间
                            let pgid = format!("-{}", child.id());
                            let _ = Command::new("/bin/kill").args(["-TERM", "--", &pgid]).status();
                            let deadline = Instant::now() + Duration::from_millis(1500);
                            while Instant::now() < deadline {
                                if matches!(child.try_wait(), Ok(Some(_))) {
                                    break;
                                }
                                std::thread::sleep(Duration::from_millis(50));
                            }
                            if matches!(child.try_wait(), Ok(None)) {
                                let _ = Command::new("/bin/kill").args(["-KILL", "--", &pgid]).status();
                            }
                        }
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }
    });
}
