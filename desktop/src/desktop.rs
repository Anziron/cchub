use std::io::ErrorKind;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};

use cchub_client::Alert;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;

use crate::Hub;

const MAIN: &str = "main";
/// 只在回环上占用，用来保证单实例；连接它等于请求已有实例打开窗口。
const INSTANCE_ADDR: &str = "127.0.0.1:47878";

/// 标题是会话名，正文是要你做的事（见 `cchub_client::Alert`）。
pub(crate) fn notify(app: &AppHandle, alert: &Alert) {
    // 窗口在前台时界面上已经能看到，不再打扰。
    let focused = app
        .get_webview_window(MAIN)
        .and_then(|window| window.is_focused().ok())
        .unwrap_or(false);
    if focused {
        return;
    }
    let _ = app
        .notification()
        .builder()
        .title(&alert.title)
        .body(&alert.body)
        .show();
}

/// 弹出系统的文件夹选择框选缓存位置，从现在的位置开始浏览；取消时为空。要在阻塞线程里调用。
pub(crate) fn pick_folder(app: &AppHandle, current: &Path) -> Option<PathBuf> {
    let mut dialog = app.dialog().file().set_title("选择缓存位置");
    if current.is_dir() {
        dialog = dialog.set_directory(current);
    }
    if let Some(window) = app.get_webview_window(MAIN) {
        dialog = dialog.set_parent(&window);
    }
    dialog.blocking_pick_folder()?.into_path().ok()
}

/// 主窗口（连同 WebView）是否还在。关到托盘时窗口被销毁，这时不必再给界面发事件。
pub(crate) fn ui_alive(app: &AppHandle) -> bool {
    app.get_webview_window(MAIN).is_some()
}

/// 窗口关掉时 WebView 已销毁，要重新创建。
fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::default())
        .title("CcHub")
        .inner_size(1100.0, 720.0)
        .min_inner_size(720.0, 480.0)
        .decorations(false)
        .build();
}

/// 只放行 http(s)，其他协议（file:、自定义协议）可能被拿来启动本机程序。
fn is_web_url(url: &str) -> bool {
    let lower = url.trim_start().to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://"))
        && !url.chars().any(|c| c.is_control())
}

/// 用系统默认浏览器打开网页链接。不用插件：只需要这一个功能。
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !is_web_url(&url) {
        return Err("只能打开 http / https 链接".into());
    }
    #[cfg(target_os = "windows")]
    let mut command = {
        // 不经过 cmd：`start` 会把网址里的 & 当成命令分隔符。
        let mut command = std::process::Command::new("rundll32");
        command.args(["url.dll,FileProtocolHandler", &url]);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("open");
        command.arg(&url);
        command
    };
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut command = {
        let mut command = std::process::Command::new("xdg-open");
        command.arg(&url);
        command
    };
    command.spawn().map(drop).map_err(|e| e.to_string())
}

/// 窗口置顶。窗口关到托盘再打开是新窗口，由界面启动时按保存的选择再设一次。
#[tauri::command]
fn set_on_top(app: AppHandle, on: bool) -> Result<(), String> {
    let window = app.get_webview_window(MAIN).ok_or("窗口不存在")?;
    window.set_always_on_top(on).map_err(|e| e.to_string())
}

/// 第二个实例会多一条连接和一份通知，所以只唤起已有实例的窗口后退出。
fn listen_for_reopen(app: &AppHandle, listener: TcpListener) {
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if stream.is_ok() {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || show_main(&handle));
            }
        }
    });
}

pub(crate) fn run() {
    let instance = match TcpListener::bind(INSTANCE_ADDR) {
        Ok(listener) => Some(listener),
        Err(e) if e.kind() == ErrorKind::AddrInUse => {
            let _ = TcpStream::connect(INSTANCE_ADDR);
            return;
        }
        // 端口不可用不应妨碍启动，只是失去单实例保护。
        Err(_) => None,
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Hub::default())
        .invoke_handler(tauri::generate_handler![
            crate::hub_connect,
            crate::hub_send,
            crate::hub_cache,
            open_url,
            set_on_top
        ])
        .setup(move |app| {
            if let Some(listener) = instance {
                listen_for_reopen(app.handle(), listener);
            }
            let open = MenuItem::with_id(app, "open", "打开 CcHub", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::new()
                .tooltip("CcHub")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build cchub desktop")
        .run(|_, event| {
            // 关掉窗口只释放 WebView，进程留在托盘维持连接和通知；只有菜单里的退出才结束。
            if let RunEvent::ExitRequested {
                api, code: None, ..
            } = event
            {
                api.prevent_exit();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::is_web_url;

    #[test]
    fn only_http_links_can_be_opened() {
        assert!(is_web_url("https://example.com/a?b=1&c=2"));
        assert!(is_web_url("HTTP://example.com"));
        assert!(!is_web_url("file:///C:/Windows/System32/calc.exe"));
        assert!(!is_web_url("javascript:alert(1)"));
        assert!(!is_web_url("ms-settings:"));
        assert!(!is_web_url("https://example.com/\nx"));
    }
}
