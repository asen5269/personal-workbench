//! 微信、QQ 未读：不读聊天内容，只看“有没有、有几条”。
//! Windows 的做法见 chat_windows.rs（任务栏闪动 + 系统通知）。
//!
//! macOS 上 App 设置的 Dock 角标会记在 LaunchServices 里（`StatusLabel`），
//! 用系统自带的 `lsappinfo` 就能读到，不需要“辅助功能”权限：
//! - 在运行且有角标：`"StatusLabel"={ "label"="3" }`
//! - 在运行没有角标：只有一行 `"LSASN"=…`
//! - 没在运行：什么都不输出
use tauri::WebviewWindow;

#[cfg(windows)]
#[path = "chat_windows.rs"]
mod platform;

/// Windows 上主线程启动时调用：开始监听任务栏闪动（微信）
#[cfg(windows)]
pub fn start() {
    if let Err(error) = platform::start() {
        eprintln!("无法监听微信提醒: {error}");
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq)]
enum Client {
    Wechat,
    Qq,
}

impl Client {
    #[cfg_attr(not(windows), allow(dead_code))]
    fn name(self) -> &'static str {
        match self {
            Client::Wechat => "wechat",
            Client::Qq => "qq",
        }
    }
}

/// 进程的可执行文件属于哪个聊天程序（微信 4 叫 Weixin.exe，老版本叫 WeChat.exe）
#[cfg_attr(not(windows), allow(dead_code))]
fn client_of_exe(path: &str) -> Option<Client> {
    let name = path.rsplit(['\\', '/']).next()?;
    if name.eq_ignore_ascii_case("Weixin.exe") || name.eq_ignore_ascii_case("WeChat.exe") {
        Some(Client::Wechat)
    } else if name.eq_ignore_ascii_case("QQ.exe") {
        Some(Client::Qq)
    } else {
        None
    }
}

/// Windows 通知是不是 QQ 发的：看应用标识，没有时看显示名
#[cfg_attr(not(windows), allow(dead_code))]
fn is_qq_notification(app_id: &str, display_name: &str) -> bool {
    let id = app_id.trim();
    if !id.is_empty() {
        return id.eq_ignore_ascii_case("QQ") || id.to_ascii_lowercase().ends_with("\\qq.exe") || id.eq_ignore_ascii_case("Tencent.QQ");
    }
    display_name.trim() == "QQ"
}

/// (岛上用的名字, macOS bundle id)
const APPS: [(&str, &str); 2] = [("wechat", "com.tencent.xinWeChat"), ("qq", "com.tencent.qq")];
const MAX_LABEL: usize = 8;

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct ChatBadge {
    app: &'static str,
    running: bool,
    /// 角标文字：通常是数字，也可能是 “99+” 或 “•”；空表示没有未读
    label: String,
}

fn parse_status(output: &str) -> (bool, String) {
    let running = output.contains("LSASN");
    let label = output
        .split("\"label\"=\"")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .unwrap_or("")
        .trim()
        .chars()
        .take(MAX_LABEL)
        .collect();
    (running, label)
}

#[cfg(target_os = "macos")]
fn read_badges() -> Vec<ChatBadge> {
    APPS.iter()
        .map(|(app, bundle)| {
            let output = std::process::Command::new("/usr/bin/lsappinfo")
                .args(["info", "-long", "-only", "StatusLabel", "-app", bundle])
                .output();
            let (running, label) = match output {
                Ok(output) => parse_status(&String::from_utf8_lossy(&output.stdout)),
                Err(_) => (false, String::new()),
            };
            ChatBadge { app, running, label }
        })
        .collect()
}

#[cfg(windows)]
fn read_badges() -> Vec<ChatBadge> {
    platform::read()
        .0
        .into_iter()
        .map(|(client, running, label)| ChatBadge { app: client.name(), running, label: label.chars().take(MAX_LABEL).collect() })
        .collect()
}

#[cfg(not(any(target_os = "macos", windows)))]
fn read_badges() -> Vec<ChatBadge> {
    Vec::new()
}

/// 主窗口每隔几秒问一次。启动 lsappinfo 要几十毫秒，放到后台线程里跑，不卡界面。
#[tauri::command]
pub async fn chat_unread(window: WebviewWindow) -> Result<Vec<ChatBadge>, String> {
    if window.label() != "main" {
        return Err("窗口不匹配".into());
    }
    let badges = tauri::async_runtime::spawn_blocking(read_badges).await.map_err(|e| e.to_string())?;
    // Windows：QQ 在运行就申请一次读取通知的权限（系统会弹窗询问，必须在界面线程）
    #[cfg(windows)]
    if badges.iter().any(|badge| badge.app == "qq" && badge.running) {
        let _ = window.run_on_main_thread(platform::request_qq_access);
    }
    Ok(badges)
}

/// 把微信或 QQ 切到前台（没在运行就打开它）。只接受固定的两个名字，不能拿来打开别的程序。
#[tauri::command]
pub fn chat_activate(window: WebviewWindow, app: String) -> Result<(), String> {
    if window.label() != "main" {
        return Err("窗口不匹配".into());
    }
    let (_, bundle) = APPS.iter().find(|(name, _)| *name == app).ok_or("不支持的应用")?;
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open").args(["-b", bundle]).status().map_err(|e| e.to_string())?;
        if !status.success() {
            return Err("没有找到这个应用".into());
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        let _ = bundle;
        let client = if app == "qq" { Client::Qq } else { Client::Wechat };
        platform::activate(client)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = bundle;
        Err("当前系统暂不支持".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lsappinfo_output() {
        // 实测输出（有角标 / 没角标 / 没运行）
        assert_eq!(parse_status("\"LSASN\"=ASN:0x0-0xc29c29:\n\"StatusLabel\"={ \"label\"=\"3\" }\n"), (true, "3".into()));
        assert_eq!(parse_status("\"LSASN\"=ASN:0x0-0x1e61e6:\n"), (true, String::new()));
        assert_eq!(parse_status(""), (false, String::new()));
        assert_eq!(parse_status("\"LSASN\"=x\n\"StatusLabel\"={ \"label\"=\"99+\" }"), (true, "99+".into()));
        // 太长的角标截断
        assert_eq!(parse_status("\"LSASN\"=x\n\"StatusLabel\"={ \"label\"=\"0123456789abc\" }").1, "01234567");
    }

    #[test]
    fn recognizes_chat_programs_by_exe_name() {
        assert_eq!(client_of_exe(r"C:\Program Files\Tencent\Weixin\Weixin.exe"), Some(Client::Wechat));
        assert_eq!(client_of_exe(r"D:\WeChat\WECHAT.EXE"), Some(Client::Wechat));
        assert_eq!(client_of_exe(r"C:\Program Files\Tencent\QQNT\QQ.exe"), Some(Client::Qq));
        // 名字里带微信、QQ 的其他程序不算
        for other in [r"C:\x\WeChatOCR.exe", r"C:\x\WeChatAppEx.exe", r"C:\x\QQMusic.exe", r"C:\x\WXWork.exe", ""] {
            assert_eq!(client_of_exe(other), None, "{other}");
        }
    }

    #[test]
    fn recognizes_qq_notifications() {
        assert!(is_qq_notification("QQ", ""));
        assert!(is_qq_notification(" qq ", ""));
        assert!(is_qq_notification(r"C:\Program Files\Tencent\QQNT\QQ.exe", ""));
        assert!(is_qq_notification("", "QQ"));
        assert!(!is_qq_notification("QQMusic", "QQ音乐"));
        assert!(!is_qq_notification("Tencent.WeChat", "微信"));
        assert!(!is_qq_notification("", "QQ音乐"));
    }
}
