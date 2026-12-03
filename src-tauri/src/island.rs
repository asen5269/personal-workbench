use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{
    ipc::CapabilityBuilder, AppHandle, DragDropEvent, Emitter, Manager, PhysicalPosition, PhysicalSize,
    WebviewWindow, WindowEvent,
};

const CAPSULE: (f64, f64) = (216.0, 56.0);
const PANEL: (f64, f64) = (320.0, 204.0);
/// 面板内容高度的上下限；macOS 下 WebKit 视口固定为上限，窗口只负责裁剪。
const PANEL_MIN_HEIGHT: f64 = 100.0;
const PANEL_MAX_HEIGHT: f64 = 420.0;
/// 非 macOS 上刘海形态顶带高度（逻辑像素）与固定窗口尺寸（避免展开/收起时 resize WebView2 造成卡顿）。
#[cfg_attr(target_os = "macos", allow(dead_code))]
const NON_MAC_NOTCH_HEIGHT: f64 = 28.0;
#[cfg_attr(target_os = "macos", allow(dead_code))]
const WIN_FIXED_WIDTH: f64 = PANEL.0;
#[cfg_attr(target_os = "macos", allow(dead_code))]
const WIN_FIXED_HEIGHT: f64 = PANEL_MAX_HEIGHT + NON_MAC_NOTCH_HEIGHT + 16.0;
const MAX_ACTIVITIES: usize = 8;
const MAX_ACTIONS: usize = 4;
const GLOBAL_ACTIONS: [&str; 3] = ["open", "quit", "reset-position"];
const MAX_DOCK: usize = 8;

const MAX_GLANCE: usize = 3;

fn is_slug(text: &str, max: usize) -> bool {
    !text.is_empty() && text.len() <= max && text.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// 全局操作：固定几个，加上
/// - `go:<路由名>`：快捷菜单跳转页面（路由名只允许小写字母、数字和连字符）
/// - `refresh-tasks`：岛上新增了待办，让主窗口重新读取（不弹出主窗口）
/// - `track-transcribe:<任务编号>`：岛上拖入音视频后开始了字幕提取，让主窗口接着追踪（不弹出主窗口）
fn is_uuid(text: &str) -> bool {
    text.len() == 36 && text.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn is_global_action(id: &str) -> bool {
    GLOBAL_ACTIONS.contains(&id)
        || id == "refresh-tasks"
        || id.strip_prefix("go:").is_some_and(|name| is_slug(name, 40))
        || id.strip_prefix("track-transcribe:").is_some_and(is_uuid)
        || id.strip_prefix("drop-image:reverse:").is_some_and(is_uuid)
        || id.strip_prefix("drop-image:generate:").is_some_and(is_uuid)
}

/// 哪些全局操作要先把主窗口带到前台：只有“打开某处”类的；后台操作不打扰你。
fn reveals_main(id: &str) -> bool {
    id == "open" || id.starts_with("go:") || id.starts_with("drop-image:")
}

fn clamp_panel_height(height: Option<f64>) -> f64 {
    height.unwrap_or(PANEL_MIN_HEIGHT).clamp(PANEL_MIN_HEIGHT, PANEL_MAX_HEIGHT)
}

/// 灵动岛上的一项活动。Rust 只负责校验和转发，具体含义（下载、转写、提醒……）由前端决定。
#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ActivityItem {
    id: String,
    kind: String,
    title: String,
    subtitle: String,
    detail: String,
    /// 胶囊里的简短状态文字（可选）
    short: String,
    /// running | paused | done | failed
    status: String,
    /// 0..=1；None 表示进度不确定或由倒计时字段推算
    progress: Option<f64>,
    ends_at: u64,
    left: u64,
    total: u64,
    priority: i32,
    cover: String,
    /// 某一类活动专用的附加数据
    extra: serde_json::Value,
    actions: Vec<ActionDef>,
}

#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct ActionDef {
    id: String,
    label: String,
    icon: String,
    primary: bool,
    /// 执行前先把主窗口带到前台
    reveal: bool,
}

#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct GlanceLine {
    text: String,
    route: String,
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct IslandPosition {
    pub x: f64,
    pub y: f64,
}

impl IslandPosition {
    fn is_valid(self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.x.abs() <= 100_000.0 && self.y.abs() <= 100_000.0
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct IslandState {
    theme: String,
    /// 设置里关闭灵动岛时为 false：窗口隐藏
    enabled: bool,
    /// 固定展开：失去焦点时面板不自动收起
    pinned: bool,
    /// 有新提醒或任务结束时，岛自动短暂展开
    peek: bool,
    /// 关闭主窗口时只隐藏它，灵动岛继续运行（要用岛上的“退出”才会真正退出）
    keep_alive: bool,
    /// 空闲时快捷菜单里的页面（路由名）；为空时岛用默认的
    dock: Vec<String>,
    /// 空闲时快捷菜单下面轮播的“今天概览”（待办、倒数日）；点一下跳到对应页面
    glance: Vec<GlanceLine>,
    /// 鼠标停在岛上一会儿就自动展开
    hover: bool,
    /// notch：贴着屏幕顶边的刘海条（有刘海的 Mac 包住刘海）| capsule：浮在屏幕顶部的药丸
    shape: String,
    /// 皮肤（black / cream / glass-light / glass-dark / cloud），只是转给岛的页面
    skin: String,
    /// 自定义位置（逻辑像素：水平中心 X、顶边 Y）；None 表示默认屏幕顶部居中
    position: Option<IslandPosition>,
    activities: Vec<ActivityItem>,
}

impl Default for IslandState {
    fn default() -> Self {
        Self { theme: String::new(), enabled: true, pinned: false, peek: true, keep_alive: false, dock: Vec::new(), glance: Vec::new(), hover: true, shape: String::new(), skin: String::new(), position: None, activities: Vec::new() }
    }
}

#[derive(Default)]
pub struct Island(Mutex<IslandState>);

/// 灵动岛运行时布局状态：锚点、展开状态、拖动起点以及非 macOS 固定窗口的命中区。
pub struct PlacementState {
    anchor: (f64, f64),
    expanded: bool,
    panel_height: f64,
    drag_origin: Option<(f64, f64)>,
    file_dragging: bool,
    hit_rect: [f64; 4],
    last_win_size: Option<(u32, u32)>,
    last_win_pos: Option<(i32, i32)>,
    last_focusable: Option<bool>,
}

impl Default for PlacementState {
    fn default() -> Self {
        Self {
            anchor: (0.0, 0.0),
            expanded: false,
            panel_height: PANEL_MIN_HEIGHT,
            drag_origin: None,
            file_dragging: false,
            hit_rect: [0.0, 0.0, CAPSULE.0, CAPSULE.1],
            last_win_size: None,
            last_win_pos: None,
            last_focusable: None,
        }
    }
}

#[derive(Default)]
pub struct IslandPlacement(Mutex<PlacementState>);

/// 最近一次拖进灵动岛的文件路径。只有这些路径可以被“移到回收站”，
/// 这样网页里的脚本没法让应用去删任意文件。
#[derive(Default)]
pub struct DropGrant(Mutex<Vec<PathBuf>>);

const MAX_DROPPED: usize = 200;

/// macOS：wry 给出的拖放坐标是“视图坐标”，而岛的 WebKit 视口比窗口大（窗口只负责裁剪），
/// 所以坐标要补上视口和窗口的差，页面里才能按它判断鼠标落在哪个按钮上。单位是点（CSS 像素）。
#[derive(Default)]
pub struct DragOffset(Mutex<(f64, f64)>);

fn capsule_shape(app: &AppHandle) -> bool {
    app.state::<Island>().0.lock().unwrap().shape == "capsule"
}

/// 视口左边缘比窗口左边缘靠左多少、视口比窗口高多少。
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn viewport_offset(viewport: (f64, f64), window: (f64, f64)) -> (f64, f64) {
    ((viewport.0 - window.0) / 2.0, viewport.1 - window.1)
}

pub fn grant_access(app: &AppHandle, address: &str) -> tauri::Result<()> {
    let origin = format!("{address}/*");
    let events = |window: &'static str| {
        CapabilityBuilder::new(format!("focus-island-{window}"))
            .local(cfg!(debug_assertions) && app.config().build.dev_url.is_some())
            .window(window)
            .remote(origin.clone())
            .permission("core:event:allow-listen")
            .permission("core:event:allow-unlisten")
    };
    // 主窗口在 macOS 上没有标题栏，靠页面上 data-tauri-drag-region 的地方拖动窗口、双击放大
    app.add_capability(
        events("main")
            .permission("allow-island-publish")
            .permission("allow-chat")
            .permission("core:window:allow-start-dragging")
            .permission("core:window:allow-internal-toggle-maximize"),
    )?;
    app.add_capability(
        events("island")
            .permission("allow-island-ready")
            .permission("allow-island-expand")
            .permission("allow-island-drag")
            .permission("allow-island-action")
            .permission("allow-island-trash")
            .permission("allow-island-pointer")
            .permission("allow-island-debug"),
    )
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
struct Notch {
    width: f64,
    height: f64,
    collapsed_width: f64,
    expanded_width: f64,
    /// 是否紧贴屏幕顶边（拖离顶边后为 false，前端改为四周圆角）
    docked: bool,
}

fn custom_position(app: &AppHandle) -> Option<IslandPosition> {
    app.state::<Island>().0.lock().unwrap().position.filter(|pos| pos.is_valid())
}

/// 计算非 macOS 固定窗口内可见形状的命中矩形 [x, y, w, h]（逻辑像素）。
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn compute_non_mac_hit_rect(capsule: bool, expanded: bool, panel_height: f64, docked: bool) -> [f64; 4] {
    let (active_w, active_h, top) = if capsule {
        if expanded {
            (312.0, (panel_height - 4.0).max(PANEL_MIN_HEIGHT), 4.0)
        } else {
            (208.0, 40.0, 4.0)
        }
    } else {
        let top = if docked { 0.0 } else { 4.0 };
        if expanded {
            (PANEL.0, panel_height + NON_MAC_NOTCH_HEIGHT, top)
        } else {
            (CAPSULE.0, NON_MAC_NOTCH_HEIGHT + 8.0, top)
        }
    };
    [(WIN_FIXED_WIDTH - active_w) / 2.0, top, active_w, active_h]
}

#[cfg(target_os = "macos")]
fn place_at_screen_top(main: &WebviewWindow, island: &WebviewWindow, expanded: bool, panel_height: f64) -> Option<Option<Notch>> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSAutoresizingMaskOptions, NSScreen, NSStatusWindowLevel, NSView, NSWindow};

    let main_thread = MainThreadMarker::new()?;
    // Tauri owns both NSWindows for the duration of this call.
    let main_window = unsafe { (main.ns_window().ok()? as *const NSWindow).as_ref()? };
    let current_screen = main_window.screen();
    let screens = NSScreen::screens(main_thread);
    let primary_screen = screens.firstObject()?;
    let primary_h = primary_screen.frame().size.height;
    let app = island.app_handle();
    let capsule = capsule_shape(app);
    let custom = custom_position(app);
    // 有自定义位置时找包含该点的屏幕；否则刘海形态优先找带刘海的屏幕，胶囊形态放在主窗口所在屏幕
    let screen = if let Some(pos) = custom {
        let appkit_y = primary_h - pos.y;
        screens
            .iter()
            .find(|s| {
                let f = s.frame();
                pos.x >= f.origin.x
                    && pos.x <= f.origin.x + f.size.width
                    && appkit_y >= f.origin.y
                    && appkit_y <= f.origin.y + f.size.height
            })
            .or(current_screen)
            .unwrap_or(primary_screen)
    } else if capsule {
        current_screen.unwrap_or(primary_screen)
    } else {
        current_screen
            .clone()
            .filter(|screen| screen.safeAreaInsets().top > 0.0)
            .or_else(|| screens.iter().find(|screen| screen.safeAreaInsets().top > 0.0))
            .or(current_screen)
            .unwrap_or(primary_screen)
    };
    let frame = screen.frame();
    let left = screen.auxiliaryTopLeftArea();
    let right = screen.auxiliaryTopRightArea();
    let left_edge = left.origin.x + left.size.width;
    let right_edge = right.origin.x;
    let inset = screen.safeAreaInsets().top;
    let (raw_notch_width, height, notch_center) =
        if inset > 0.0 && left.size.width > 0.0 && right.size.width > 0.0 && right_edge > left_edge {
            (right_edge - left_edge, inset, (left_edge + right_edge) / 2.0)
        } else {
            let visible = screen.visibleFrame();
            let menu_height = frame.origin.y + frame.size.height
                - visible.origin.y - visible.size.height;
            (0.0, menu_height.max(24.0), frame.origin.x + frame.size.width / 2.0)
        };
    let screen_top_y = primary_h - (frame.origin.y + frame.size.height);
    let screen_bottom_y = primary_h - frame.origin.y;
    let default_center = if capsule { frame.origin.x + frame.size.width / 2.0 } else { notch_center };
    let (raw_cx, raw_top_y) = match custom {
        Some(pos) => (pos.x, pos.y),
        None => (default_center, screen_top_y),
    };
    let docked = (raw_top_y - screen_top_y).abs() <= 4.0;
    // 只有贴着顶边且对准硬件刘海中心时，才把硬件刘海留空；拖到别处时正常显示文字
    let notch_width = if !capsule && docked && raw_notch_width > 0.0 && (raw_cx - notch_center).abs() <= 24.0 {
        raw_notch_width
    } else {
        0.0
    };
    let available = frame.size.width;
    let (collapsed_width, expanded_width, top_band, collapsed_height) = if capsule {
        (CAPSULE.0.min(available), PANEL.0.min(available), 0.0, CAPSULE.1)
    } else {
        let collapsed_width = (notch_width + 120.0).max(CAPSULE.0).min(available);
        let extra_pad = if docked { 0.0 } else { 8.0 };
        (collapsed_width, PANEL.0.max(collapsed_width + 32.0).min(available), height, height + 8.0 + extra_pad)
    };
    let mut target = frame;
    target.size.width = if expanded { expanded_width } else { collapsed_width };
    target.size.height = if expanded { panel_height + top_band + if !capsule && !docked { 8.0 } else { 0.0 } } else { collapsed_height };
    let half_w = target.size.width / 2.0;
    let cx = raw_cx.clamp(frame.origin.x + half_w, (frame.origin.x + frame.size.width - half_w).max(frame.origin.x + half_w));
    let top_y = raw_top_y.clamp(screen_top_y, (screen_bottom_y - target.size.height).max(screen_top_y));
    let appkit_top = primary_h - top_y;
    target.origin.x = cx - half_w;
    target.origin.y = appkit_top - target.size.height;
    {
        let placement = app.state::<IslandPlacement>();
        let mut p = placement.0.lock().unwrap();
        p.anchor = (cx, top_y);
        p.expanded = expanded;
        p.panel_height = panel_height;
    }
    #[cfg(debug_assertions)]
    eprintln!(
        "[island] place capsule={capsule} expanded={expanded} docked={docked} anchor=({cx:.0},{top_y:.0}) window=({:.0},{:.0} {:.0}x{:.0})",
        target.origin.x, target.origin.y, target.size.width, target.size.height
    );
    *app.state::<DragOffset>().0.lock().unwrap() =
        viewport_offset((expanded_width, PANEL_MAX_HEIGHT + top_band + 8.0), (target.size.width, target.size.height));
    island.with_webview(move |webview| {
        // Tauri keeps both objects alive on the main thread for this callback.
        let view = unsafe { &*webview.inner().cast::<NSView>() };
        let window = unsafe { &*webview.ns_window().cast::<NSWindow>() };
        // Keep the WebKit viewport fixed. Only the native window clips it to the
        // capsule, so collapsing doesn't resize the surface WebKit composites.
        view.setAutoresizingMask(NSAutoresizingMaskOptions::empty());
        let current = view.frame();
        let mut viewport = current;
        viewport.size.width = expanded_width;
        viewport.size.height = PANEL_MAX_HEIGHT + top_band + 8.0;
        viewport.origin.x = (target.size.width - viewport.size.width) / 2.0;
        viewport.origin.y = target.size.height - viewport.size.height;
        if current.size != viewport.size {
            view.setFrame(viewport);
        } else if current.origin != viewport.origin {
            view.setFrameOrigin(viewport.origin);
        }
        if window.level() != NSStatusWindowLevel {
            window.setLevel(NSStatusWindowLevel);
        }
        if window.frame() != target {
            window.setFrame_display(target, false);
        }
    })
    .ok()?;
    Some((!capsule).then_some(Notch { width: notch_width, height, collapsed_width, expanded_width, docked }))
}

fn place(main: &WebviewWindow, island: &WebviewWindow, expanded: bool, panel_height: f64) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    if let Some(notch) = place_at_screen_top(main, island, expanded, panel_height) {
        return island.emit("island-notch", notch);
    }

    let app = island.app_handle();
    let capsule = capsule_shape(app);
    let custom = custom_position(app);
    let monitor = if let Some(pos) = custom {
        island
            .available_monitors()
            .ok()
            .and_then(|monitors| {
                monitors.into_iter().find(|m| {
                    let s = m.scale_factor();
                    let a = m.work_area();
                    let (ax, ay, aw, ah) = (a.position.x as f64 / s, a.position.y as f64 / s, a.size.width as f64 / s, a.size.height as f64 / s);
                    pos.x >= ax && pos.x <= ax + aw && pos.y >= ay && pos.y <= ay + ah
                })
            })
            .or_else(|| main.current_monitor().ok().flatten())
            .or_else(|| main.primary_monitor().ok().flatten())
    } else {
        main.current_monitor()?.or(main.primary_monitor()?)
    };
    let Some(monitor) = monitor else {
        return Ok(());
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (ax, ay, aw, ah) = (
        area.position.x as f64 / scale,
        area.position.y as f64 / scale,
        area.size.width as f64 / scale,
        area.size.height as f64 / scale,
    );
    let (raw_cx, raw_top_y) = match custom {
        Some(pos) => (pos.x, pos.y),
        None => (ax + aw / 2.0, ay),
    };
    let docked = (raw_top_y - ay).abs() <= 4.0;
    let hit_rect = compute_non_mac_hit_rect(capsule, expanded, panel_height, docked);
    let active_w = hit_rect[2];
    let active_h = hit_rect[1] + hit_rect[3];
    let half_w = active_w / 2.0;
    let cx = raw_cx.clamp(ax + half_w, (ax + aw - half_w).max(ax + half_w));
    let top_y = raw_top_y.clamp(ay, (ay + ah - active_h).max(ay));
    let docked = (top_y - ay).abs() <= 4.0;
    let hit_rect = compute_non_mac_hit_rect(capsule, expanded, panel_height, docked);

    let win_w = ((WIN_FIXED_WIDTH * scale).round() as u32).min(area.size.width);
    let win_h = ((WIN_FIXED_HEIGHT * scale).round() as u32).min(area.size.height);
    let win_x = ((cx - WIN_FIXED_WIDTH / 2.0) * scale).round() as i32;
    let win_y = (top_y * scale).round() as i32;

    let (need_size, need_pos) = {
        let placement = app.state::<IslandPlacement>();
        let mut p = placement.0.lock().unwrap();
        p.anchor = (cx, top_y);
        p.expanded = expanded;
        p.panel_height = panel_height;
        p.hit_rect = hit_rect;
        let need_size = p.last_win_size != Some((win_w, win_h));
        let need_pos = p.last_win_pos != Some((win_x, win_y));
        p.last_win_size = Some((win_w, win_h));
        p.last_win_pos = Some((win_x, win_y));
        (need_size, need_pos)
    };
    if need_size {
        island.set_size(PhysicalSize::new(win_w, win_h))?;
    }
    if need_pos {
        island.set_position(PhysicalPosition::new(win_x, win_y))?;
    }
    let notch = (!capsule).then_some(Notch {
        width: 0.0,
        height: NON_MAC_NOTCH_HEIGHT,
        collapsed_width: CAPSULE.0,
        expanded_width: PANEL.0,
        docked,
    });
    island.emit("island-notch", notch)
}

#[cfg(not(target_os = "macos"))]
fn cursor_in_hit_rect(app: &AppHandle, island: &WebviewWindow, rect: [f64; 4], margin: f64) -> Option<bool> {
    if !island.is_visible().unwrap_or(false) {
        return Some(false);
    }
    let cursor = app.cursor_position().ok()?;
    let origin = island.outer_position().ok()?;
    let scale = island.scale_factor().ok()?.max(0.5);
    let x = (cursor.x - origin.x as f64) / scale;
    let y = (cursor.y - origin.y as f64) / scale;
    Some(point_in_rect((x, y), (rect[0], rect[1]), (rect[2], rect[3]), margin))
}

/// 非 macOS 上窗口固定为展开最大尺寸，透明区域让鼠标穿透到底层窗口，避免展开/收起时 resize WebView2 造成卡顿。
#[cfg(not(target_os = "macos"))]
fn start_hit_testing(app: AppHandle) {
    std::thread::spawn(move || {
        let mut ignoring: Option<bool> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(30));
            let Some(island) = app.get_webview_window("island") else {
                ignoring = None;
                continue;
            };
            if !island.is_visible().unwrap_or(false) {
                ignoring = None;
                continue;
            }
            let (dragging, file_dragging, rect) = {
                let placement = app.state::<IslandPlacement>();
                let p = placement.0.lock().unwrap();
                (p.drag_origin.is_some(), p.file_dragging, p.hit_rect)
            };
            let inside = if dragging || file_dragging {
                true
            } else {
                cursor_in_hit_rect(&app, &island, rect, 4.0).unwrap_or(false)
            };
            if ignoring != Some(!inside) && island.set_ignore_cursor_events(!inside).is_ok() {
                ignoring = Some(!inside);
            }
        }
    });
}

pub fn create(app: &AppHandle, main: &WebviewWindow, url: tauri::Url) -> tauri::Result<()> {
    let initial_size = if cfg!(target_os = "macos") { CAPSULE } else { (WIN_FIXED_WIDTH, WIN_FIXED_HEIGHT) };
    let island = tauri::WebviewWindowBuilder::new(app, "island", tauri::WebviewUrl::External(url))
        .title("工作台灵动岛")
        .inner_size(initial_size.0, initial_size.1)
        .decorations(false)
        .resizable(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .focusable(false)
        .accept_first_mouse(true)
        .build()?;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = island.set_ignore_cursor_events(true);
        start_hit_testing(app.clone());
    }
    if !main.is_fullscreen()? {
        place(main, &island, false, PANEL_MIN_HEIGHT)?;
        island.show()?;
    }
    // 文件拖到灵动岛上：把拖放事件转给岛的页面（位置是窗口内的物理像素），并记下放下的路径作为“移到回收站”的授权
    let drag_app = app.clone();
    let drag_target = island.clone();
    island.on_window_event(move |event| {
        if let WindowEvent::DragDrop(drag) = event {
            forward_drag(&drag_app, &drag_target, drag);
        }
    });
    let handle = app.clone();
    main.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            // 开启“关闭主窗口后继续运行”时，只隐藏主窗口，灵动岛和后台任务继续
            let keep_alive = handle.state::<Island>().0.lock().unwrap().keep_alive;
            if keep_alive {
                api.prevent_close();
                if let Some(main) = handle.get_webview_window("main") {
                    let _ = main.hide();
                }
            }
        }
        WindowEvent::Destroyed => {
            if let Some(island) = handle.get_webview_window("island") {
                let _ = island.destroy();
            }
        }
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            let _ = update_visibility(&handle);
        }
        _ => {}
    });
    Ok(())
}

pub fn dragged_paths(paths: &[PathBuf]) -> Vec<String> {
    paths.iter().take(MAX_DROPPED).map(|path| path.to_string_lossy().into_owned()).collect()
}

/// 把拖放坐标换算成岛页面里的 CSS 像素。
/// macOS 给的已经是点，只需补上视口偏移；Windows 给的是物理像素，除以缩放比例。
fn css_position(app: &AppHandle, island: &WebviewWindow, position: &PhysicalPosition<f64>) -> serde_json::Value {
    #[cfg(target_os = "macos")]
    let (x, y) = {
        let _ = island;
        let (dx, dy) = *app.state::<DragOffset>().0.lock().unwrap();
        (position.x + dx, position.y - dy)
    };
    #[cfg(not(target_os = "macos"))]
    let (x, y) = {
        let _ = app;
        let scale = island.scale_factor().unwrap_or(1.0).max(0.5);
        (position.x / scale, position.y / scale)
    };
    serde_json::json!({ "x": x, "y": y })
}

fn forward_drag(app: &AppHandle, island: &WebviewWindow, drag: &DragDropEvent) {
    let payload = match drag {
        DragDropEvent::Enter { paths, position } => {
            app.state::<IslandPlacement>().0.lock().unwrap().file_dragging = true;
            serde_json::json!({
                "phase": "enter", "paths": dragged_paths(paths), "position": css_position(app, island, position),
            })
        }
        DragDropEvent::Over { position } => serde_json::json!({
            "phase": "over", "position": css_position(app, island, position),
        }),
        DragDropEvent::Drop { paths, position } => {
            app.state::<IslandPlacement>().0.lock().unwrap().file_dragging = false;
            grant_drop(app, paths);
            serde_json::json!({ "phase": "drop", "paths": dragged_paths(paths), "position": css_position(app, island, position) })
        }
        DragDropEvent::Leave => {
            app.state::<IslandPlacement>().0.lock().unwrap().file_dragging = false;
            serde_json::json!({ "phase": "leave" })
        }
        _ => return,
    };
    // 开发时把拖放事件打到终端，方便排查“拖进去没反应”
    #[cfg(debug_assertions)]
    if payload["phase"] != "over" {
        eprintln!("[island] drag {}", payload);
    }
    let _ = island.emit("island-drag", payload);
}

fn update_visibility(app: &AppHandle) -> tauri::Result<()> {
    let (Some(main), Some(island)) = (app.get_webview_window("main"), app.get_webview_window("island")) else {
        return Ok(());
    };
    let enabled = app.state::<Island>().0.lock().unwrap().enabled;
    if main.is_fullscreen()? || !enabled {
        island.hide()?;
        island.set_focusable(false)?;
        app.state::<IslandPlacement>().0.lock().unwrap().last_focusable = Some(false);
        island.emit("island-collapse", ())?;
    } else if !island.is_visible()? {
        place(&main, &island, false, PANEL_MIN_HEIGHT)?;
        island.show()?;
    }
    Ok(())
}

#[tauri::command]
pub fn island_publish(window: WebviewWindow, mut state: IslandState) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅主窗口可同步灵动岛".into());
    }
    state.activities.truncate(MAX_ACTIVITIES);
    state.dock.truncate(MAX_DOCK);
    state.dock.retain(|name| !name.is_empty() && name.len() <= 40);
    state.glance.truncate(MAX_GLANCE);
    for line in &mut state.glance {
        line.text = line.text.chars().take(80).collect();
        if !is_slug(&line.route, 40) {
            line.route.clear();
        }
    }
    for activity in &mut state.activities {
        activity.actions.truncate(MAX_ACTIONS);
    }
    let app = window.app_handle();
    state.position = state.position.filter(|pos| pos.is_valid());
    let (shape_changed, position_changed) = {
        let island_state = app.state::<Island>();
        let mut current = island_state.0.lock().unwrap();
        let shape_changed = (current.shape == "capsule") != (state.shape == "capsule");
        let position_changed = current.position != state.position;
        *current = state.clone();
        (shape_changed, position_changed)
    };
    if let Some(island) = app.get_webview_window("island") {
        island.emit("island-activity", state).map_err(|e| e.to_string())?;
        // 换了形态：先让页面收起，再按新形态重新摆放
        if shape_changed && island.is_visible().unwrap_or(false) {
            island.emit("island-collapse", ()).map_err(|e| e.to_string())?;
            place(&window, &island, false, PANEL_MIN_HEIGHT).map_err(|e| e.to_string())?;
        } else if position_changed && island.is_visible().unwrap_or(false) {
            let (expanded, panel_height) = {
                let placement = app.state::<IslandPlacement>();
                let p = placement.0.lock().unwrap();
                (p.expanded, p.panel_height)
            };
            place(&window, &island, expanded, panel_height).map_err(|e| e.to_string())?;
        }
    }
    update_visibility(app).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn island_ready(window: WebviewWindow) -> Result<IslandState, String> {
    if window.label() != "island" {
        return Err("窗口不匹配".into());
    }
    let app = window.app_handle();
    let state = app.state::<Island>().0.lock().unwrap().clone();
    update_visibility(app).map_err(|e| e.to_string())?;
    if let Some(main) = app.get_webview_window("main") {
        place(&main, &window, false, PANEL_MIN_HEIGHT).map_err(|e| e.to_string())?;
    }
    Ok(state)
}

#[tauri::command]
pub fn island_expand(window: WebviewWindow, expanded: bool, height: Option<f64>, focus: Option<bool>) -> Result<(), String> {
    #[cfg(debug_assertions)]
    eprintln!("[island] expand expanded={expanded} height={height:?} focus={focus:?}");
    if window.label() != "island" {
        return Err("窗口不匹配".into());
    }
    let main = window.app_handle().get_webview_window("main").ok_or("主窗口已关闭")?;
    place(&main, &window, expanded, clamp_panel_height(height)).map_err(|e| e.to_string())?;
    // focus 为 false 是“自动弹出”：展开但不抢走当前窗口的焦点
    let focus = expanded && focus.unwrap_or(true);
    let need_focusable = {
        let placement = window.app_handle().state::<IslandPlacement>();
        let mut p = placement.0.lock().unwrap();
        let changed = p.last_focusable != Some(focus);
        p.last_focusable = Some(focus);
        changed
    };
    if need_focusable {
        window.set_focusable(focus).map_err(|e| e.to_string())?;
    }
    if focus {
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn island_drag_start(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "island" {
        return Err("窗口不匹配".into());
    }
    let placement = window.app_handle().state::<IslandPlacement>();
    let mut p = placement.0.lock().unwrap();
    p.drag_origin = Some(p.anchor);
    Ok(())
}

#[tauri::command]
pub fn island_drag_move(window: WebviewWindow, dx: f64, dy: f64) -> Result<(), String> {
    if window.label() != "island" {
        return Err("窗口不匹配".into());
    }
    if !dx.is_finite() || !dy.is_finite() {
        return Err("偏移无效".into());
    }
    let app = window.app_handle();
    let (origin, expanded, panel_height) = {
        let placement = app.state::<IslandPlacement>();
        let p = placement.0.lock().unwrap();
        let Some(origin) = p.drag_origin else { return Ok(()) };
        (origin, p.expanded, p.panel_height)
    };
    let next = IslandPosition { x: origin.0 + dx, y: origin.1 + dy };
    if !next.is_valid() {
        return Err("位置无效".into());
    }
    app.state::<Island>().0.lock().unwrap().position = Some(next);
    let main = app.get_webview_window("main").ok_or("主窗口已关闭")?;
    place(&main, &window, expanded, panel_height).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn island_drag_end(window: WebviewWindow, dx: f64, dy: f64) -> Result<IslandPosition, String> {
    if window.label() != "island" {
        return Err("窗口不匹配".into());
    }
    let app = window.app_handle();
    let (origin, expanded, panel_height) = {
        let placement = app.state::<IslandPlacement>();
        let mut p = placement.0.lock().unwrap();
        let origin = p.drag_origin.take().unwrap_or(p.anchor);
        (origin, p.expanded, p.panel_height)
    };
    if dx.is_finite() && dy.is_finite() {
        let next = IslandPosition { x: origin.0 + dx, y: origin.1 + dy };
        if next.is_valid() {
            app.state::<Island>().0.lock().unwrap().position = Some(next);
            if let Some(main) = app.get_webview_window("main") {
                let _ = place(&main, &window, expanded, panel_height);
            }
        }
    }
    let final_anchor = app.state::<IslandPlacement>().0.lock().unwrap().anchor;
    let saved = IslandPosition { x: final_anchor.0.round(), y: final_anchor.1.round() };
    app.state::<Island>().0.lock().unwrap().position = Some(saved);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("island-position", saved);
    }
    Ok(saved)
}

#[derive(serde::Serialize)]
pub struct TrashFailure {
    name: String,
    error: String,
}

#[derive(serde::Serialize)]
pub struct TrashResult {
    trashed: usize,
    failed: Vec<TrashFailure>,
}

/// 只放行最近一次拖入时记下的路径。
fn select_granted(granted: &[PathBuf], requested: &[String]) -> Result<Vec<PathBuf>, String> {
    if requested.is_empty() {
        return Err("没有要处理的文件".into());
    }
    requested
        .iter()
        .map(|path| {
            granted
                .iter()
                .find(|candidate| candidate.to_string_lossy() == path.as_str())
                .cloned()
                .ok_or_else(|| "这些文件不是刚拖进来的，已拒绝处理".to_string())
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn trash_paths(paths: &[PathBuf]) -> Vec<Result<(), String>> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let manager = NSFileManager::defaultManager();
    paths
        .iter()
        .map(|path| {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
            manager
                .trashItemAtURL_resultingItemURL_error(&url, None)
                .map_err(|error| error.localizedDescription().to_string())
        })
        .collect()
}

/// Windows：用 PowerShell 调系统的“发送到回收站”（Microsoft.VisualBasic），路径通过环境变量传入，不拼进命令里。
/// 下面这几段不加平台限制，让 macOS 上也能编译检查；只有 Windows 会真的调用。
#[cfg_attr(not(windows), allow(dead_code))]
const TRASH_SCRIPT: &str = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName Microsoft.VisualBasic
$items = $env:WB_TRASH_PATHS -split "`n"
for ($i = 0; $i -lt $items.Length; $i++) {
  $p = $items[$i]
  try {
    if (Test-Path -LiteralPath $p -PathType Container) {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
    } else {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
    }
  } catch {
    [Console]::Out.WriteLine('FAIL' + "`t" + $i + "`t" + ($_.Exception.Message -replace "[\r\n]+", ' '))
  }
}
"#;

#[cfg_attr(not(windows), allow(dead_code))]
fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n as usize & 63] as char } else { '=' });
    }
    out
}

/// 解析脚本输出里的失败行：`FAIL<TAB>序号<TAB>原因`
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_trash_failures(output: &str) -> Vec<(usize, String)> {
    output
        .lines()
        .filter_map(|line| {
            let mut parts = line.trim_end_matches('\r').splitn(3, '\t');
            (parts.next()? == "FAIL").then_some(())?;
            Some((parts.next()?.parse().ok()?, parts.next().unwrap_or("").to_string()))
        })
        .collect()
}

#[cfg_attr(not(windows), allow(dead_code))]
fn trash_with_powershell(paths: &[PathBuf]) -> Vec<Result<(), String>> {
    use std::process::Command;
    let joined = paths.iter().map(|path| path.to_string_lossy().into_owned()).collect::<Vec<_>>().join("\n");
    let encoded = base64(&TRASH_SCRIPT.encode_utf16().flat_map(|unit| unit.to_le_bytes()).collect::<Vec<u8>>());
    let mut command = Command::new("powershell.exe");
    command
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encoded])
        .env("WB_TRASH_PATHS", joined);
    crate::hidden(&mut command);
    match command.output() {
        Ok(output) => {
            let failures = parse_trash_failures(&String::from_utf8_lossy(&output.stdout));
            let fallback = String::from_utf8_lossy(&output.stderr).trim().to_string();
            (0..paths.len())
                .map(|index| match failures.iter().find(|(i, _)| *i == index) {
                    Some((_, error)) => Err(error.clone()),
                    None if !output.status.success() => Err(if fallback.is_empty() { "移到回收站失败".into() } else { fallback.clone() }),
                    None => Ok(()),
                })
                .collect()
        }
        Err(error) => paths.iter().map(|_| Err(format!("无法调用系统回收站：{error}"))).collect(),
    }
}

#[cfg(windows)]
fn trash_paths(paths: &[PathBuf]) -> Vec<Result<(), String>> {
    trash_with_powershell(paths)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn trash_paths(paths: &[PathBuf]) -> Vec<Result<(), String>> {
    paths.iter().map(|_| Err("当前系统暂不支持移到回收站".to_string())).collect()
}

/// 把刚拖进来的文件移到系统回收站（macOS 的废纸篓 / Windows 的回收站），可以在系统里还原。
#[tauri::command]
pub fn island_trash(window: WebviewWindow, paths: Vec<String>) -> Result<TrashResult, String> {
    if window.label() != "island" {
        return Err("无效的灵动岛操作".into());
    }
    trash_granted(window.app_handle(), &paths)
}

/// 记下刚拖进灵动岛或桌宠的文件，之后只有这些路径能被移到回收站
pub fn grant_drop(app: &AppHandle, paths: &[PathBuf]) {
    *app.state::<DropGrant>().0.lock().unwrap() = paths.iter().take(MAX_DROPPED).cloned().collect();
}

/// 把授权过的路径移到回收站；灵动岛和桌宠共用
pub fn trash_granted(app: &AppHandle, paths: &[String]) -> Result<TrashResult, String> {
    let grant = app.state::<DropGrant>();
    let selected = select_granted(&grant.0.lock().unwrap(), paths)?;
    let results = trash_paths(&selected);
    #[cfg(debug_assertions)]
    eprintln!("[drop] trash {:?} -> {:?}", selected, results);
    let mut failed = Vec::new();
    let mut moved: Vec<&Path> = Vec::new();
    for (path, result) in selected.iter().zip(results) {
        match result {
            Ok(()) => moved.push(path.as_path()),
            Err(error) => failed.push(TrashFailure {
                name: path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default(),
                error,
            }),
        }
    }
    grant.0.lock().unwrap().retain(|path| !moved.contains(&path.as_path()));
    Ok(TrashResult { trashed: moved.len(), failed })
}

/// 开发时把岛页面里的调试信息打到终端（发布版什么都不做）。
#[tauri::command]
pub fn island_debug(window: WebviewWindow, message: String) {
    #[cfg(debug_assertions)]
    if window.label() == "island" {
        eprintln!("[island:js] {}", message.chars().take(300).collect::<String>());
    }
    #[cfg(not(debug_assertions))]
    let _ = (window, message);
}

fn point_in_rect(point: (f64, f64), origin: (f64, f64), size: (f64, f64), margin: f64) -> bool {
    point.0 >= origin.0 - margin && point.0 < origin.0 + size.0 + margin && point.1 >= origin.1 - margin && point.1 < origin.1 + size.1 + margin
}

/// macOS：直接用 AppKit 的全局鼠标位置和窗口 frame 比较，两者都是“点”、原点在左下角，不用换算。
/// （tao 的 cursor_position 把物理像素和点混在一起算，副屏或缩放不同时会偏。）
#[cfg(target_os = "macos")]
fn pointer_inside_macos(window: &WebviewWindow) -> Option<bool> {
    pointer_macos(window).map(|pointer| pointer.inside)
}

#[derive(Clone, Copy, serde::Serialize)]
pub struct Pointer {
    inside: bool,
    /// 鼠标在岛页面里的位置（CSS 像素）；只有 macOS 提供，别的系统网页自己收得到鼠标事件
    x: Option<f64>,
    y: Option<f64>,
}

#[cfg(target_os = "macos")]
fn pointer_macos(window: &WebviewWindow) -> Option<Pointer> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSWindow};
    MainThreadMarker::new()?;
    // Tauri owns the NSWindow; sync commands run on the main thread.
    let ns_window = unsafe { (window.ns_window().ok()? as *const NSWindow).as_ref()? };
    let frame = ns_window.frame();
    let point = NSEvent::mouseLocation();
    let inside = point_in_rect((point.x, point.y), (frame.origin.x, frame.origin.y), (frame.size.width, frame.size.height), 4.0);
    // 视口和窗口顶边对齐、水平居中（见 place_at_screen_top），左边多出的部分记在 DragOffset 里
    let (dx, _) = *window.app_handle().state::<DragOffset>().0.lock().unwrap();
    let (x, y) = (point.x - frame.origin.x + dx, frame.origin.y + frame.size.height - point.y);
    #[cfg(debug_assertions)]
    {
        use std::sync::atomic::{AtomicBool, Ordering};
        static LAST: AtomicBool = AtomicBool::new(false);
        if LAST.swap(inside, Ordering::Relaxed) != inside {
            eprintln!("[island] pointer inside={inside} mouse=({:.0},{:.0}) page=({x:.0},{y:.0}) frame=({:.0},{:.0}) {:.0}x{:.0}", point.x, point.y, frame.origin.x, frame.origin.y, frame.size.width, frame.size.height);
        }
    }
    Some(Pointer { inside, x: Some(x), y: Some(y) })
}

/// 鼠标在不在岛上，以及它在岛页面里的位置。悬停展开时岛不是焦点窗口，macOS 的 WKWebView 不发鼠标移动事件，
/// 页面用这个位置自己模拟，Dock 放大这类跟着鼠标走的动画才动得起来。
#[tauri::command]
pub fn island_pointer(window: WebviewWindow) -> Result<Pointer, String> {
    if window.label() != "island" {
        return Err("窗口不匹配".into());
    }
    if !window.is_visible().map_err(|e| e.to_string())? {
        return Ok(Pointer { inside: false, x: None, y: None });
    }
    #[cfg(target_os = "macos")]
    if let Some(pointer) = pointer_macos(&window) {
        return Ok(pointer);
    }
    Ok(Pointer { inside: island_pointer_inside(window)?, x: None, y: None })
}

/// 鼠标现在在不在岛的窗口范围内（屏幕坐标）。
/// 岛展开时通常不是焦点窗口（悬停展开、自动弹出都不抢焦点），页面收不到可靠的“鼠标离开”事件，
/// 所以由这里按全局鼠标位置判断，页面据此决定什么时候收起。
#[tauri::command]
pub fn island_pointer_inside(window: WebviewWindow) -> Result<bool, String> {
    if window.label() != "island" {
        return Err("窗口不匹配".into());
    }
    // 窗口隐藏（主窗口全屏、关闭灵动岛）时鼠标不可能“在岛上”，免得悬停检测把看不见的岛展开
    if !window.is_visible().map_err(|e| e.to_string())? {
        return Ok(false);
    }
    #[cfg(target_os = "macos")]
    if let Some(inside) = pointer_inside_macos(&window) {
        return Ok(inside);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let rect = window.app_handle().state::<IslandPlacement>().0.lock().unwrap().hit_rect;
        if let Some(inside) = cursor_in_hit_rect(window.app_handle(), &window, rect, 4.0) {
            return Ok(inside);
        }
    }
    let cursor = window.cursor_position().map_err(|e| e.to_string())?;
    let origin = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    // 光标和窗口位置的单位在不同系统上可能一个是点、一个是物理像素：三种换算只要有一种落在窗口里就算在岛上
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let (origin, size) = ((origin.x as f64, origin.y as f64), (size.width as f64, size.height as f64));
    let inside = [(cursor.x, cursor.y), (cursor.x / scale, cursor.y / scale), (cursor.x * scale, cursor.y * scale)]
        .into_iter()
        .any(|point| point_in_rect(point, origin, size, 4.0));
    // 开发时只在“在不在岛上”变化的时候打一行，方便排查收不起来的问题
    #[cfg(debug_assertions)]
    {
        use std::sync::atomic::{AtomicBool, Ordering};
        static LAST: AtomicBool = AtomicBool::new(false);
        if LAST.swap(inside, Ordering::Relaxed) != inside {
            eprintln!("[island] pointer inside={inside} cursor=({:.0},{:.0}) scale={scale} window=({:.0},{:.0}) {:.0}x{:.0}", cursor.x, cursor.y, origin.0, origin.1, size.0, size.1);
        }
    }
    Ok(inside)
}

/// 岛上的按钮操作。`activity_id` 为空时只允许全局操作；否则操作必须是主窗口为该活动声明过的。
#[tauri::command]
pub fn island_action(window: WebviewWindow, activity_id: String, action_id: String, value: Option<f64>) -> Result<(), String> {
    if window.label() != "island" {
        return Err("无效的灵动岛操作".into());
    }
    let app = window.app_handle();
    let reveal = if activity_id.is_empty() {
        if !is_global_action(&action_id) {
            return Err("无效的灵动岛操作".into());
        }
        reveals_main(&action_id)
    } else {
        let island = app.state::<Island>();
        let state = island.0.lock().unwrap();
        let action = state
            .activities
            .iter()
            .find(|activity| activity.id == activity_id)
            .and_then(|activity| activity.actions.iter().find(|action| action.id == action_id))
            .ok_or("该操作已不可用")?;
        action.reveal
    };
    if activity_id.is_empty() && action_id == "quit" {
        app.exit(0);
        return Ok(());
    }
    let main = app.get_webview_window("main").ok_or("主窗口已关闭")?;
    if reveal {
        main.show().and_then(|_| main.unminimize()).and_then(|_| main.set_focus())
            .map_err(|e| e.to_string())?;
        if activity_id.is_empty() && action_id == "open" {
            return Ok(());
        }
    }
    // value 只用于进度拖动这类带数值的操作
    let value = value.filter(|v| v.is_finite()).map(|v| v.clamp(0.0, 1.0e7));
    main.emit("island-action", serde_json::json!({ "activityId": activity_id, "actionId": action_id, "value": value }))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_state_published_by_the_main_window() {
        let state: IslandState = serde_json::from_str(
            r#"{"theme":"green","activities":[
                {"id":"job","kind":"image","priority":80,"title":"图片生成","subtitle":"正在生成","detail":"",
                 "status":"running","endsAt":1794924000000,"left":0,"total":1500000,
                 "actions":[{"id":"cancel","label":"取消","icon":"cancel","primary":true}]},
                {"id":"transcribe","kind":"transcribe","title":"提取字幕","subtitle":"正在识别","status":"running","progress":0.3,
                 "cover":"","extra":{"url":"/media-parser"},
                 "actions":[{"id":"open","label":"打开解析页","icon":"open","reveal":true}]},
                {"id":"download","kind":"download","status":"done","progress":null,"extra":null}
            ]}"#,
        )
        .unwrap();
        assert_eq!(state.activities.len(), 3);
        assert_eq!(state.activities[0].ends_at, 1794924000000);
        assert!(state.activities[0].actions[0].primary);
        assert!(state.activities[1].actions[0].reveal);
        assert_eq!(state.activities[1].progress, Some(0.3));
        assert_eq!(state.activities[2].progress, None);
        // 旧格式没有 enabled/pinned：默认开启、不固定
        assert!(state.enabled);
        assert!(!state.pinned);
        assert!(state.peek);
        assert!(!state.keep_alive);
    }

    #[test]
    fn settings_flags_are_read() {
        let state: IslandState = serde_json::from_str(r#"{"enabled":false,"pinned":true}"#).unwrap();
        assert!(!state.enabled);
        assert!(state.pinned);
    }

    #[test]
    fn only_dropped_paths_can_be_trashed() {
        let granted = vec![PathBuf::from("/tmp/a.txt"), PathBuf::from("/tmp/b.txt")];
        let ok = select_granted(&granted, &["/tmp/b.txt".to_string()]).unwrap();
        assert_eq!(ok, vec![PathBuf::from("/tmp/b.txt")]);
        assert!(select_granted(&granted, &["/tmp/b.txt".to_string(), "/etc/passwd".to_string()]).is_err());
        assert!(select_granted(&granted, &[]).is_err());
        assert!(select_granted(&[], &["/tmp/a.txt".to_string()]).is_err());
        // 路径里带 .. 也不会被当成授权过的路径
        assert!(select_granted(&granted, &["/tmp/../tmp/a.txt".to_string()]).is_err());
    }

    #[test]
    fn parses_powershell_failure_lines() {
        let output = "FAIL\t1\t文件正在使用\r\nnoise\r\nFAIL\t3\t拒绝访问\r\nFAIL\tx\t坏行\r\n";
        assert_eq!(parse_trash_failures(output), vec![(1, "文件正在使用".to_string()), (3, "拒绝访问".to_string())]);
    }

    #[test]
    fn base64_matches_known_values() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_moves_files_and_folders_to_the_trash() {
        let base = std::env::temp_dir().join(format!("workbench-trash-test-{}", std::process::id()));
        std::fs::create_dir_all(base.join("folder")).unwrap();
        let file = base.join("文件 test.txt");
        std::fs::write(&file, "x").unwrap();
        let missing = base.join("missing.txt");
        let results = trash_paths(&[file.clone(), base.join("folder"), missing]);
        assert!(results[0].is_ok(), "{:?}", results[0]);
        assert!(results[1].is_ok(), "{:?}", results[1]);
        assert!(results[2].is_err());
        assert!(!file.exists());
        assert!(!base.join("folder").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn drag_position_offset_matches_the_clipped_viewport() {
        // 窗口和视口一样大：不需要偏移
        assert_eq!(viewport_offset((340.0, 458.0), (340.0, 458.0)), (0.0, 0.0));
        // 收起：窗口 300×46，视口 340×458 → 视口左边多出 20，下面多出 412
        assert_eq!(viewport_offset((340.0, 458.0), (300.0, 46.0)), (20.0, 412.0));
    }

    #[test]
    fn global_actions_include_safe_page_jumps() {
        for ok in [
            "open", "quit", "go:overview", "go:image-studio", "go:media-jobs", "refresh-tasks",
            "track-transcribe:123e4567-e89b-12d3-a456-426614174000",
        ] {
            assert!(is_global_action(ok), "{ok}");
        }
        for bad in [
            "", "go:", "go:../etc", "go:Overview", "go:a b", "goto:overview", "rm", "go:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "track-transcribe:../../etc", "track-transcribe:", "track-transcribe:zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz", "refresh-notes",
        ] {
            assert!(!is_global_action(bad), "{bad}");
        }
    }

    #[test]
    fn only_open_style_actions_bring_the_main_window_forward() {
        assert!(reveals_main("open") && reveals_main("go:notes"));
        assert!(!reveals_main("refresh-tasks") && !reveals_main("quit"));
        assert!(!reveals_main("track-transcribe:123e4567-e89b-12d3-a456-426614174000"));
    }

    #[test]
    fn glance_and_hover_settings_are_read() {
        let state: IslandState = serde_json::from_str(r#"{"glance":[{"text":"今天 3 项待办","route":"tasks"}],"hover":false}"#).unwrap();
        assert_eq!(state.glance[0].route, "tasks");
        assert!(!state.hover);
        assert!(IslandState::default().hover);
    }

    #[test]
    fn shape_setting_is_read() {
        let state: IslandState = serde_json::from_str(r#"{"shape":"capsule"}"#).unwrap();
        assert_eq!(state.shape, "capsule");
        // 旧版本没有这个字段：按刘海形态
        assert_eq!(IslandState::default().shape, "");
    }

    #[test]
    fn pointer_inside_window_rect() {
        let rect = ((100.0, 0.0), (300.0, 140.0));
        assert!(point_in_rect((250.0, 70.0), rect.0, rect.1, 0.0));
        assert!(!point_in_rect((99.0, 70.0), rect.0, rect.1, 0.0));
        assert!(point_in_rect((99.0, 70.0), rect.0, rect.1, 4.0));
        assert!(!point_in_rect((250.0, 150.0), rect.0, rect.1, 4.0));
        assert!(!point_in_rect((400.0, 70.0), rect.0, rect.1, 0.0));
    }

    #[test]
    fn panel_height_is_clamped() {
        assert_eq!(clamp_panel_height(None), PANEL_MIN_HEIGHT);
        assert_eq!(clamp_panel_height(Some(10.0)), PANEL_MIN_HEIGHT);
        assert_eq!(clamp_panel_height(Some(9999.0)), PANEL_MAX_HEIGHT);
        assert_eq!(clamp_panel_height(Some(300.0)), 300.0);
    }

    #[test]
    fn custom_position_and_reset_action_work() {
        let state: IslandState = serde_json::from_str(r#"{"position":{"x":420,"y":120}}"#).unwrap();
        assert_eq!(state.position, Some(IslandPosition { x: 420.0, y: 120.0 }));
        assert!(IslandPosition { x: 420.0, y: 120.0 }.is_valid());
        assert!(!IslandPosition { x: f64::NAN, y: 0.0 }.is_valid());
        assert!(is_global_action("reset-position"));
        assert!(!reveals_main("reset-position"));
    }

    #[test]
    fn non_mac_hit_rect_matches_shape_and_dock_state() {
        let cap_collapsed = compute_non_mac_hit_rect(true, false, PANEL_MIN_HEIGHT, true);
        assert_eq!(cap_collapsed, [(WIN_FIXED_WIDTH - 208.0) / 2.0, 4.0, 208.0, 40.0]);
        let notch_docked = compute_non_mac_hit_rect(false, false, PANEL_MIN_HEIGHT, true);
        assert_eq!(notch_docked, [(WIN_FIXED_WIDTH - CAPSULE.0) / 2.0, 0.0, CAPSULE.0, NON_MAC_NOTCH_HEIGHT + 8.0]);
        let notch_floating = compute_non_mac_hit_rect(false, false, PANEL_MIN_HEIGHT, false);
        assert_eq!(notch_floating[1], 4.0);
        let notch_expanded = compute_non_mac_hit_rect(false, true, 220.0, true);
        assert_eq!(notch_expanded, [0.0, 0.0, PANEL.0, 220.0 + NON_MAC_NOTCH_HEIGHT]);
    }
}
