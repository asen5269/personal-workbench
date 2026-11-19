//! 桌宠：一个透明、置顶、不进任务栏的小窗口，在任务栏 / Dock 上方走来走去。
//!
//! - 主窗口用 `pet_publish` 发设置（显示与否、大小、走动、要不要跟着音乐摇摆……），用 `pet_say` 让它冒气泡。
//! - 桌宠页面自己决定做什么动作，用 `pet_screen` 读所在屏幕的可用区域，用 `pet_move` 移动窗口。
//! - 窗口比桌宠本身大（要给气泡留地方），透明的部分要让鼠标穿过去：页面用 `pet_hit` 报告桌宠和气泡占的矩形，
//!   后台线程看鼠标在不在这些矩形里，不在就让窗口忽略鼠标。
//! - 右键用系统菜单（`pet_menu`），点气泡用 `pet_action` 交给主窗口处理。
//! - 文件拖到桌宠身上转成 `pet-drag` 事件，页面让用户选存进资料库或用 `pet_trash` 移到回收站（和灵动岛共用授权）。
use std::sync::Mutex;
use std::time::Duration;
use tauri::{
    ipc::CapabilityBuilder,
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    AppHandle, DragDropEvent, Emitter, LogicalPosition, Manager, PhysicalPosition, WebviewWindow, WindowEvent,
};

use crate::island;

/// 窗口大小（逻辑像素）：桌宠最高、最宽 340（瘦高的形象会按比例放大，见 pet-brain.js 的 displayHeight；躺着的人很宽），上面留出气泡的位置。
/// 透明的部分鼠标会穿过去，窗口大一点不挡后面的东西。
pub const WINDOW: (f64, f64) = (360.0, 440.0);
const MAX_HIT_RECTS: usize = 4;

#[derive(Default)]
pub struct PetState {
    enabled: bool,
    settings: serde_json::Value,
    /// 桌宠和气泡在窗口里占的矩形：[x, y, 宽, 高]，CSS 像素
    hit: Vec<[f64; 4]>,
}

#[derive(Default)]
pub struct Pet(Mutex<PetState>);

pub fn grant_access(app: &AppHandle, address: &str) -> tauri::Result<()> {
    let origin = format!("{address}/*");
    let local = cfg!(debug_assertions) && app.config().build.dev_url.is_some();
    app.add_capability(
        CapabilityBuilder::new("pet-main")
            .local(local)
            .window("main")
            .remote(origin.clone())
            .permission("allow-pet-publish"),
    )?;
    app.add_capability(
        CapabilityBuilder::new("pet-window")
            .local(local)
            .window("pet")
            .remote(origin)
            .permission("core:event:allow-listen")
            .permission("core:event:allow-unlisten")
            .permission("allow-pet-window"),
    )
}

/// 窗口所在屏幕扣掉任务栏 / Dock / 菜单栏后的区域，逻辑像素
fn work_area(window: &WebviewWindow) -> Option<(f64, f64, f64, f64)> {
    let monitor = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    Some((
        area.position.x as f64 / scale,
        area.position.y as f64 / scale,
        area.size.width as f64 / scale,
        area.size.height as f64 / scale,
    ))
}

/// 第一次出现：主窗口所在屏幕的右下角，站在任务栏 / Dock 上面
fn place_initially(main: &WebviewWindow, pet: &WebviewWindow) -> tauri::Result<()> {
    let monitor = main.current_monitor()?.or(main.primary_monitor()?);
    let Some(monitor) = monitor else { return Ok(()) };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (x, y, w, h) = (
        area.position.x as f64 / scale,
        area.position.y as f64 / scale,
        area.size.width as f64 / scale,
        area.size.height as f64 / scale,
    );
    pet.set_position(LogicalPosition::new(x + (w - WINDOW.0 - 120.0).max(0.0), y + h - WINDOW.1))
}

fn point_in(rects: &[[f64; 4]], x: f64, y: f64) -> bool {
    rects.iter().any(|[rx, ry, rw, rh]| x >= *rx && x <= rx + rw && y >= *ry && y <= ry + rh)
}

/// 鼠标是不是正停在桌宠或气泡上（窗口不可见或读不到位置时为 None）
fn cursor_inside(app: &AppHandle, pet: &WebviewWindow) -> Option<bool> {
    if !pet.is_visible().unwrap_or(false) {
        return None;
    }
    let (cursor, origin, scale) = (app.cursor_position().ok()?, pet.outer_position().ok()?, pet.scale_factor().ok()?);
    let x = (cursor.x - origin.x as f64) / scale;
    let y = (cursor.y - origin.y as f64) / scale;
    Some(point_in(&app.state::<Pet>().0.lock().unwrap().hit, x, y))
}

/// 鼠标不在桌宠或气泡上时让窗口“透明”，点击落到后面的窗口上
fn start_hit_testing(app: AppHandle) {
    std::thread::spawn(move || {
        let (mut ignoring, mut hovered): (Option<bool>, Option<bool>) = (None, None);
        loop {
            std::thread::sleep(Duration::from_millis(40));
            let Some(pet) = app.get_webview_window("pet") else {
                (ignoring, hovered) = (None, None);
                continue;
            };
            let Some(inside) = cursor_inside(&app, &pet) else { continue };
            if ignoring != Some(!inside) && pet.set_ignore_cursor_events(!inside).is_ok() {
                ignoring = Some(!inside);
            }
            // 鼠标移进 / 移出桌宠时告诉页面（桌宠走到静止的鼠标下面时网页自己收不到 pointerenter）
            if hovered != Some(inside) && pet.emit("pet-hover", inside).is_ok() {
                hovered = Some(inside);
            }
        }
    });
}

fn reveal_main(app: &AppHandle) -> Result<WebviewWindow, String> {
    let main = app.get_webview_window("main").ok_or("主窗口已关闭")?;
    main.show().and_then(|_| main.unminimize()).and_then(|_| main.set_focus()).map_err(|e| e.to_string())?;
    Ok(main)
}

fn on_menu(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    let Some(command) = id.strip_prefix("pet:") else { return };
    match command {
        "open" => {
            let _ = reveal_main(app);
        }
        "sleep" | "wake" | "floor" => {
            let _ = app.emit_to("pet", "pet-command", command);
        }
        "hide" => {
            if let Some(pet) = app.get_webview_window("pet") {
                let _ = pet.hide();
            }
            let _ = app.emit_to("main", "pet-action", serde_json::json!({ "action": "hide" }));
        }
        _ => {
            if let Some(route) = command.strip_prefix("go:") {
                if reveal_main(app).is_ok() {
                    let _ = app.emit_to("main", "island-action", serde_json::json!({ "activityId": "", "actionId": format!("go:{route}") }));
                }
            }
        }
    }
}

pub fn create(app: &AppHandle, main: &WebviewWindow, url: tauri::Url) -> tauri::Result<()> {
    let pet = tauri::WebviewWindowBuilder::new(app, "pet", tauri::WebviewUrl::External(url))
        .title("工作台桌宠")
        .inner_size(WINDOW.0, WINDOW.1)
        .decorations(false)
        .resizable(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        // macOS 上点任何窗口都会激活整个应用；窗口不能成为焦点时，系统会把焦点交给主窗口并把它提到最前，
        // 看起来就像“点桌宠打开了工作台”。所以 macOS 上让桌宠自己接住焦点；Windows 上不可聚焦才真的不抢焦点。
        .focusable(!cfg!(target_os = "macos"))
        .accept_first_mouse(true)
        .build()?;
    place_initially(main, &pet)?;
    pet.set_ignore_cursor_events(true)?;
    // 文件拖到桌宠身上：和灵动岛一样，转给页面选“资料库 / 回收站”，放下的路径记为回收站授权
    let drag_app = app.clone();
    let drag_target = pet.clone();
    pet.on_window_event(move |event| {
        if let WindowEvent::DragDrop(drag) = event {
            forward_drag(&drag_app, &drag_target, drag);
        }
    });
    app.on_menu_event(on_menu);
    start_hit_testing(app.clone());
    let handle = app.clone();
    main.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Some(pet) = handle.get_webview_window("pet") {
                let _ = pet.destroy();
            }
        }
    });
    Ok(())
}

/// 拖放坐标换成桌宠页面里的 CSS 像素：macOS 给的已经是点（桌宠的视口和窗口一样大），Windows 给的是物理像素
fn css_position(pet: &WebviewWindow, position: &PhysicalPosition<f64>) -> serde_json::Value {
    #[cfg(target_os = "macos")]
    let scale = {
        let _ = pet;
        1.0
    };
    #[cfg(not(target_os = "macos"))]
    let scale = pet.scale_factor().unwrap_or(1.0).max(0.5);
    serde_json::json!({ "x": position.x / scale, "y": position.y / scale })
}

fn forward_drag(app: &AppHandle, pet: &WebviewWindow, drag: &DragDropEvent) {
    let payload = match drag {
        DragDropEvent::Enter { paths, position } => serde_json::json!({
            "phase": "enter", "paths": island::dragged_paths(paths), "position": css_position(pet, position),
        }),
        DragDropEvent::Over { position } => serde_json::json!({ "phase": "over", "position": css_position(pet, position) }),
        DragDropEvent::Drop { paths, position } => {
            island::grant_drop(app, paths);
            serde_json::json!({ "phase": "drop", "paths": island::dragged_paths(paths), "position": css_position(pet, position) })
        }
        DragDropEvent::Leave => serde_json::json!({ "phase": "leave" }),
        _ => return,
    };
    #[cfg(debug_assertions)]
    if payload["phase"] != "over" {
        eprintln!("[pet] drag {}", payload);
    }
    let _ = pet.emit("pet-drag", payload);
}

/// 把刚拖到桌宠身上的文件移到系统回收站
#[tauri::command]
pub fn pet_trash(window: WebviewWindow, paths: Vec<String>) -> Result<island::TrashResult, String> {
    only(&window, "pet")?;
    island::trash_granted(window.app_handle(), &paths)
}

fn only(window: &WebviewWindow, label: &str) -> Result<(), String> {
    if window.label() == label { Ok(()) } else { Err("无效的桌宠操作".into()) }
}

fn clip(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(max).collect()
}

/// 主窗口发来的设置。`enabled` 决定窗口显示与否，其余原样转给桌宠页面。
#[tauri::command]
pub fn pet_publish(window: WebviewWindow, state: serde_json::Value) -> Result<(), String> {
    only(&window, "main")?;
    if !state.is_object() || state.to_string().len() > 4096 {
        return Err("桌宠设置无效".into());
    }
    let enabled = state.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
    let app = window.app_handle();
    {
        let shared = app.state::<Pet>();
        let mut pet = shared.0.lock().unwrap();
        pet.enabled = enabled;
        pet.settings = state.clone();
    }
    let Some(pet) = app.get_webview_window("pet") else { return Ok(()) };
    if enabled {
        if !pet.is_visible().map_err(|e| e.to_string())? {
            // macOS 的 show 会顺带抢焦点（makeKeyAndOrderFront），显示的那一下先关掉可聚焦
            #[cfg(target_os = "macos")]
            pet.set_focusable(false).map_err(|e| e.to_string())?;
            pet.show().map_err(|e| e.to_string())?;
            #[cfg(target_os = "macos")]
            pet.set_focusable(true).map_err(|e| e.to_string())?;
        }
    } else {
        pet.hide().map_err(|e| e.to_string())?;
    }
    app.emit_to("pet", "pet-state", state).map_err(|e| e.to_string())
}

#[derive(serde::Deserialize, serde::Serialize, Clone)]
pub struct Bubble {
    id: String,
    title: String,
    #[serde(default)]
    body: String,
    /// happy：报喜（跳一下）| notice：普通提醒 | sad：失败了
    #[serde(default)]
    mood: String,
}

/// 让桌宠冒一个气泡；点气泡时桌宠把 id 交回主窗口
#[tauri::command]
pub fn pet_say(window: WebviewWindow, bubble: Bubble) -> Result<(), String> {
    only(&window, "main")?;
    let app = window.app_handle();
    if !app.state::<Pet>().0.lock().unwrap().enabled {
        return Ok(());
    }
    let bubble = Bubble {
        id: clip(&bubble.id, 80),
        title: clip(&bubble.title, 40),
        body: clip(&bubble.body, 120),
        mood: if matches!(bubble.mood.as_str(), "happy" | "sad") { bubble.mood } else { "notice".into() },
    };
    app.emit_to("pet", "pet-bubble", bubble).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pet_ready(window: WebviewWindow) -> Result<serde_json::Value, String> {
    only(&window, "pet")?;
    Ok(window.app_handle().state::<Pet>().0.lock().unwrap().settings.clone())
}

#[derive(serde::Serialize)]
pub struct Screen {
    /// 可用区域（扣掉任务栏 / Dock）：x, y, 宽, 高
    area: [f64; 4],
    /// 窗口左上角和大小
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[tauri::command]
pub fn pet_screen(window: WebviewWindow) -> Result<Screen, String> {
    only(&window, "pet")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let position = window.outer_position().map_err(|e| e.to_string())?;
    let (x, y, w, h) = work_area(&window).ok_or("找不到屏幕")?;
    Ok(Screen { area: [x, y, w, h], x: position.x as f64 / scale, y: position.y as f64 / scale, width: WINDOW.0, height: WINDOW.1 })
}

#[tauri::command]
pub fn pet_move(window: WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    only(&window, "pet")?;
    if !x.is_finite() || !y.is_finite() || x.abs() > 100_000.0 || y.abs() > 100_000.0 {
        return Err("位置无效".into());
    }
    window.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pet_hit(window: WebviewWindow, rects: Vec<[f64; 4]>) -> Result<(), String> {
    only(&window, "pet")?;
    let rects = rects
        .into_iter()
        .filter(|r| r.iter().all(|v| v.is_finite()) && r[2] >= 0.0 && r[3] >= 0.0)
        .take(MAX_HIT_RECTS)
        .collect();
    window.app_handle().state::<Pet>().0.lock().unwrap().hit = rects;
    Ok(())
}

#[tauri::command]
pub fn pet_menu(window: WebviewWindow, sleeping: bool) -> Result<(), String> {
    only(&window, "pet")?;
    let app = window.app_handle();
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = (|| -> tauri::Result<Menu<tauri::Wry>> {
        Menu::with_items(app, &[
            &item("pet:open", "打开工作台")?,
            &item("pet:go:tasks", "待办任务")?,
            &item("pet:go:notes", "每日笔记")?,
            &item("pet:go:music", "音乐")?,
            &PredefinedMenuItem::separator(app)?,
            &if sleeping { item("pet:wake", "叫醒它")? } else { item("pet:sleep", "让它睡一会儿")? },
            &item("pet:floor", "回到地面")?,
            &PredefinedMenuItem::separator(app)?,
            &item("pet:hide", "隐藏桌宠")?,
        ])
    })()
    .map_err(|e| e.to_string())?;
    window.popup_menu(&menu).map_err(|e| e.to_string())
}

/// 点气泡：把主窗口带到前台，再让主窗口执行这条气泡对应的跳转
#[tauri::command]
pub fn pet_action(window: WebviewWindow, bubble: String) -> Result<(), String> {
    only(&window, "pet")?;
    if bubble.is_empty() || bubble.len() > 80 || bubble.chars().any(|c| c.is_control()) {
        return Err("无效的桌宠操作".into());
    }
    let main = reveal_main(window.app_handle())?;
    main.emit_to("main", "pet-action", serde_json::json!({ "action": "bubble", "id": bubble })).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_rects_contain_points() {
        let rects = [[10.0, 100.0, 80.0, 80.0], [0.0, 0.0, 200.0, 40.0]];
        assert!(point_in(&rects, 50.0, 150.0));
        assert!(point_in(&rects, 199.0, 10.0));
        assert!(!point_in(&rects, 150.0, 150.0));
        assert!(!point_in(&[], 0.0, 0.0));
    }

    #[test]
    fn clip_drops_control_characters_and_limits_length() {
        assert_eq!(clip("a\nb\u{7}c", 10), "abc");
        assert_eq!(clip("一二三四五", 3), "一二三");
    }
}
