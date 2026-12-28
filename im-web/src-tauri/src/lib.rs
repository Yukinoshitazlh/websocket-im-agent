use serde::Serialize;
use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::hash::{BuildHasher, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{
    ipc::{InvokeBody, Request},
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind};

const TRAY_ID: &str = "pulseim-tray";
const KEYRING_SERVICE: &str = "com.pulseim.desktop";
const MAX_DIRECT_DOWNLOAD_BYTES: usize = 100 * 1024 * 1024;
const MAX_CONCURRENT_DOWNLOADS: usize = 16;
const DOWNLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const RTC_CLOSE_FALLBACK_TIMEOUT: Duration = Duration::from_millis(1200);
const TRAY_QUIT_RTC_WAIT_TICKS: usize = 24;
const TRAY_QUIT_WS_FLUSH_GRACE: Duration = Duration::from_millis(220);

static DOWNLOAD_SEQ: AtomicU64 = AtomicU64::new(1);
static WINDOW_INSTANCE_EPOCH: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Serialize)]
struct RtcWindowEventPayload {
    epoch: u64,
}

#[derive(Clone, Serialize)]
struct PopoutWindowEventPayload {
    label: String,
    epoch: u64,
}

#[derive(Default)]
struct WindowLifecycleState {
    create_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    active_epochs: Mutex<HashMap<String, u64>>,
}

impl WindowLifecycleState {
    fn lock_for_label(&self, label: &str) -> Result<Arc<Mutex<()>>, String> {
        let mut locks = self
            .create_locks
            .lock()
            .map_err(|_| "窗口创建锁状态异常".to_string())?;
        Ok(Arc::clone(
            locks
                .entry(label.to_string())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        ))
    }

    fn register_instance(&self, label: &str) -> u64 {
        let epoch = WINDOW_INSTANCE_EPOCH.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut epochs) = self.active_epochs.lock() {
            epochs.insert(label.to_string(), epoch);
        }
        epoch
    }

    fn is_current_epoch(&self, label: &str, epoch: u64) -> bool {
        self.active_epochs
            .lock()
            .ok()
            .and_then(|epochs| epochs.get(label).copied())
            == Some(epoch)
    }

    fn clear_if_current(&self, label: &str, epoch: u64) {
        if let Ok(mut epochs) = self.active_epochs.lock() {
            if epochs.get(label).copied() == Some(epoch) {
                epochs.remove(label);
            }
        }
        if let Ok(mut locks) = self.create_locks.lock() {
            if let Some(lock_arc) = locks.get(label) {
                if Arc::strong_count(lock_arc) == 1 {
                    locks.remove(label);
                }
            }
        }
    }
}

struct ActiveDownload {
    part_path: PathBuf,
    file: Option<fs::File>,
    written: usize,
    safe_name: String,
    download_dir: PathBuf,
    last_activity: Instant,
    aborted: bool,
}

impl ActiveDownload {
    fn cleanup_temp_file(&mut self) {
        self.aborted = true;
        self.file.take();
        let _ = fs::remove_file(&self.part_path);
    }
}

struct DownloadEntry {
    owner_label: String,
    active: Arc<Mutex<ActiveDownload>>,
}

#[derive(Default)]
struct DownloadState {
    inner: Mutex<HashMap<String, DownloadEntry>>,
}

fn generate_download_id() -> String {
    let mut h1 = RandomState::new().build_hasher();
    let mut h2 = RandomState::new().build_hasher();
    let seq = DOWNLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let nanos: u128 = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    h1.write_u64(seq);
    h1.write_u32(pid);
    h1.write_u128(nanos);
    let part1 = h1.finish();
    h2.write_u64(part1);
    h2.write_u128(nanos.rotate_left(17));
    let part2 = h2.finish();
    format!("dl-{part1:016x}{part2:016x}")
}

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

/// 启动前仅针对 PulseIM 自身来源自愈 Windows WebView2 中误点「拒绝」的摄像头/麦克风权限（2 -> 1），采用原子替换写入。
/// 通过插件初始化顺序严格安排在 tauri-plugin-single-instance 之后、主窗创建之前执行，避免二次启动进程并发覆写运行中实例的 Preferences。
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
            let tmp_path = pref_path.with_extension(format!("tmp.{}", std::process::id()));
            if fs::write(&tmp_path, updated).is_ok() {
                if fs::rename(&tmp_path, &pref_path).is_err() {
                    let _ = fs::remove_file(&tmp_path);
                }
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
    if window.label() != "main" {
        return;
    }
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

fn validate_secure_secret_access(window_label: &str, key: &str) -> Result<(), String> {
    if key == "im_refresh_token" {
        if window_label == "main" {
            return Ok(());
        }
        return Err("仅主窗口允许访问刷新令牌密钥".to_string());
    }
    if let Some(suffix) = key.strip_prefix("pulseim_e2ee_kp_v1_") {
        let valid_window = window_label == "main" || window_label.starts_with("popout-");
        if !valid_window {
            return Err("当前窗口无权访问端到端加密私钥".to_string());
        }
        if !suffix.is_empty()
            && suffix.len() <= 64
            && suffix
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Ok(());
        }
    }
    Err("不允许访问未在白名单中的安全密钥键名".to_string())
}

/// 将敏感凭证（Refresh Token / E2EE 私钥）写入操作系统原生密钥链
/// 使用 async + spawn_blocking 避免阻塞主 UI 线程，并按窗口最小权限隔离
#[tauri::command]
async fn store_secure_secret(
    window: WebviewWindow,
    key: String,
    value: String,
) -> Result<(), String> {
    validate_secure_secret_access(window.label(), &key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(|e| e.to_string())?;
        entry.set_password(&value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_secure_secret(window: WebviewWindow, key: String) -> Result<Option<String>, String> {
    validate_secure_secret_access(window.label(), &key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(|e| e.to_string())?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_secure_secret(window: WebviewWindow, key: String) -> Result<(), String> {
    validate_secure_secret_access(window.label(), &key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring::Entry::new(KEYRING_SERVICE, &key).map_err(|e| e.to_string())?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 按多显示器真实逻辑边界约束小窗坐标（保留主屏左侧/上方副屏的合法负坐标，同时避免窗口跑出可见区域）
fn clamp_popout_position(app: &AppHandle, px: f64, py: f64, win_w: f64, win_h: f64) -> (f64, f64) {
    let monitors = app
        .get_webview_window("main")
        .and_then(|w| w.available_monitors().ok())
        .unwrap_or_default();
    if monitors.is_empty() {
        return (px, py);
    }

    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;

    for mon in &monitors {
        let scale = if mon.scale_factor() > 0.0 {
            mon.scale_factor()
        } else {
            1.0
        };
        let mx = mon.position().x as f64 / scale;
        let my = mon.position().y as f64 / scale;
        let mw = mon.size().width as f64 / scale;
        let mh = mon.size().height as f64 / scale;

        min_x = min_x.min(mx);
        min_y = min_y.min(my);
        max_x = max_x.max(mx + mw);
        max_y = max_y.max(my + mh);

        if px >= mx && px <= mx + mw && py >= my && py <= my + mh {
            let clamped_x = px.clamp(mx + 8.0, (mx + mw - win_w - 8.0).max(mx + 8.0));
            let clamped_y = py.clamp(my + 8.0, (my + mh - win_h.min(180.0) - 8.0).max(my + 8.0));
            return (clamped_x, clamped_y);
        }
    }

    let clamped_x = px.clamp(min_x + 8.0, (max_x - win_w - 8.0).max(min_x + 8.0));
    let clamped_y = py.clamp(min_y + 8.0, (max_y - 140.0).max(min_y + 8.0));
    (clamped_x, clamped_y)
}

fn attach_popout_window_lifecycle(
    app: &AppHandle,
    window: &WebviewWindow,
    label: String,
    epoch: u64,
) {
    let app_handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            cleanup_downloads_for_window(&app_handle, &label);
            if let Some(state) = app_handle.try_state::<WindowLifecycleState>() {
                state.clear_if_current(&label, epoch);
            }
            let _ = app_handle.emit(
                "pulseim:popout-closed",
                PopoutWindowEventPayload {
                    label: label.clone(),
                    epoch,
                },
            );
        }
    });
}

fn attach_rtc_window_lifecycle(app: &AppHandle, window: &WebviewWindow, epoch: u64) {
    let app_handle = app.clone();
    let fallback_armed = Arc::new(AtomicBool::new(false));
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            // 拦截 Alt+F4 / 系统关闭按钮：先通知通话窗发 HANGUP/REJECT 挂断并释放媒体设备，再由 force_close_rtc_window 销毁窗口
            api.prevent_close();
            let _ = app_handle.emit("pulseim:rtc-request-close", true);
            // 1.2s Rust 侧兜底超时：防止渲染进程卡死或未挂载监听导致僵尸窗无法关闭（仅针对当前 epoch 实例）
            if !fallback_armed.swap(true, Ordering::SeqCst) {
                let handle = app_handle.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    std::thread::sleep(RTC_CLOSE_FALLBACK_TIMEOUT);
                    let still_same_instance = handle
                        .try_state::<WindowLifecycleState>()
                        .map(|st| st.is_current_epoch("rtc-call", epoch))
                        .unwrap_or(false);
                    if still_same_instance {
                        if let Some(win) = handle.get_webview_window("rtc-call") {
                            let _ = win.destroy();
                        }
                    }
                });
            }
        }
        WindowEvent::Destroyed => {
            cleanup_downloads_for_window(&app_handle, "rtc-call");
            if let Some(state) = app_handle.try_state::<WindowLifecycleState>() {
                state.clear_if_current("rtc-call", epoch);
            }
            let _ = app_handle.emit(
                "pulseim:rtc-window-closed",
                RtcWindowEventPayload { epoch },
            );
        }
        _ => {}
    });
}

/// 打开或聚焦指定会话的独立无边框系统小窗（微信式多会话窗口）
/// 必须使用 `async fn`：Tauri 2 在 Windows WebView2 下同步命令运行于主 UI 线程，
/// 直接调用 `WebviewWindowBuilder::build()` 会造成主线程消息循环死锁。
#[tauri::command]
async fn open_chat_popout(
    app: AppHandle,
    lifecycle: State<'_, WindowLifecycleState>,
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
    let create_lock = lifecycle.lock_for_label(&label)?;

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = create_lock
            .lock()
            .map_err(|_| "窗口创建锁状态异常".to_string())?;

        if let Some(existing) = app.get_webview_window(&label) {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            return Ok(());
        }

        let win_w = 456.0;
        let win_h = 560.0;
        let url = WebviewUrl::App(format!("index.html?popout={safe_id}").into());
        let mut builder = WebviewWindowBuilder::new(&app, &label, url)
            .title(if title.trim().is_empty() {
                "脉信独立会话".to_string()
            } else {
                title
            })
            .inner_size(win_w, win_h)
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
            if px.is_finite() && py.is_finite() {
                let (cx, cy) = clamp_popout_position(&app, px, py, win_w, win_h);
                builder = builder.position(cx, cy);
            } else {
                builder = builder.center();
            }
        } else {
            builder = builder.center();
        }

        match builder.build() {
            Ok(window) => {
                let epoch = app
                    .try_state::<WindowLifecycleState>()
                    .map(|st| st.register_instance(&label))
                    .unwrap_or_else(|| WINDOW_INSTANCE_EPOCH.fetch_add(1, Ordering::SeqCst));
                attach_popout_window_lifecycle(&app, &window, label.clone(), epoch);
                let _ = app.emit(
                    "pulseim:popout-opened",
                    PopoutWindowEventPayload { label, epoch },
                );
                Ok(())
            }
            Err(tauri::Error::WebviewLabelAlreadyExists(_)) => {
                if let Some(existing) = app.get_webview_window(&label) {
                    let _ = existing.unminimize();
                    let _ = existing.show();
                    let _ = existing.set_focus();
                    return Ok(());
                }
                Err("窗口已存在但无法聚焦".to_string())
            }
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 打开或聚焦微信式独立音视频通话系统窗口（默认 360×540 竖版停靠主窗右侧，可自由拖出、最大化与全屏）
/// 同样必须为 `async fn`，避免 Windows WebView2 主线程死锁。
#[tauri::command]
async fn open_rtc_call_window(
    app: AppHandle,
    lifecycle: State<'_, WindowLifecycleState>,
    title: String,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    let label = "rtc-call";
    let create_lock = lifecycle.lock_for_label(label)?;

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = create_lock
            .lock()
            .map_err(|_| "窗口创建锁状态异常".to_string())?;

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
                title.clone()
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
                Some((main_x + main_w + 14.0, main_y))
            }
        });

        if let Some((px, py)) = docked_pos {
            builder = builder.position(px, py);
        } else {
            builder = builder.center();
        }

        match builder.build() {
            Ok(window) => {
                let epoch = app
                    .try_state::<WindowLifecycleState>()
                    .map(|st| st.register_instance(label))
                    .unwrap_or_else(|| WINDOW_INSTANCE_EPOCH.fetch_add(1, Ordering::SeqCst));
                attach_rtc_window_lifecycle(&app, &window, epoch);
                let _ = app.emit(
                    "pulseim:rtc-window-opened",
                    RtcWindowEventPayload { epoch },
                );
                Ok(())
            }
            Err(tauri::Error::WebviewLabelAlreadyExists(_)) => {
                if let Some(existing) = app.get_webview_window(label) {
                    if !title.trim().is_empty() {
                        let _ = existing.set_title(&title);
                    }
                    let _ = existing.unminimize();
                    let _ = existing.show();
                    let _ = existing.set_focus();
                    return Ok(());
                }
                Err("独立通话窗口已存在但无法聚焦".to_string())
            }
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 查询独立通话窗是否真实存活（用于主窗防状态陈旧）
#[tauri::command]
fn is_rtc_window_open(app: AppHandle) -> bool {
    app.get_webview_window("rtc-call").is_some()
}

/// 读取最近滚动日志尾部内容用于「导出诊断日志」（async + spawn_blocking 不阻塞 UI 线程）
#[tauri::command]
async fn collect_diagnostic_logs(app: AppHandle) -> Result<String, String> {
    let log_dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        if !log_dir.exists() {
            return Ok(String::new());
        }
        let mut files: Vec<_> = fs::read_dir(&log_dir)
            .map_err(|e| e.to_string())?
            .filter_map(|res| res.ok())
            .map(|entry| entry.path())
            .filter(|path| path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("log"))
            .collect();

        files.sort_by_key(|p| fs::metadata(p).and_then(|m| m.modified()).ok());
        files.reverse();

        let mut out = String::new();
        const MAX_CHARS: usize = 32_000;
        for path in files.into_iter().take(2) {
            if let Ok(bytes) = fs::read(&path) {
                let text = String::from_utf8_lossy(&bytes);
                let char_count = text.chars().count();
                let tail: String = if char_count > MAX_CHARS {
                    text.chars().skip(char_count - MAX_CHARS).collect()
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
    })
    .await
    .map_err(|e| e.to_string())?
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
    // Windows 保留设备名在首个 '.' 之前即生效（如 CON.tar.gz / NUL.pdf.txt 均属保留设备）
    let first_segment = cleaned.split('.').next().unwrap_or(&cleaned);
    if is_windows_reserved_stem(first_segment) {
        format!("file_{cleaned}")
    } else {
        cleaned
    }
}

fn format_candidate_name(file_name: &str, idx: u32) -> String {
    if idx == 0 {
        return file_name.to_string();
    }
    let path_obj = Path::new(file_name);
    let stem = path_obj
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(file_name);
    let ext = path_obj.extension().and_then(|e| e.to_str());
    match ext {
        Some(e) if !e.is_empty() => format!("{stem} ({idx}).{e}"),
        _ => format!("{stem} ({idx})"),
    }
}

fn format_fallback_unique_name(file_name: &str) -> String {
    let seq = DOWNLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let path_obj = Path::new(file_name);
    let stem = path_obj
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(file_name);
    let ext = path_obj.extension().and_then(|e| e.to_str());
    match ext {
        Some(e) if !e.is_empty() => format!("{stem}_{pid}_{seq}.{e}"),
        _ => format!("{stem}_{pid}_{seq}"),
    }
}

#[cfg(target_os = "windows")]
fn write_windows_motw(dest: &Path) {
    // Windows 写入 NTFS Zone.Identifier ADS（Mark of the Web），防止下载的附件绕过 SmartScreen 与 Office 受保护视图
    let ads_path = format!("{}:Zone.Identifier", dest.to_string_lossy());
    let _ = fs::write(ads_path, "[ZoneTransfer]\r\nZoneId=3\r\n");
}

/// 原子创建唯一目标下载文件（create_new(true)，彻底消除并发同名覆盖 TOCTOU 竞态）
fn create_unique_download_file(dir: &Path, file_name: &str) -> Result<(PathBuf, fs::File), String> {
    for idx in 0..=9999 {
        let candidate = dir.join(format_candidate_name(file_name, idx));
        match OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(file) => return Ok((candidate, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("创建本地文件失败: {e}")),
        }
    }
    let fallback = dir.join(format_fallback_unique_name(file_name));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&fallback)
        .map_err(|e| format!("创建本地文件失败: {e}"))?;
    Ok((fallback, file))
}

/// 将已写完的临时 .part 文件原子发布到唯一目标路径（优先 hard_link 保证无覆盖，不支持硬链接的文件系统平滑回退 rename）
fn publish_part_to_unique_download(
    dir: &Path,
    file_name: &str,
    part_path: &Path,
) -> Result<PathBuf, String> {
    for idx in 0..=9999 {
        let candidate = dir.join(format_candidate_name(file_name, idx));
        match fs::hard_link(part_path, &candidate) {
            Ok(()) => {
                let _ = fs::remove_file(part_path);
                return Ok(candidate);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => {
                if !candidate.exists() {
                    fs::rename(part_path, &candidate)
                        .map_err(|err| format!("保存本地文件失败: {err}"))?;
                    return Ok(candidate);
                }
            }
        }
    }
    let fallback = dir.join(format_fallback_unique_name(file_name));
    fs::rename(part_path, &fallback).map_err(|e| format!("保存本地文件失败: {e}"))?;
    Ok(fallback)
}

fn cleanup_downloads_for_window(app: &AppHandle, window_label: &str) {
    let entries: Vec<Arc<Mutex<ActiveDownload>>> = {
        let Some(state) = app.try_state::<DownloadState>() else {
            return;
        };
        let Ok(mut guard) = state.inner.lock() else {
            return;
        };
        let stale_ids: Vec<String> = guard
            .iter()
            .filter(|(_, entry)| entry.owner_label == window_label)
            .map(|(k, _)| k.clone())
            .collect();
        let mut removed = Vec::with_capacity(stale_ids.len());
        for id in stale_ids {
            if let Some(entry) = guard.remove(&id) {
                removed.push(entry.active);
            }
        }
        removed
    };
    if !entries.is_empty() {
        tauri::async_runtime::spawn_blocking(move || {
            for active_arc in entries {
                if let Ok(mut active) = active_arc.lock() {
                    active.cleanup_temp_file();
                }
            }
        });
    }
}

fn cleanup_all_downloads_sync(app: &AppHandle) {
    let entries: Vec<Arc<Mutex<ActiveDownload>>> = {
        let Some(state) = app.try_state::<DownloadState>() else {
            return;
        };
        let Ok(mut guard) = state.inner.lock() else {
            return;
        };
        guard.drain().map(|(_, entry)| entry.active).collect()
    };
    for active_arc in entries {
        if let Ok(mut active) = active_arc.lock() {
            active.cleanup_temp_file();
        }
    }
}

/// 流式分片直存：第一步创建临时 .part 文件（异步 spawn_blocking 消除主线程阻塞与高熵不可预测会话 ID）
#[tauri::command]
async fn begin_download_file(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, DownloadState>,
    file_name: String,
) -> Result<String, String> {
    let safe_name = sanitize_download_filename(&file_name);
    let owner_label = window.label().to_string();
    let download_dir = app
        .path()
        .download_dir()
        .map_err(|e| format!("无法定位系统下载目录: {e}"))?;

    let (expired_entries, over_limit) = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "下载队列状态异常".to_string())?;
        // 自动摘除超时孤儿下载会话（try_lock 避免与在途磁盘写入争锁）
        let expired_ids: Vec<String> = guard
            .iter()
            .filter_map(|(id, entry)| {
                entry
                    .active
                    .try_lock()
                    .ok()
                    .filter(|active| active.last_activity.elapsed() > DOWNLOAD_IDLE_TIMEOUT)
                    .map(|_| id.clone())
            })
            .collect();
        let mut removed = Vec::with_capacity(expired_ids.len());
        for id in expired_ids {
            if let Some(entry) = guard.remove(&id) {
                removed.push(entry.active);
            }
        }
        (removed, guard.len() >= MAX_CONCURRENT_DOWNLOADS)
    };

    if over_limit {
        if !expired_entries.is_empty() {
            tauri::async_runtime::spawn_blocking(move || {
                for active_arc in expired_entries {
                    if let Ok(mut active) = active_arc.lock() {
                        active.cleanup_temp_file();
                    }
                }
            });
        }
        return Err("同时下载任务过多，请等待当前下载完成后重试".to_string());
    }

    let download_id = generate_download_id();
    let part_path = download_dir.join(format!(".pulseim-{download_id}.part"));
    let dir_for_io = download_dir.clone();
    let part_for_io = part_path.clone();

    let file = tauri::async_runtime::spawn_blocking(move || {
        for active_arc in expired_entries {
            if let Ok(mut active) = active_arc.lock() {
                active.cleanup_temp_file();
            }
        }
        fs::create_dir_all(&dir_for_io).map_err(|e| format!("创建下载目录失败: {e}"))?;
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part_for_io)
            .map_err(|e| format!("创建下载临时文件失败: {e}"))
    })
    .await
    .map_err(|e| e.to_string())??;

    let mut file_opt = Some(file);
    let inserted = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "下载队列状态异常".to_string())?;
        if guard.len() >= MAX_CONCURRENT_DOWNLOADS {
            false
        } else {
            guard.insert(
                download_id.clone(),
                DownloadEntry {
                    owner_label,
                    active: Arc::new(Mutex::new(ActiveDownload {
                        part_path: part_path.clone(),
                        file: file_opt.take(),
                        written: 0,
                        safe_name,
                        download_dir,
                        last_activity: Instant::now(),
                        aborted: false,
                    })),
                },
            );
            true
        }
    };

    if !inserted {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            file_opt.take();
            let _ = fs::remove_file(&part_path);
        })
        .await;
        return Err("同时下载任务过多，请等待当前下载完成后重试".to_string());
    }
    Ok(download_id)
}

/// 流式分片直存：第二步追加单块二进制数据（异步独立任务锁写盘 + 窗口归属校验）
#[tauri::command]
async fn append_download_chunk(
    window: WebviewWindow,
    state: State<'_, DownloadState>,
    request: Request<'_>,
) -> Result<(), String> {
    let bytes: Vec<u8> = match request.body() {
        InvokeBody::Raw(data) => data.to_vec(),
        _ => return Err("无效的下载分片二进制数据".to_string()),
    };
    let download_id = request
        .headers()
        .get("x-download-id")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "缺少下载会话标识".to_string())?
        .to_string();
    let caller_label = window.label().to_string();

    let active_arc = {
        let guard = state
            .inner
            .lock()
            .map_err(|_| "下载队列状态异常".to_string())?;
        let Some(entry) = guard.get(&download_id) else {
            return Err("下载会话不存在或已取消".to_string());
        };
        if entry.owner_label != caller_label {
            return Err("无权操作其他窗口的下载会话".to_string());
        }
        Arc::clone(&entry.active)
    };

    let write_result = tauri::async_runtime::spawn_blocking(move || {
        let mut active = active_arc
            .lock()
            .map_err(|_| "下载会话状态异常".to_string())?;
        if active.aborted {
            return Err("下载会话不存在或已取消".to_string());
        }
        if active.written.saturating_add(bytes.len()) > MAX_DIRECT_DOWNLOAD_BYTES {
            active.cleanup_temp_file();
            return Err("文件超过桌面直存 100MB 上限".to_string());
        }
        let Some(file) = active.file.as_mut() else {
            return Err("下载会话已关闭".to_string());
        };
        if let Err(e) = file.write_all(&bytes) {
            active.cleanup_temp_file();
            return Err(format!("写入本地文件失败: {e}"));
        }
        active.written += bytes.len();
        active.last_activity = Instant::now();
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?;

    if let Err(err_msg) = write_result {
        if let Ok(mut guard) = state.inner.lock() {
            if guard
                .get(&download_id)
                .map(|entry| entry.owner_label == caller_label)
                .unwrap_or(false)
            {
                guard.remove(&download_id);
            }
        }
        return Err(err_msg);
    }
    Ok(())
}

/// 流式分片直存：第三步落盘关闭句柄、原子重命名为唯一目标名并写入 Mark-of-the-Web（含窗口归属校验）
#[tauri::command]
async fn finish_download_file(
    window: WebviewWindow,
    state: State<'_, DownloadState>,
    download_id: String,
) -> Result<String, String> {
    let caller_label = window.label().to_string();
    let active_arc = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "下载队列状态异常".to_string())?;
        let Some(entry) = guard.get(&download_id) else {
            return Err("下载会话不存在或已完成".to_string());
        };
        if entry.owner_label != caller_label {
            return Err("无权操作其他窗口的下载会话".to_string());
        }
        guard
            .remove(&download_id)
            .map(|entry| entry.active)
            .ok_or_else(|| "下载会话不存在或已完成".to_string())?
    };

    tauri::async_runtime::spawn_blocking(move || {
        let mut active = active_arc
            .lock()
            .map_err(|_| "下载会话状态异常".to_string())?;
        if active.aborted {
            return Err("下载会话不存在或已取消".to_string());
        }
        let Some(mut file) = active.file.take() else {
            return Err("下载会话已完成或已关闭".to_string());
        };
        if let Err(e) = file.flush() {
            drop(file);
            active.cleanup_temp_file();
            return Err(format!("刷新本地文件失败: {e}"));
        }
        drop(file);

        let dest = match publish_part_to_unique_download(
            &active.download_dir,
            &active.safe_name,
            &active.part_path,
        ) {
            Ok(p) => p,
            Err(e) => {
                active.cleanup_temp_file();
                return Err(e);
            }
        };

        #[cfg(target_os = "windows")]
        write_windows_motw(&dest);

        Ok(dest.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 流式分片直存：失败或取消时异步清理临时 .part 文件（含窗口归属校验）
#[tauri::command]
async fn abort_download_file(
    window: WebviewWindow,
    state: State<'_, DownloadState>,
    download_id: String,
) -> Result<(), String> {
    let caller_label = window.label().to_string();
    let active_arc = {
        let Ok(mut guard) = state.inner.lock() else {
            return Ok(());
        };
        match guard.get(&download_id) {
            Some(entry) if entry.owner_label == caller_label => {
                guard.remove(&download_id).map(|entry| entry.active)
            }
            Some(_) => return Err("无权取消其他窗口的下载会话".to_string()),
            None => None,
        }
    };

    if let Some(active_arc) = active_arc {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            if let Ok(mut active) = active_arc.lock() {
                active.cleanup_temp_file();
            }
        })
        .await;
    }
    Ok(())
}

/// 直接将小文件/诊断日志保存到系统「下载」目录（异步 spawn_blocking + 原子防覆盖 + Mark-of-the-Web 保护）
#[tauri::command]
async fn save_file_to_downloads(
    app: AppHandle,
    request: Request<'_>,
) -> Result<String, String> {
    let bytes: Vec<u8> = match request.body() {
        InvokeBody::Raw(data) => {
            if data.len() > MAX_DIRECT_DOWNLOAD_BYTES {
                return Err("文件超过桌面直存 100MB 上限".to_string());
            }
            data.to_vec()
        }
        _ => return Err("无效的文件二进制数据".to_string()),
    };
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

    tauri::async_runtime::spawn_blocking(move || {
        fs::create_dir_all(&download_dir).map_err(|e| format!("创建下载目录失败: {e}"))?;

        let (dest, mut file) = create_unique_download_file(&download_dir, &safe_name)?;
        if let Err(e) = file.write_all(&bytes) {
            drop(file);
            let _ = fs::remove_file(&dest);
            return Err(format!("写入本地文件失败: {e}"));
        }
        drop(file);

        #[cfg(target_os = "windows")]
        write_windows_motw(&dest);

        Ok(dest.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 主动销毁独立通话窗（仅调用 destroy，由 WindowEvent::Destroyed 单点发射 pulseim:rtc-window-closed）
#[tauri::command]
fn force_close_rtc_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("rtc-call") {
        let _ = window.destroy();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .manage(DownloadState::default())
        .manage(WindowLifecycleState::default());

    // 单实例锁必须最先注册：若已有主实例运行，立即聚焦既有实例并退出，绝不让二次进程触碰运行中 WebView2 的 Preferences
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            reveal_main_window(app);
        }));
    }

    // 仅主实例在创建 WebView2 窗口前执行一次受信任来源权限自愈
    #[cfg(target_os = "windows")]
    {
        builder = builder.plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("pulseim-media-heal")
                .setup(|_app, _api| {
                    heal_windows_webview2_media_permissions();
                    Ok(())
                })
                .build(),
        );
    }

    builder = builder.plugin(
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
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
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
            begin_download_file,
            append_download_chunk,
            finish_download_file,
            abort_download_file,
            open_chat_popout,
            open_rtc_call_window,
            is_rtc_window_open,
            force_close_rtc_window
        ])
        .setup(|app| {
            log::info!(
                "PulseIM v{} desktop runtime initialized",
                env!("CARGO_PKG_VERSION")
            );

            let show_item = MenuItem::with_id(app, "show", "打开脉信主界面", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出脉信", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .menu(&menu)
                .tooltip("脉信 PulseIM")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => reveal_main_window(app),
                    "quit" => {
                        let handle = app.clone();
                        if app.get_webview_window("rtc-call").is_some() {
                            let _ = app.emit("pulseim:rtc-request-close", true);
                            tauri::async_runtime::spawn_blocking(move || {
                                let mut closed_before_timeout = false;
                                for _ in 0..TRAY_QUIT_RTC_WAIT_TICKS {
                                    if handle.get_webview_window("rtc-call").is_none() {
                                        closed_before_timeout = true;
                                        break;
                                    }
                                    std::thread::sleep(Duration::from_millis(50));
                                }
                                if !closed_before_timeout {
                                    if let Some(win) = handle.get_webview_window("rtc-call") {
                                        let _ = win.destroy();
                                    }
                                }
                                // 预留宽限期供主窗 WebSocket flush 挂断/拒接信令帧
                                std::thread::sleep(TRAY_QUIT_WS_FLUSH_GRACE);
                                cleanup_all_downloads_sync(&handle);
                                handle.exit(0);
                            });
                        } else {
                            tauri::async_runtime::spawn_blocking(move || {
                                cleanup_all_downloads_sync(&handle);
                                handle.exit(0);
                            });
                        }
                    }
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
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "main" {
                    // 主窗口关闭按钮隐藏至系统托盘常驻，并通知前端裁剪非活跃会话内存缓存
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.app_handle().emit("pulseim:window-hidden", true);
                }
            }
            WindowEvent::Destroyed => {
                if window.label() == "main" {
                    // 清理主窗尚未完成的下载句柄与临时 .part 文件（子窗由各实例 attach_*_lifecycle 独立清理与单点发射事件）
                    cleanup_downloads_for_window(window.app_handle(), window.label());
                }
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running PulseIM desktop application");
}
