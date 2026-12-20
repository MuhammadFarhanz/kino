#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
mod db;
#[cfg(target_os = "linux")]
mod embedded;
#[cfg(target_os = "linux")]
mod hud;
#[cfg(target_os = "linux")]
mod mpris;
#[cfg(target_os = "linux")]
mod waygl;

use tauri::{AppHandle, Emitter};

/// Play one item in the app window.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn play(
    app: AppHandle,
    window: tauri::window::Window,
    url: String,
    title: String,
    subtitle: Option<String>,
    palette: Option<String>,
    theme: Option<String>,
    backdrop: Option<String>,
    playback_mode: Option<String>,
    has_next: Option<bool>,
    next_title: Option<String>,
    next_subtitle: Option<String>,
    autoplay_next: Option<bool>,
    reduce_motion: Option<bool>,
    start_seconds: Option<f64>,
    subtitles: Option<Vec<(String, String, String, bool)>>,
    segments: Option<String>,
    subtitle_scale: Option<f64>,
    subtitle_position: Option<f64>,
    subtitle_background: Option<String>,
    audio_lang: Option<String>,
    subtitle_lang: Option<String>,
    item_id: Option<String>,
    series_id: Option<String>,
    poster_url: Option<String>,
    reuse: Option<bool>,
    hud_mode: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let subtitles: Vec<embedded::SubtitleInput> = subtitles
            .unwrap_or_default()
            .into_iter()
            .map(|(url, title, lang, is_default)| embedded::SubtitleInput {
                url,
                title,
                lang,
                is_default,
            })
            .collect();
        let start = start_seconds.unwrap_or(0.0);
        let xid = embedded::window_xid(&window).ok();
        let options = embedded::StartOptions {
            xid,
            url: &url,
            title: &title,
            subtitle: subtitle.as_deref(),
            palette: palette.as_deref(),
            theme: theme.as_deref(),
            backdrop: backdrop.as_deref(),
            playback_mode: playback_mode.as_deref(),
            has_next: has_next.unwrap_or(false),
            next_title: next_title.as_deref(),
            next_subtitle: next_subtitle.as_deref(),
            autoplay_next: autoplay_next.unwrap_or(true),
            reduce_motion: reduce_motion.unwrap_or(false),
            start_seconds: start,
            subtitles: &subtitles,
            segments: segments.as_deref(),
            subtitle_scale,
            subtitle_position,
            subtitle_background: subtitle_background.as_deref(),
            audio_lang: audio_lang.as_deref(),
            subtitle_lang: subtitle_lang.as_deref(),
            item_id: item_id.as_deref(),
            series_id: series_id.as_deref(),
            poster_url: poster_url.as_deref(),
            reuse: reuse.unwrap_or(false),
            hud_mode: embedded::HudMode::from_str(hud_mode.as_deref()),
        };
        embedded::start(app, &options)
    }

    #[cfg(not(target_os = "linux"))]
    {
        let _ = (
            app,
            window,
            url,
            title,
            subtitle,
            palette,
            theme,
            backdrop,
            playback_mode,
            has_next,
            next_title,
            next_subtitle,
            autoplay_next,
            reduce_motion,
            start_seconds,
            subtitles,
            segments,
            subtitle_scale,
            subtitle_position,
            subtitle_background,
            audio_lang,
            subtitle_lang,
            item_id,
            series_id,
            poster_url,
            reuse,
            hud_mode,
        );
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Read one cached answer from the SQLite cache.
#[tauri::command]
fn cache_get(key: String) -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        db::get(&key)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = key;
        None
    }
}

/// Store one answer in the SQLite cache for a number of seconds.
#[tauri::command]
fn cache_put(key: String, body: String, ttl_seconds: i64) {
    #[cfg(target_os = "linux")]
    {
        db::put(&key, &body, ttl_seconds);
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (key, body, ttl_seconds);
    }
}

/// Remove every cached answer.
#[tauri::command]
fn cache_clear() {
    #[cfg(target_os = "linux")]
    {
        db::clear();
    }
}

#[tauri::command]
async fn stop_playback() {
    #[cfg(target_os = "linux")]
    {
        embedded::stop();
    }
}

/// Send a command to the running player (used by remote control / WebSocket).
#[tauri::command]
async fn player_command(command: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        embedded::player_command(&command)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = command;
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Write a user-data value on the running player (subtitle search results, next metadata).
#[tauri::command]
async fn player_set_user_data(app: AppHandle, key: String, value: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        embedded::set_user_data(&app, &key, &value)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, key, value);
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Set one mpv property safely from the Svelte HUD.
#[tauri::command]
async fn player_set_property(app: AppHandle, name: String, value: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        embedded::set_player_property(&app, &name, &value)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, name, value);
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Attach and select an external subtitle URL from the Svelte HUD.
#[tauri::command]
async fn player_add_subtitle(url: String, title: String, lang: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        embedded::add_subtitle(&url, &title, &lang)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (url, title, lang);
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Toggle fullscreen on the main window and sync the HUD overlay.
#[tauri::command]
async fn player_toggle_fullscreen(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "linux")]
    {
        embedded::toggle_fullscreen(&app)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Toggle mini-player on the main window and sync the HUD overlay.
#[tauri::command]
async fn player_toggle_mini(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "linux")]
    {
        embedded::toggle_mini(&app)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Ask the player to advance to the next episode.
#[tauri::command]
async fn player_request_next() {
    #[cfg(target_os = "linux")]
    {
        embedded::request_next();
    }
}

/// Hydrate the Svelte HUD with the latest metadata, state, and track list.
#[tauri::command]
fn player_get_snapshot() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "linux")]
    {
        serde_json::to_value(hud::get_snapshot()).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Read live stream & engine telemetry while the HUD info overlay is open.
#[tauri::command]
async fn player_get_telemetry() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "linux")]
    {
        let tel = embedded::get_telemetry()?;
        serde_json::to_value(tel).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Ask the main window to run the user's subtitle plugins for the current item.
#[tauri::command]
async fn player_request_sub_search(app: AppHandle, token: String) -> Result<(), String> {
    app.emit_to("main", "subtitle-search", token)
        .map_err(|e| e.to_string())
}

/// Inform the backend whether the Svelte HUD controls are visible so idle
/// playback drops to 1 Hz with zero unnecessary WebKitGTK repaints.
#[tauri::command]
fn player_hud_visibility(app: AppHandle, visible: bool) {
    #[cfg(target_os = "linux")]
    {
        embedded::set_hud_visibility(&app, visible);
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, visible);
    }
}

/// Switch live between the Svelte HUD and native Lua OSC HUD.
#[tauri::command]
async fn player_set_hud_mode(app: AppHandle, mode: String) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        embedded::set_hud_mode(&app, &mode)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, mode);
        Err("In-app playback is not available on this platform.".to_string())
    }
}

/// Capture a PNG screenshot of the live Kino webview (visible viewport or full scrollable document).
#[tauri::command]
async fn capture_screenshot(
    app: AppHandle,
    filename: Option<String>,
    full_page: Option<bool>,
) -> Result<String, String> {
    #[cfg(target_os = "linux")]
    {
        use std::path::PathBuf;
        use std::sync::mpsc;
        use tauri::Manager;

        let dir = std::env::current_dir()
            .ok()
            .map(|p| {
                if p.ends_with("src-tauri") {
                    p.parent().unwrap_or(&p).join("screenshots")
                } else {
                    p.join("screenshots")
                }
            })
            .or_else(|| app.path().picture_dir().ok().map(|p| p.join("Kino")))
            .unwrap_or_else(|| PathBuf::from("screenshots"));
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Could not create screenshots folder: {e}"))?;

        let raw_name = filename.unwrap_or_else(|| {
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            format!("kino-{ts}.png")
        });
        let safe_name = PathBuf::from(raw_name)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "kino.png".to_string());
        let out_path = dir.join(safe_name);
        let region = if full_page.unwrap_or(false) {
            webkit2gtk::SnapshotRegion::FullDocument
        } else {
            webkit2gtk::SnapshotRegion::Visible
        };

        let (tx, rx) = mpsc::sync_channel::<Result<String, String>>(1);
        let app_clone = app.clone();
        app.run_on_main_thread(move || {
            let Some(main_win) = app_clone.get_webview_window("main") else {
                let _ = tx.send(Err("Main window not found.".to_string()));
                return;
            };
            let tx_err = tx.clone();
            let res = main_win.with_webview(move |webview| {
                use webkit2gtk::WebViewExt;
                let tx_cb = tx.clone();
                let path_cb = out_path.clone();
                webview.inner().snapshot(
                    region,
                    webkit2gtk::SnapshotOptions::NONE,
                    gtk::gio::Cancellable::NONE,
                    move |result| {
                        let outcome = match result {
                            Ok(surface) => {
                                use std::ffi::{c_char, c_int, c_void, CString};
                                extern "C" {
                                    fn cairo_surface_write_to_png(
                                        surface: *mut c_void,
                                        filename: *const c_char,
                                    ) -> c_int;
                                }
                                let path_str = path_cb.to_string_lossy().into_owned();
                                match CString::new(path_str.as_str()) {
                                    Ok(c_path) => {
                                        let status = unsafe {
                                            cairo_surface_write_to_png(
                                                surface.to_raw_none().cast::<c_void>(),
                                                c_path.as_ptr(),
                                            )
                                        };
                                        if status == 0 {
                                            Ok(path_str)
                                        } else {
                                            Err(format!("Failed to write PNG (cairo status {status})"))
                                        }
                                    }
                                    Err(e) => Err(format!("Invalid screenshot path: {e}")),
                                }
                            }
                            Err(e) => Err(format!("Snapshot failed: {e}")),
                        };
                        let _ = tx_cb.send(outcome);
                    },
                );
            });
            if let Err(err) = res {
                let _ = tx_err.send(Err(format!("Webview snapshot failed: {err}")));
            }
        })
        .map_err(|e| format!("Main thread dispatch failed: {e}"))?;

        rx.recv().map_err(|_| "Screenshot cancelled.".to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, filename, full_page);
        Err("In-app screenshot is only supported on Linux.".to_string())
    }
}

#[cfg(target_os = "linux")]
fn has_nvidia_driver() -> bool {
    std::path::Path::new("/proc/driver/nvidia/version").exists()
        || std::path::Path::new("/sys/module/nvidia").exists()
}

#[cfg(target_os = "linux")]
fn configure_linux_env() {
    // Prefer native Wayland on Wayland sessions so WebKitGTK runs with smooth
    // native frame pacing; on X11 sessions GTK naturally uses X11 and embeds
    // libmpv via XID. Users can still force `GDK_BACKEND=x11` if desired.
    // WebKitGTK's DMABuf renderer often renders a blank window on NVIDIA
    // drivers under X11/XWayland; disable it automatically unless overridden.
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() && has_nvidia_driver() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    configure_linux_env();

    tauri::Builder::default()
        .setup(|app| {
            // Keep library answers on disk so the next start is fast.
            #[cfg(target_os = "linux")]
            {
                use tauri::Manager;
                if let Ok(dir) = app.path().app_cache_dir() {
                    let _ = std::fs::create_dir_all(&dir);
                    if let Err(error) = db::init(&dir.join("cache.db")) {
                        eprintln!("cache is off: {error}");
                    }
                }
                // Force GPU-accelerated compositing on the main webview so nested
                // scroll containers stay smooth on integrated GPUs under XWayland.
                if let Some(main_win) = app.get_webview_window("main") {
                    let _ = main_win.with_webview(|webview| {
                        use webkit2gtk::{HardwareAccelerationPolicy, SettingsExt, WebViewExt};
                        if let Some(settings) = webview.inner().settings() {
                            settings.set_hardware_acceleration_policy(
                                HardwareAccelerationPolicy::Always,
                            );
                            settings.set_enable_smooth_scrolling(true);
                        }
                    });
                }
                // Expose now-playing info to the desktop (MPRIS) on Linux.
                mpris::start();
                // UNUSED (HUD window is now created lazily on first playback inside hud::show):
                // hud::init(app.handle());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            play,
            stop_playback,
            player_command,
            player_set_user_data,
            player_set_property,
            player_add_subtitle,
            player_toggle_fullscreen,
            player_toggle_mini,
            player_request_next,
            player_get_snapshot,
            player_get_telemetry,
            player_request_sub_search,
            player_hud_visibility,
            player_set_hud_mode,
            capture_screenshot,
            cache_get,
            cache_put,
            cache_clear
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Tauri application");
}
