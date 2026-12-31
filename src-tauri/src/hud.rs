// Transparent Svelte HUD overlay window layered over native libmpv on Linux.
//
// Architecture:
// - `main` hosts the Jellyfin UI and, during playback, libmpv draws directly into
//   `main`'s X11 window (`wid`) for 0-copy hardware-decoded video.
// - `hud` is a transparent, frameless Tauri WebviewWindow (`index.html?hud=1`)
//   set `transient_for` `main` so the X11 compositor alpha-blends the Svelte HUD
//   strictly above `main` (and behind other apps when `main` is unfocused).
// - GTK `configure-event` and `window-state-event` signals on `main` keep `hud`
//   locked to `main`'s exact client-area origin and size (including fullscreen
//   and mini-player transitions).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
#[cfg(target_os = "linux")]
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
#[cfg(any(target_os = "linux", target_os = "windows"))]
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

pub const HUD_LABEL: &str = "hud";

static HUD_ACTIVE: AtomicBool = AtomicBool::new(false);
static HUD_CONTROLS_VISIBLE: AtomicBool = AtomicBool::new(true);
static HUD_INLINE: AtomicBool = AtomicBool::new(false);
#[cfg(any(target_os = "linux", target_os = "windows"))]
static MAIN_HOOKED: AtomicBool = AtomicBool::new(false);
static SNAPSHOT: Mutex<HudSnapshot> = Mutex::new(HudSnapshot::empty());

pub fn set_inline(inline: bool) {
    HUD_INLINE.store(inline, Ordering::Relaxed);
}

pub fn is_inline() -> bool {
    HUD_INLINE.load(Ordering::Relaxed)
}

fn target_label() -> &'static str {
    if is_inline() {
        "main"
    } else {
        HUD_LABEL
    }
}

pub fn set_controls_visible(visible: bool) {
    HUD_CONTROLS_VISIBLE.store(visible, Ordering::Relaxed);
}

pub fn set_cursor_hidden(app: &AppHandle, hidden: bool) {
    if is_inline() {
        crate::waygl::set_cursor_hidden(app, hidden);
        return;
    }
    #[cfg(target_os = "windows")]
    {
        crate::waygl::set_cursor_hidden(app, hidden);
    }
    #[cfg(target_os = "linux")]
    {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::*;

            let Some(hud_win) = app_clone.get_webview_window(HUD_LABEL) else { return };
            let Ok(hud_gtk) = hud_win.gtk_window() else { return };
            let Some(root_gdk) = hud_gtk.window() else { return };

            let cursor = if hidden {
                let display = root_gdk.display();
                gtk::gdk::Cursor::for_display(&display, gtk::gdk::CursorType::BlankCursor)
            } else {
                None
            };

            fn apply_recursive(win: &gtk::gdk::Window, cursor: Option<&gtk::gdk::Cursor>) {
                win.set_cursor(cursor);
                for child in win.children() {
                    apply_recursive(&child, cursor);
                }
            }
            apply_recursive(&root_gdk, cursor.as_ref());
        });
    }
}

pub fn controls_visible() -> bool {
    HUD_CONTROLS_VISIBLE.load(Ordering::Relaxed)
}

pub fn is_active() -> bool {
    HUD_ACTIVE.load(Ordering::Relaxed)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentInfo {
    pub kind: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackInfo {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub lang: String,
    pub codec: String,
    pub selected: bool,
    pub is_default: bool,
    pub forced: bool,
    pub external: bool,
    pub channels: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudMeta {
    pub item_id: String,
    pub title: String,
    pub subtitle: String,
    pub playback_mode: String,
    pub has_next: bool,
    pub next_title: String,
    pub next_subtitle: String,
    pub segments: Vec<SegmentInfo>,
    pub theme: String,
    pub reduce_motion: bool,
    pub backdrop: String,
}

impl HudMeta {
    pub const fn empty() -> Self {
        Self {
            item_id: String::new(),
            title: String::new(),
            subtitle: String::new(),
            playback_mode: String::new(),
            has_next: false,
            next_title: String::new(),
            next_subtitle: String::new(),
            segments: Vec::new(),
            theme: String::new(),
            reduce_motion: false,
            backdrop: String::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudState {
    pub pos: f64,
    pub dur: f64,
    pub paused: bool,
    pub buffering: bool,
    pub volume: f64,
    pub muted: bool,
    pub speed: f64,
    pub sid: String,
    pub aid: String,
    pub sub_delay: f64,
    pub sub_scale: f64,
    pub sub_pos: f64,
    pub cache_dur: f64,
    pub fullscreen: bool,
    pub mini: bool,
    pub ready: bool,
    pub loading_next: bool,
    pub video_width: i64,
    pub video_height: i64,
    pub is_hdr: bool,
    pub hwdec_current: String,
}

impl HudState {
    pub const fn empty() -> Self {
        Self {
            pos: 0.0,
            dur: 0.0,
            paused: false,
            buffering: false,
            volume: 100.0,
            muted: false,
            speed: 1.0,
            sid: String::new(),
            aid: String::new(),
            sub_delay: 0.0,
            sub_scale: 0.6,
            sub_pos: 85.0,
            cache_dur: 0.0,
            fullscreen: false,
            mini: false,
            ready: false,
            loading_next: false,
            video_width: 0,
            video_height: 0,
            is_hdr: false,
            hwdec_current: String::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudSnapshot {
    pub active: bool,
    pub meta: HudMeta,
    pub state: HudState,
    pub tracks: Vec<TrackInfo>,
}

impl HudSnapshot {
    pub const fn empty() -> Self {
        Self {
            active: false,
            meta: HudMeta::empty(),
            state: HudState::empty(),
            tracks: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudTelemetry {
    pub mode: String,
    pub video_width: i64,
    pub video_height: i64,
    pub video_codec: String,
    pub is_hdr: bool,
    pub hwdec_current: String,
    pub fps: f64,
    pub audio_codec: String,
    pub audio_channels: String,
    pub audio_sample_rate: i64,
    pub cache_dur: f64,
    pub dropped_frames: i64,
    pub avsync: f64,
    pub speed: f64,
    pub sub_delay: f64,
}

pub fn parse_segments(raw: Option<&str>) -> Vec<SegmentInfo> {
    let Some(raw) = raw else { return Vec::new() };
    let mut out = Vec::new();
    for entry in raw.split(';') {
        let mut parts = entry.split(':');
        let Some(kind) = parts.next() else { continue };
        let Some(start_s) = parts.next() else { continue };
        let Some(end_s) = parts.next() else { continue };
        let (Ok(start), Ok(end)) = (start_s.parse::<f64>(), end_s.parse::<f64>()) else {
            continue;
        };
        if end > start {
            out.push(SegmentInfo {
                kind: kind.to_ascii_lowercase(),
                start,
                end,
            });
        }
    }
    out
}

pub fn get_snapshot() -> HudSnapshot {
    SNAPSHOT
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| HudSnapshot::empty())
}

pub fn publish_meta(app: &AppHandle, meta: HudMeta) {
    if let Ok(mut snap) = SNAPSHOT.lock() {
        snap.meta = meta.clone();
    }
    let _ = app.emit_to(target_label(), "hud-meta", &meta);
}

pub fn update_next_meta(
    app: &AppHandle,
    has_next: Option<bool>,
    next_title: Option<String>,
    next_subtitle: Option<String>,
) {
    let updated = if let Ok(mut snap) = SNAPSHOT.lock() {
        if let Some(v) = has_next {
            snap.meta.has_next = v;
        }
        if let Some(v) = next_title {
            snap.meta.next_title = v;
        }
        if let Some(v) = next_subtitle {
            snap.meta.next_subtitle = v;
        }
        Some(snap.meta.clone())
    } else {
        None
    };
    if let Some(meta) = updated {
        let _ = app.emit_to(target_label(), "hud-meta", &meta);
    }
}

pub fn update_theme(app: &AppHandle, theme: String) {
    let updated = if let Ok(mut snap) = SNAPSHOT.lock() {
        snap.meta.theme = theme;
        Some(snap.meta.clone())
    } else {
        None
    };
    if let Some(meta) = updated {
        let _ = app.emit_to(target_label(), "hud-meta", &meta);
    }
}

pub fn update_segments(app: &AppHandle, segments: Vec<SegmentInfo>) {
    let updated = if let Ok(mut snap) = SNAPSHOT.lock() {
        snap.meta.segments = segments;
        Some(snap.meta.clone())
    } else {
        None
    };
    if let Some(meta) = updated {
        let _ = app.emit_to(target_label(), "hud-meta", &meta);
    }
}

pub fn publish_state(app: &AppHandle, state: HudState) {
    if let Ok(mut snap) = SNAPSHOT.lock() {
        snap.state = state.clone();
    }
    let _ = app.emit_to(target_label(), "hud-state", &state);
}

pub fn set_loading_next(app: &AppHandle, loading: bool) {
    let updated = if let Ok(mut snap) = SNAPSHOT.lock() {
        snap.state.loading_next = loading;
        Some(snap.state.clone())
    } else {
        None
    };
    if let Some(state) = updated {
        let _ = app.emit_to(target_label(), "hud-state", &state);
    }
}

pub fn publish_tracks(app: &AppHandle, tracks: Vec<TrackInfo>) {
    if let Ok(mut snap) = SNAPSHOT.lock() {
        snap.tracks = tracks.clone();
    }
    let _ = app.emit_to(target_label(), "hud-tracks", &tracks);
}

pub fn deliver_sub_results(app: &AppHandle, payload: &str) {
    let _ = app.emit_to(target_label(), "hud-sub-results", payload);
}

/// Ensure the transparent HUD window exists and `main` GTK signals are wired.
/// Must be called on the GTK main thread.
#[cfg(target_os = "linux")]
fn ensure_hud_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(existing) = app.get_webview_window(HUD_LABEL) {
        return Some(existing);
    }

    let (init_x, init_y, init_w, init_h) = app
        .get_webview_window("main")
        .and_then(|m| {
            use gtk::prelude::*;
            if let Ok(main_gtk) = m.gtk_window() {
                if let Some(gdk_win) = main_gtk.window() {
                    let (_, x, y) = gdk_win.origin();
                    let w = gdk_win.width().max(320);
                    let h = gdk_win.height().max(200);
                    return Some((x as f64, y as f64, w as f64, h as f64));
                }
            }
            let scale = m.scale_factor().unwrap_or(1.0);
            let pos = m.inner_position().ok()?;
            let size = m.inner_size().ok()?;
            Some((
                pos.x as f64 / scale,
                pos.y as f64 / scale,
                (size.width as f64 / scale).max(320.0),
                (size.height as f64 / scale).max(200.0),
            ))
        })
        .unwrap_or((0.0, 0.0, 1200.0, 800.0));

    let builder = WebviewWindowBuilder::new(
        app,
        HUD_LABEL,
        WebviewUrl::App("index.html".into()),
    )
    .title("Kino HUD")
    .initialization_script("window.__KINO_HUD__ = true;")
    .position(init_x, init_y)
    .inner_size(init_w, init_h)
    .transparent(true)
    .decorations(false)
    .shadow(false)
    .skip_taskbar(true)
    .resizable(true)
    .focused(true)
    .visible(false);

    let hud_win = match builder.build() {
        Ok(w) => w,
        Err(err) => {
            eprintln!("[kino-hud] failed to build transparent HUD webview window: {err}");
            return None;
        }
    };
    eprintln!("[kino-hud] created transparent HUD window at ({init_x}, {init_y}) {init_w}x{init_h}");

    let Some(main_win) = app.get_webview_window("main") else {
        return Some(hud_win);
    };

    let Ok(main_gtk) = main_win.gtk_window() else {
        return Some(hud_win);
    };
    let Ok(hud_gtk) = hud_win.gtk_window() else {
        return Some(hud_win);
    };

    use gtk::prelude::*;

    // Toolbar hint prevents GNOME/Mutter from drawing a window drop shadow or
    // centering the transient HUD as a modal dialog, while keeping it above `main`.
    hud_gtk.set_type_hint(gtk::gdk::WindowTypeHint::Toolbar);
    hud_gtk.set_gravity(gtk::gdk::Gravity::Static);
    hud_gtk.set_decorated(false);
    hud_gtk.set_skip_taskbar_hint(true);
    hud_gtk.set_skip_pager_hint(true);
    hud_gtk.set_app_paintable(true);
    hud_gtk.set_transient_for(Some(&main_gtk));

    // Closing the HUD window (e.g. Alt+F4 while HUD has focus) stops playback
    // and hides the reusable HUD rather than destroying it.
    let app_for_hud_close = app.clone();
    hud_gtk.connect_delete_event(move |_, _| {
        crate::embedded::stop();
        hide(&app_for_hud_close);
        gtk::glib::Propagation::Stop
    });

    if !MAIN_HOOKED.swap(true, Ordering::SeqCst) {
        // Sync HUD position & size whenever `main` moves or resizes.
        let app_for_cfg = app.clone();
        main_gtk.connect_configure_event(move |_, _| {
            if HUD_ACTIVE.load(Ordering::Relaxed) {
                sync_window_geometry(&app_for_cfg);
                let app_idle = app_for_cfg.clone();
                gtk::glib::idle_add_local_once(move || {
                    if HUD_ACTIVE.load(Ordering::Relaxed) {
                        sync_window_geometry(&app_idle);
                    }
                });
            }
            false
        });

        // Follow minimize/restore/fullscreen transitions on `main`.
        let app_for_state = app.clone();
        let hud_for_state = hud_gtk.clone();
        main_gtk.connect_window_state_event(move |_, ev| {
            if !HUD_ACTIVE.load(Ordering::Relaxed) {
                return gtk::glib::Propagation::Proceed;
            }
            let iconified = ev
                .new_window_state()
                .contains(gtk::gdk::WindowState::ICONIFIED);
            if iconified {
                hud_for_state.hide();
            } else {
                sync_window_geometry(&app_for_state);
                hud_for_state.show_all();
                let app_later = app_for_state.clone();
                gtk::glib::timeout_add_local_once(Duration::from_millis(60), move || {
                    if HUD_ACTIVE.load(Ordering::Relaxed) {
                        sync_window_geometry(&app_later);
                    }
                });
            }
            gtk::glib::Propagation::Proceed
        });

        // When `main` is closed, stop playback and close `hud` so the app exits.
        let hud_for_destroy = hud_gtk.clone();
        main_gtk.connect_delete_event(move |_, _| {
            HUD_ACTIVE.store(false, Ordering::Relaxed);
            crate::embedded::stop();
            hud_for_destroy.hide();
            hud_for_destroy.close();
            gtk::glib::Propagation::Proceed
        });
    }

    Some(hud_win)
}

#[cfg(target_os = "linux")]
fn sync_window_geometry(app: &AppHandle) {
    use gtk::prelude::*;

    let Some(main_win) = app.get_webview_window("main") else { return };
    let Some(hud_win) = app.get_webview_window(HUD_LABEL) else { return };
    let Ok(main_gtk) = main_win.gtk_window() else { return };
    let Ok(hud_gtk) = hud_win.gtk_window() else { return };

    // Use GDK's client-area origin (`XTranslateCoordinates` on the X11 `wid`)
    // rather than tao's `inner_position()`, which on GTK3/XWayland can report
    // the outer frame origin (including the server-side titlebar).
    if let Some(gdk_win) = main_gtk.window() {
        let (_, x, y) = gdk_win.origin();
        let w = gdk_win.width().max(1);
        let h = gdk_win.height().max(1);
        hud_gtk.resize(w, h);
        hud_gtk.move_(x, y);
    }
}

#[cfg(target_os = "windows")]
fn main_client_screen_rect(app: &AppHandle) -> Option<(i32, i32, i32, i32)> {
    use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
    use windows_sys::Win32::Graphics::Gdi::ClientToScreen;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetClientRect;

    let main_win = app.get_webview_window("main")?;
    let main_hwnd = main_win.hwnd().ok()?.0 as HWND;
    if main_hwnd.is_null() {
        return None;
    }
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let mut origin = POINT { x: 0, y: 0 };
    unsafe {
        if GetClientRect(main_hwnd, &mut rect) == 0 {
            return None;
        }
        if ClientToScreen(main_hwnd, &mut origin) == 0 {
            return None;
        }
    }
    let w = (rect.right - rect.left).max(1);
    let h = (rect.bottom - rect.top).max(1);
    Some((origin.x, origin.y, w, h))
}

/// Wire `main` window move/resize/close hooks on Windows at app startup so both
/// the embedded D3D11 video host HWND and the transparent HUD stay synced in
/// both Svelte HUD and Lua OSC modes.
#[cfg(target_os = "windows")]
pub fn attach_main_window_hooks(app: &AppHandle) {
    if MAIN_HOOKED.swap(true, Ordering::SeqCst) {
        return;
    }
    let Some(main_win) = app.get_webview_window("main") else {
        MAIN_HOOKED.store(false, Ordering::SeqCst);
        return;
    };
    let app_for_main = app.clone();
    main_win.on_window_event(move |event| match event {
        tauri::WindowEvent::Moved(_)
        | tauri::WindowEvent::Resized(_)
        | tauri::WindowEvent::ScaleFactorChanged { .. } => {
            crate::waygl::sync_video_bounds_on_main_thread(&app_for_main);
            if HUD_ACTIVE.load(Ordering::Relaxed) {
                sync_window_geometry(&app_for_main, None);
            }
        }
        tauri::WindowEvent::CloseRequested { .. } => {
            HUD_ACTIVE.store(false, Ordering::Relaxed);
            crate::embedded::stop();
            if let Some(hud) = app_for_main.get_webview_window(HUD_LABEL) {
                let _ = hud.destroy();
            }
        }
        _ => {}
    });
}

#[cfg(target_os = "windows")]
fn ensure_hud_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowLongPtrW, GWLP_HWNDPARENT};

    attach_main_window_hooks(app);

    if let Some(existing) = app.get_webview_window(HUD_LABEL) {
        return Some(existing);
    }

    let main_win = app.get_webview_window("main")?;
    let scale = main_win.scale_factor().unwrap_or(1.0);
    let (init_x, init_y, init_w, init_h) = main_client_screen_rect(app)
        .map(|(x, y, w, h)| {
            (
                x as f64 / scale,
                y as f64 / scale,
                (w as f64 / scale).max(320.0),
                (h as f64 / scale).max(200.0),
            )
        })
        .unwrap_or((0.0, 0.0, 1200.0, 800.0));

    let builder = WebviewWindowBuilder::new(app, HUD_LABEL, WebviewUrl::App("index.html".into()))
        .title("Kino HUD")
        .initialization_script("window.__KINO_HUD__ = true;")
        .position(init_x, init_y)
        .inner_size(init_w, init_h)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .focused(true)
        .visible(false);

    let hud_win = match builder.build() {
        Ok(w) => w,
        Err(err) => {
            eprintln!("[kino-hud] failed to build transparent HUD webview window: {err}");
            return None;
        }
    };

    if let (Ok(main_hwnd), Ok(hud_hwnd)) = (main_win.hwnd(), hud_win.hwnd()) {
        unsafe {
            // Set `main` as the Win32 owner of `hud` so DWM always composites
            // `hud` above `main` while staying behind other focused apps.
            SetWindowLongPtrW(
                hud_hwnd.0 as HWND,
                GWLP_HWNDPARENT,
                main_hwnd.0 as isize,
            );
        }
    }

    // Closing the HUD window (e.g. Alt+F4 while HUD has focus) stops playback
    // and hides the reusable HUD rather than destroying it.
    let app_for_hud_close = app.clone();
    hud_win.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            crate::embedded::stop();
            hide(&app_for_hud_close);
        }
    });

    Some(hud_win)
}

#[cfg(target_os = "windows")]
fn sync_window_geometry(app: &AppHandle, keep_above: Option<bool>) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IsIconic, SetWindowPos, ShowWindow, HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST,
        SWP_NOACTIVATE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE,
    };

    let Some(main_win) = app.get_webview_window("main") else { return };
    let Some(hud_win) = app.get_webview_window(HUD_LABEL) else { return };
    let Ok(main_hwnd) = main_win.hwnd() else { return };
    let Ok(hud_hwnd) = hud_win.hwnd() else { return };

    unsafe {
        if IsIconic(main_hwnd.0 as HWND) != 0 {
            ShowWindow(hud_hwnd.0 as HWND, SW_HIDE);
            return;
        }
    }

    let Some((x, y, w, h)) = main_client_screen_rect(app) else { return };
    unsafe {
        let (insert_after, flags) = match keep_above {
            Some(true) => (HWND_TOPMOST, SWP_NOACTIVATE | SWP_SHOWWINDOW),
            Some(false) => (HWND_NOTOPMOST, SWP_NOACTIVATE | SWP_SHOWWINDOW),
            None => (HWND_TOP, SWP_NOACTIVATE | SWP_NOZORDER | SWP_SHOWWINDOW),
        };
        let _ = SetWindowPos(hud_hwnd.0 as HWND, insert_after, x, y, w, h, flags);
    }
}

/// Show the transparent HUD layered directly over `main` (X11 / Windows) or inside
/// `main`'s `gtk::Overlay` (Wayland).
pub fn show(app: &AppHandle) {
    HUD_ACTIVE.store(true, Ordering::Relaxed);
    if let Ok(mut snap) = SNAPSHOT.lock() {
        snap.active = true;
    }
    let _ = app.emit_to(target_label(), "hud-active", true);

    if is_inline() {
        crate::waygl::set_svelte_hud(app, true);
        return;
    }

    #[cfg(target_os = "windows")]
    {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(hud_win) = ensure_hud_window(&app_clone) else { return };
            sync_window_geometry(&app_clone, None);
            let _ = hud_win.show();
            let _ = hud_win.set_focus();
            sync_window_geometry(&app_clone, None);
        });
    }

    #[cfg(target_os = "linux")]
    {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::*;

            let Some(main_win) = app_clone.get_webview_window("main") else { return };
            let Some(hud_win) = ensure_hud_window(&app_clone) else { return };
            let Ok(main_gtk) = main_win.gtk_window() else { return };
            let Ok(hud_gtk) = hud_win.gtk_window() else { return };

            hud_gtk.set_transient_for(Some(&main_gtk));
            sync_window_geometry(&app_clone);
            let _ = hud_win.show();
            hud_gtk.show_all();
            hud_gtk.present();
            sync_window_geometry(&app_clone);

            // Second geometry pass after map in case the WM adjusted placement.
            let app_50 = app_clone.clone();
            gtk::glib::timeout_add_local_once(Duration::from_millis(50), move || {
                if HUD_ACTIVE.load(Ordering::Relaxed) {
                    sync_window_geometry(&app_50);
                }
            });
            let app_150 = app_clone.clone();
            gtk::glib::timeout_add_local_once(Duration::from_millis(150), move || {
                if HUD_ACTIVE.load(Ordering::Relaxed) {
                    sync_window_geometry(&app_150);
                }
            });
        });
    }
}

/// Hide the transparent HUD and restore focus to `main` (or `gl_area` on Wayland).
pub fn hide(app: &AppHandle) {
    HUD_ACTIVE.store(false, Ordering::Relaxed);
    if let Ok(mut snap) = SNAPSHOT.lock() {
        snap.active = false;
    }
    let _ = app.emit_to(target_label(), "hud-active", false);

    if is_inline() {
        crate::waygl::set_svelte_hud(app, false);
        return;
    }

    #[cfg(target_os = "windows")]
    {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(hud_win) = app_clone.get_webview_window(HUD_LABEL) {
                let _ = hud_win.set_always_on_top(false);
                let _ = hud_win.hide();
            }
            crate::waygl::focus_video_on_main_thread();
        });
    }

    #[cfg(target_os = "linux")]
    {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::*;

            if let Some(hud_win) = app_clone.get_webview_window(HUD_LABEL) {
                if let Ok(hud_gtk) = hud_win.gtk_window() {
                    hud_gtk.set_keep_above(false);
                    hud_gtk.hide();
                }
            }
            if let Some(main_win) = app_clone.get_webview_window("main") {
                if let Ok(main_gtk) = main_win.gtk_window() {
                    main_gtk.present();
                }
            }
        });
    }
}

/// Re-sync HUD geometry (e.g. after fullscreen or mini-player resize on `main`).
pub fn sync_geometry(app: &AppHandle, keep_above: Option<bool>) {
    if is_inline() {
        return;
    }
    #[cfg(target_os = "linux")]
    {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            use gtk::prelude::*;

            let Some(hud_win) = app_clone.get_webview_window(HUD_LABEL) else { return };
            let Ok(hud_gtk) = hud_win.gtk_window() else { return };

            if let Some(above) = keep_above {
                hud_gtk.set_keep_above(above);
            }
            if HUD_ACTIVE.load(Ordering::Relaxed) {
                sync_window_geometry(&app_clone);
                let app_later = app_clone.clone();
                gtk::glib::timeout_add_local_once(Duration::from_millis(80), move || {
                    if HUD_ACTIVE.load(Ordering::Relaxed) {
                        sync_window_geometry(&app_later);
                    }
                });
            }
        });
    }
    #[cfg(target_os = "windows")]
    {
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            crate::waygl::sync_video_bounds_on_main_thread(&app_clone);
            if HUD_ACTIVE.load(Ordering::Relaxed) {
                sync_window_geometry(&app_clone, keep_above);
            }
        });
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    {
        let _ = (app, keep_above);
    }
}
