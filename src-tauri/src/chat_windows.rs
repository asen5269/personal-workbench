//! Windows 上的微信、QQ 未读。思路参考岛仔 Daozai（MIT）：都不读消息内容，只看“是哪个程序、有没有、有几条”。
//!
//! - 微信：Windows 上没有 Dock 角标，微信来新消息时会让任务栏按钮闪动。注册一个 Shell Hook 窗口，
//!   收到 HSHELL_FLASH 且闪动的窗口属于 Weixin.exe / WeChat.exe，就记为“有新消息”（没有条数）；
//!   微信窗口被切到前台（HSHELL_WINDOWACTIVATED）或我们帮你打开微信时清掉。
//! - QQ：QQ 不闪任务栏，但会发 Windows 系统通知。数一数通知中心里还留着的 QQ 通知。
//!   需要在 QQ 里开启“Windows 系统通知”；第一次读时 Windows 会问一次是否允许本应用读取通知。
//!   只有 QQ 在运行时才去申请权限，没装 QQ 的人不会被打扰。
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use windows::core::{w, BOOL, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::*;

use super::{client_of_exe, is_qq_notification, Client};

const FLASH: usize = 0x8006; // HSHELL_FLASH
const ACTIVATED: usize = 4; // HSHELL_WINDOWACTIVATED
const RUDE_ACTIVATED: usize = 0x8004; // HSHELL_RUDEAPPACTIVATED
const SUBCLASS_ID: usize = 0x5742_4348;

static SHELLHOOK: AtomicU32 = AtomicU32::new(0);
static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);
static WECHAT_FLASH: AtomicBool = AtomicBool::new(false);
static QQ_ACCESS_REQUESTED: AtomicBool = AtomicBool::new(false);
static LISTENER: Mutex<isize> = Mutex::new(0);

/// 窗口属于哪个聊天程序（按进程的可执行文件名判断）
fn window_client(hwnd: HWND) -> Option<Client> {
    process_path(window_pid(hwnd)?).and_then(|path| client_of_exe(&path))
}

fn window_pid(hwnd: HWND) -> Option<u32> {
    if hwnd.0.is_null() {
        return None;
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    (pid != 0).then_some(pid)
}

fn process_path(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = [0u16; 1024];
        let mut size = buffer.len() as u32;
        let result = QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut size);
        let _ = CloseHandle(process);
        result.ok()?;
        Some(String::from_utf16_lossy(&buffer[..size as usize]))
    }
}

unsafe extern "system" fn subclass(hwnd: HWND, message: u32, wp: WPARAM, lp: LPARAM, _id: usize, _data: usize) -> LRESULT {
    let shell = SHELLHOOK.load(Ordering::Relaxed);
    if shell != 0 && message == shell {
        let target = HWND(lp.0 as *mut _);
        match wp.0 {
            FLASH if window_client(target) == Some(Client::Wechat) => WECHAT_FLASH.store(true, Ordering::Relaxed),
            ACTIVATED | RUDE_ACTIVATED if window_client(target) == Some(Client::Wechat) => WECHAT_FLASH.store(false, Ordering::Relaxed),
            _ => {}
        }
    }
    // 资源管理器重启后任务栏重建，Shell Hook 要重新注册
    let created = TASKBAR_CREATED.load(Ordering::Relaxed);
    if created != 0 && message == created {
        let _ = unsafe { RegisterShellHookWindow(hwnd) };
    }
    if message == WM_NCDESTROY {
        unsafe {
            let _ = DeregisterShellHookWindow(hwnd);
            let _ = RemoveWindowSubclass(hwnd, Some(subclass), SUBCLASS_ID);
        }
    }
    unsafe { DefSubclassProc(hwnd, message, wp, lp) }
}

/// 在主线程调用一次（Tauri 的事件循环会替这个隐藏窗口分发消息）。
pub fn start() -> Result<(), String> {
    let mut listener = LISTENER.lock().unwrap();
    if *listener != 0 {
        return Ok(());
    }
    unsafe {
        let shell = RegisterWindowMessageW(w!("SHELLHOOK"));
        if shell == 0 {
            return Err("无法注册任务栏事件".into());
        }
        let created = RegisterWindowMessageW(w!("TaskbarCreated"));
        let hwnd = CreateWindowExW(WS_EX_TOOLWINDOW, w!("STATIC"), w!("WorkbenchChatListener"), WS_POPUP, 0, 0, 0, 0, None, None, None, None)
            .map_err(|e| format!("无法创建监听窗口：{e}"))?;
        // 以管理员身份运行时，系统会拦下资源管理器发来的这两种消息，显式放行
        for allowed in [shell, created] {
            let _ = ChangeWindowMessageFilterEx(hwnd, allowed, MSGFLT_ALLOW, None);
        }
        SHELLHOOK.store(shell, Ordering::Relaxed);
        TASKBAR_CREATED.store(created, Ordering::Relaxed);
        if !SetWindowSubclass(hwnd, Some(subclass), SUBCLASS_ID, 0).as_bool() {
            let _ = DestroyWindow(hwnd);
            return Err("无法接入任务栏事件".into());
        }
        if !RegisterShellHookWindow(hwnd).as_bool() {
            let _ = DestroyWindow(hwnd);
            return Err("无法监听任务栏闪动".into());
        }
        *listener = hwnd.0 as isize;
    }
    Ok(())
}

/// 顶层窗口里属于聊天程序的：(程序, 窗口, 是不是用户看得到的主窗口)
fn client_windows() -> Vec<(Client, HWND, bool)> {
    unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
        let found = unsafe { &mut *(data.0 as *mut Vec<(Client, HWND, bool)>) };
        if let Some(client) = window_client(hwnd) {
            found.push((client, hwnd, unsafe { main_frame(hwnd) }));
        }
        true.into()
    }
    let mut found: Vec<(Client, HWND, bool)> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&mut found as *mut _ as isize));
    }
    found
}

/// 看得见、没有所有者、不是工具窗口、有标题栏样式的顶层窗口，才算能切过去的主窗口
/// （微信、QQ 都有一堆隐藏的辅助窗口，不能把它们显示出来）
unsafe fn main_frame(hwnd: HWND) -> bool {
    unsafe {
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        IsWindowVisible(hwnd).as_bool() && GetWindow(hwnd, GW_OWNER).is_err() && ex & WS_EX_TOOLWINDOW.0 == 0
    }
}

/// QQ 通知条数；没有权限、读失败时返回 None
fn qq_toast_count() -> Option<u32> {
    use windows::UI::Notifications::Management::{UserNotificationListener, UserNotificationListenerAccessStatus};
    use windows::UI::Notifications::NotificationKinds;
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
    // 读通知的线程要进 WinRT 的多线程套间；同一线程重复初始化会返回“已初始化”，不影响
    let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
    let listener = UserNotificationListener::Current().ok()?;
    if listener.GetAccessStatus().ok()? != UserNotificationListenerAccessStatus::Allowed {
        return None;
    }
    let items = listener.GetNotificationsAsync(NotificationKinds::Toast).ok()?.join().ok()?;
    let mut count = 0;
    for index in 0..items.Size().ok()? {
        let Ok(notification) = items.GetAt(index) else { continue };
        let info = notification.AppInfo().ok();
        let id = info.as_ref().and_then(|app| app.AppUserModelId().ok()).map(|id| id.to_string()).unwrap_or_default();
        let name = info.and_then(|app| app.DisplayInfo().ok()).and_then(|display| display.DisplayName().ok()).map(|name| name.to_string()).unwrap_or_default();
        if is_qq_notification(&id, &name) {
            count += 1;
        }
    }
    Some(count)
}

/// 申请读取通知的权限。必须在界面线程调用（会弹出系统询问），只问一次。
pub fn request_qq_access() {
    use windows::UI::Notifications::Management::UserNotificationListener;
    if QQ_ACCESS_REQUESTED.swap(true, Ordering::Relaxed) {
        return;
    }
    if let Ok(listener) = UserNotificationListener::Current() {
        let _ = listener.RequestAccessAsync();
    }
}

/// 读一次两个程序的状态：(程序, 在不在运行, 角标文字)。返回第二项表示要不要去申请 QQ 通知权限。
pub fn read() -> (Vec<(Client, bool, String)>, bool) {
    let windows = client_windows();
    let running = |client| windows.iter().any(|(c, _, _)| *c == client);
    // 微信已经在前台：你正在看，提醒作废
    if unsafe { window_client(GetForegroundWindow()) } == Some(Client::Wechat) {
        WECHAT_FLASH.store(false, Ordering::Relaxed);
    }
    if !running(Client::Wechat) {
        WECHAT_FLASH.store(false, Ordering::Relaxed);
    }
    let wechat = if WECHAT_FLASH.load(Ordering::Relaxed) { "•".to_string() } else { String::new() };
    let qq_running = running(Client::Qq);
    let qq = if qq_running { qq_toast_count().filter(|count| *count > 0).map(|count| count.to_string()).unwrap_or_default() } else { String::new() };
    let need_access = qq_running && !QQ_ACCESS_REQUESTED.load(Ordering::Relaxed);
    (vec![(Client::Wechat, running(Client::Wechat), wechat), (Client::Qq, qq_running, qq)], need_access)
}

/// 把微信或 QQ 切到前台：先找它看得见的主窗口；缩在托盘里时再启动一次它的程序
/// （微信、QQ 都是单实例，再启动一次会把已有窗口叫出来）。
pub fn activate(client: Client) -> Result<(), String> {
    let windows = client_windows();
    if client == Client::Wechat {
        WECHAT_FLASH.store(false, Ordering::Relaxed);
    }
    if let Some((_, hwnd, _)) = windows.iter().find(|(c, _, main)| *c == client && *main) {
        unsafe {
            if IsIconic(*hwnd).as_bool() {
                let _ = ShowWindow(*hwnd, SW_RESTORE);
            }
            if SetForegroundWindow(*hwnd).as_bool() {
                return Ok(());
            }
        }
    }
    let path = windows.iter().filter(|(c, _, _)| *c == client).find_map(|(_, hwnd, _)| window_pid(*hwnd).and_then(process_path));
    match path {
        Some(path) => {
            let mut command = std::process::Command::new(path);
            crate::hidden(&mut command);
            command.spawn().map(|_| ()).map_err(|e| format!("无法打开：{e}"))
        }
        None => Err("没有找到正在运行的程序，请从开始菜单打开".into()),
    }
}
