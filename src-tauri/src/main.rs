#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
mod db;
#[cfg(target_os = "linux")]
mod embedded;
#[cfg(target_os = "linux")]
mod mpris;

use tauri::AppHandle;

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
        let xid = embedded::window_xid(&window)?;
        let options = embedded::StartOptions {
            xid,
            url: &url,
            title: &title,
            subtitle: subtitle.as_deref(),
            palette: palette.as_deref(),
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

/// Write a user-data value on the running player (subtitle search results).
#[tauri::command]
async fn player_set_user_data(key: String, value: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        embedded::set_user_data(&key, &value)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (key, value);
        Err("In-app playback is not available on this platform.".to_string())
    }
}

#[cfg(target_os = "linux")]
fn has_nvidia_driver() -> bool {
    std::path::Path::new("/proc/driver/nvidia/version").exists()
        || std::path::Path::new("/sys/module/nvidia").exists()
}

#[cfg(target_os = "linux")]
fn configure_linux_env() {
    // libmpv draws into an X11 window, so use the X11 backend of GTK.
    if std::env::var_os("GDK_BACKEND").is_none() {
        std::env::set_var("GDK_BACKEND", "x11");
    }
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
                // Expose now-playing info to the desktop (MPRIS) on Linux.
                mpris::start();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            play,
            stop_playback,
            player_command,
            player_set_user_data,
            cache_get,
            cache_put,
            cache_clear
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Tauri application");
}
