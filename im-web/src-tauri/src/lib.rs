use std::fs;
use std::path::{Path, PathBuf};
use tauri::{
    ipc::{InvokeBody, Request},
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

const TRAY_ID: &str = "pulseim-tray";
const KEYRING_SERVICE: &str = "com.pulseim.desktop";

/// Windows WebView2 全局统一启动参数（裁剪多余 Edge 后台特性降低常驻内存，保留硬件加速与 SmartScreen）
#[cfg(target_os = "windows")]
const WINDOWS_WEBVIEW_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msEdgeSidebarV2,Translate,OptimizationHints --disable-background-networking --disable-component-update --disable-sync";

#[cfg(target_os = "windows")]
fn is_pulseim_trusted_origin(origin_key: &str) -> bool {
    let lower = origin_key.to_ascii_lowercase();
    lower.starts_with("http://tauri.localhost")
        || lower.starts_with("https://tauri.localhost")
        || lower.starts_with("tauri://localhost")
        || lower.starts_with("http://localhost:5173")
        || lower.starts_with("http://127.0.0.1:5173")
}

/// 启动前仅针对 PulseIM 自身来源自愈 Windows WebView2 中误点「拒绝」的摄像头/麦克风权限（2 -> 1），采用原子替换写入
#[cfg(target_os = "windows")]
fn heal_windows_webview2_media_permissions() {
    let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") else {
        return;
    };
    let pref_path = PathBuf::from(local_app_data)
        .join(KEYRING_SERVICE)
        .join("EBWebView")
        .join("Default")
        .join("Preferences");
    let Ok(raw) = fs::read_to_string(&pref_path) else {
        return;
    };
    let Ok(mut root) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return;
    };
    let mut changed = false;
    if let Some(exceptions) = root
        .get_mut("profile")
        .and_then(|v| v.get_mut("content_settings"))
        .and_then(|v| v.get_mut("exceptions"))
        .and_then(|v| v.as_object_mut())
    {
        for key in ["media_stream_camera", "media_stream_mic"] {
            if let Some(origins) = exceptions.get_mut(key).and_then(|v| v.as_object_mut()) {
                for (origin_key, entry) in origins.iter_mut() {
                    if !is_pulseim_trusted_origin(origin_key) {
                        continue;
                    }
                    if let Some(obj) = entry.as_object_mut() {
                        if obj.get("setting").and_then(|v| v.as_i64()) == Some(2) {
                            obj.insert("setting".to_string(), serde_json::json!(1));
                            changed = true;
                        }
                    }
                }
            }
        }
    }
    if changed {
        if let Ok(updated) = serde_json::to_string(&root) {
            let tmp_path = pref_path.with_extension("tmp");
            if fs::write(&tmp_path, updated).is_ok() {
                let _ = fs::rename(&tmp_path, &pref_path);
            }
        }
    }
}

fn reveal_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn sync_unread_badge(window: WebviewWindow, app: AppHandle, count: u32) {
    let title = if count > 0 {
        format!("({count}) 脉信 PulseIM")
    } else {
        "脉信 PulseIM".to_string()
    };
    let _ = window.set_title(&title);

    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let tooltip = if count > 0 {
            format!("脉信 PulseIM · {count} 条未读消息")
        } else {
            "脉信 PulseIM".to_string()
        };
        let _ = tray.set_tooltip(Some(&tooltip));
    }

    #[cfg(not(target_os = "windows"))]
    {
        let badge = if count > 0 { Some(count as i64) } else { None };
        let _ = window.set_badge_count(badge);
    }
}

fn validate_secure_secret_key(key: &str) -> Result<(), String> {
    if key == "im_refresh_token" || key.starts_with("pulseim_e2ee_kp_v1_") {
        Ok(())
    } else {
        Err("不允许访问未在白名单中的安全密钥键名".to_string())
    }
}

/// 将敏感凭证（Refresh Token / E2EE 私钥）写入操作系统原生密钥链
/// Windows Credential Manager / macOS Keychain / Linux Secret Service
#[tauri::command]
fn store_secure_secret(key: String, value: String) -> Result<(), String> {
    validate_secure_secret_key(&key)?;
    let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(|e| e.to_string())?;
    entry.set_password(&value).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_secure_secret(key: String) -> Result<Option<String>, String> {
    validate_secure_secret_key(&key)?;
    let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn delete_secure_secret(key: String) -> Result<(), String> {
    validate_secure_secret_key(&key)?;
    let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// 打开或聚焦指定会话的独立无边框系统小窗（微信式多会话窗口）
/// 必须使用 `async fn`：Tauri 2 在 Windows WebView2 下同步命令运行于主 UI 线程，
/// 直接调用 `WebviewWindowBuilder::build()` 会造成主线程消息循环死锁。
#[tauri::command]
async fn open_chat_popout(
    app: AppHandle,
    conv_id: String,
    title: String,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), String> {
    let safe_id: String = conv_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    if safe_id.is_empty() {
        return Err("非法的会话 ID".to_string());
    }
    let label = format!("popout-{safe_id}");

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let url = WebviewUrl::App(format!("index.html?popout={safe_id}").into());
    let mut builder = WebviewWindowBuilder::new(&app, &label, url)
        .title(if title.trim().is_empty() {
            "脉信独立会话".to_string()
        } else {
            title
        })
        .inner_size(456.0, 560.0)
        .min_inner_size(360.0, 420.0)
        .resizable(true)
        .decorations(false)
        .shadow(true)
        .disable_drag_drop_handler();

    #[cfg(target_os = "windows")]
    {
        builder = builder.additional_browser_args(WINDOWS_WEBVIEW_ARGS);
    }

    if let (Some(px), Some(py)) = (x, y) {
        builder = builder.position(px.max(20.0), py.max(20.0));
    } else {
        builder = builder.center();
    }

    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

/// 打开或聚焦微信式独立音视频通话系统窗口（默认 360×540 竖版停靠主窗右侧，可自由拖出、最大化与全屏）
/// 同样必须为 `async fn`，避免 Windows WebView2 主线程死锁。
#[tauri::command]
async fn open_rtc_call_window(
    app: AppHandle,
    title: String,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    let label = "rtc-call";
    if let Some(existing) = app.get_webview_window(label) {
        if !title.trim().is_empty() {
            let _ = existing.set_title(&title);
        }
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let w = width.unwrap_or(360.0).clamp(320.0, 1600.0);
    let h = height.unwrap_or(540.0).clamp(440.0, 1080.0);
    let url = WebviewUrl::App("index.html?rtc=1".into());
    let mut builder = WebviewWindowBuilder::new(&app, label, url)
        .title(if title.trim().is_empty() {
            "脉信通话".to_string()
        } else {
            title
        })
        .inner_size(w, h)
        .min_inner_size(320.0, 440.0)
        .resizable(true)
        .decorations(false)
        .shadow(true);

    #[cfg(target_os = "windows")]
    {
        builder = builder.additional_browser_args(WINDOWS_WEBVIEW_ARGS);
    }

    // 优先紧贴主聊天窗口右侧弹出（微信式体验）；右侧空间不足时自动退回主窗左侧或屏幕右上角
    let docked_pos: Option<(f64, f64)> = app.get_webview_window("main").and_then(|main_win| {
        let scale = main_win.scale_factor().ok().filter(|s| *s > 0.0).unwrap_or(1.0);
        let pos = main_win.outer_position().ok()?;
        let size = main_win.outer_size().ok()?;
        let main_x = pos.x as f64 / scale;
        let main_y = pos.y as f64 / scale;
        let main_w = size.width as f64 / scale;

        if let Ok(Some(mon)) = main_win.current_monitor() {
            let mon_x = mon.position().x as f64 / scale;
            let mon_y = mon.position().y as f64 / scale;
            let mon_w = mon.size().width as f64 / scale;
            let mon_h = mon.size().height as f64 / scale;
            let gap = 14.0;

            let right_x = main_x + main_w + gap;
            let left_x = main_x - w - gap;
            let chosen_x = if right_x + w <= mon_x + mon_w - 12.0 {
                right_x
            } else if left_x >= mon_x + 12.0 {
                left_x
            } else {
                (mon_x + mon_w - w - 24.0).max(mon_x + 12.0)
            };
            let max_y = (mon_y + mon_h - h - 48.0).max(mon_y + 16.0);
            let chosen_y = main_y.clamp(mon_y + 16.0, max_y);
            Some((chosen_x, chosen_y))
        } else {
            Some(((main_x + main_w + 14.0).max(20.0), main_y.max(20.0)))
        }
    });

    if let Some((px, py)) = docked_pos {
        builder = builder.position(px, py);
    } else {
        builder = builder.center();
    }

    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

/// 读取最近滚动日志尾部内容用于「导出诊断日志」
#[tauri::command]
fn collect_diagnostic_logs(app: AppHandle) -> Result<String, String> {
    let log_dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    if !log_dir.exists() {
        return Ok(String::new());
    }
    let mut files: Vec<_> = fs::read_dir(&log_dir)
        .map_err(|e| e.to_string())?
        .filter_map(|res| res.ok())
        .map(|entry| entry.path())
        .filter(|path| path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("log"))
        .collect();

    files.sort_by_key(|p| {
        fs::metadata(p)
            .and_then(|m| m.modified())
            .ok()
    });
    files.reverse();

    let mut out = String::new();
    const MAX_CHARS: usize = 32_000;
    for path in files.into_iter().take(2) {
        if let Ok(bytes) = fs::read(&path) {
            let text = String::from_utf8_lossy(&bytes);
            let tail: String = if text.chars().count() > MAX_CHARS {
                let skip = text.chars().count() - MAX_CHARS;
                text.chars().skip(skip).collect()
            } else {
                text.into_owned()
            };
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                out.push_str(&format!("--- {name} ---\n"));
            }
            out.push_str(&tail);
            out.push('\n');
        }
    }
    Ok(out)
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

const MAX_DIRECT_DOWNLOAD_BYTES: usize = 100 * 1024 * 1024;

fn is_windows_reserved_stem(stem: &str) -> bool {
    let upper = stem.trim().to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    )
}

fn sanitize_download_filename(raw: &str) -> String {
    let trimmed = raw.trim();
    let base = trimmed
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("download")
        .trim();
    let cleaned: String = base
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .take(180)
        .collect();
    let cleaned = cleaned.trim_matches(['.', ' ']).to_string();
    if cleaned.is_empty() {
        return "download".to_string();
    }
    let stem = Path::new(&cleaned)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&cleaned);
    if is_windows_reserved_stem(stem) {
        format!("file_{cleaned}")
    } else {
        cleaned
    }
}

fn pick_unique_download_path(dir: &Path, file_name: &str) -> PathBuf {
    let initial = dir.join(file_name);
    if !initial.exists() {
        return initial;
    }
    let path_obj = Path::new(file_name);
    let stem = path_obj
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(file_name);
    let ext = path_obj.extension().and_then(|e| e.to_str());
    for idx in 1..=9999 {
        let candidate_name = match ext {
            Some(e) if !e.is_empty() => format!("{stem} ({idx}).{e}"),
            _ => format!("{stem} ({idx})"),
        };
        let candidate = dir.join(candidate_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}_{}", std::process::id()))
}

/// 直接将拉取到的文件二进制保存到系统「下载」目录（避免跳转外部浏览器下载，并写入 Mark-of-the-Web 保留 SmartScreen 保护）
#[tauri::command]
fn save_file_to_downloads(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let bytes = match request.body() {
        InvokeBody::Raw(data) => data,
        _ => return Err("无效的文件二进制数据".to_string()),
    };
    if bytes.len() > MAX_DIRECT_DOWNLOAD_BYTES {
        return Err("文件超过桌面直存 100MB 上限".to_string());
    }
    let raw_name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode_utf8)
        .unwrap_or_else(|| "download".to_string());
    let safe_name = sanitize_download_filename(&raw_name);

    let download_dir = app
        .path()
        .download_dir()
        .map_err(|e| format!("无法定位系统下载目录: {e}"))?;
    fs::create_dir_all(&download_dir).map_err(|e| format!("创建下载目录失败: {e}"))?;

    let dest = pick_unique_download_path(&download_dir, &safe_name);
    fs::write(&dest, bytes).map_err(|e| format!("写入本地文件失败: {e}"))?;

    // Windows 写入 NTFS Zone.Identifier ADS（Mark of the Web），防止下载的附件绕过 SmartScreen 与 Office 受保护视图
    #[cfg(target_os = "windows")]
    {
        let ads_path = format!("{}:Zone.Identifier", dest.to_string_lossy());
        let _ = fs::write(ads_path, "[ZoneTransfer]\r\nZoneId=3\r\n");
    }

    Ok(dest.to_string_lossy().into_owned())
}

/// 主动销毁独立通话窗（在前端完成 HANGUP/REJECT 信令与媒体轨清理后调用，避免触发 CloseRequested 循环）
#[tauri::command]
fn force_close_rtc_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("rtc-call") {
        let _ = app.emit("pulseim:rtc-window-closed", true);
        let _ = window.destroy();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    heal_windows_webview2_media_permissions();

    let mut builder = tauri::Builder::default().plugin(
        tauri_plugin_log::Builder::new()
            .level(log::LevelFilter::Info)
            .max_file_size(2_000_000)
            .rotation_strategy(RotationStrategy::KeepSome(3))
            .targets([
                Target::new(TargetKind::Stdout),
                Target::new(TargetKind::LogDir {
                    file_name: Some("pulseim".to_string()),
                }),
            ])
            .build(),
    );

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                reveal_main_window(app);
            }))
            .plugin(tauri_plugin_updater::Builder::new().build());
    }

    builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            sync_unread_badge,
            store_secure_secret,
            read_secure_secret,
            delete_secure_secret,
            collect_diagnostic_logs,
            save_file_to_downloads,
            open_chat_popout,
            open_rtc_call_window,
            force_close_rtc_window
        ])
        .setup(|app| {
            log::info!("PulseIM v{} desktop runtime initialized", env!("CARGO_PKG_VERSION"));

            let show_item = MenuItem::with_id(app, "show", "打开脉信主界面", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出脉信", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .menu(&menu)
                .tooltip("脉信 PulseIM")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => reveal_main_window(app),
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
                        reveal_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    // 主窗口关闭按钮隐藏至系统托盘常驻，并通知前端裁剪非活跃会话内存缓存
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.app_handle().emit("pulseim:window-hidden", true);
                } else if window.label() == "rtc-call" {
                    // 拦截 Alt+F4 / 系统关闭按钮：先通知通话窗发 HANGUP/REJECT 挂断并释放媒体设备，再由 force_close_rtc_window 销毁窗口
                    api.prevent_close();
                    let _ = window.app_handle().emit("pulseim:rtc-request-close", true);
                } else {
                    // 独立会话子窗允许正常关闭销毁，并通知主窗更新「独立窗」标记
                    let _ = window.app_handle().emit("pulseim:popout-closed", window.label().to_string());
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running PulseIM desktop application");
}
