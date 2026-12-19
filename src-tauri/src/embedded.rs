// Embedded mpv player for Linux.
//
// libmpv is loaded at run time with dlopen, so the app does not need mpv
// development headers. libmpv draws its video into the X11 app window (`wid`),
// and our Lua OSD (assets/osc.lua) renders the player interface natively.
//
// Performance design:
// - Event-driven property observation (`mpv_observe_property`) instead of
//   high-frequency polling.
// - Binary numeric property reads (`MPV_FORMAT_DOUBLE`) with zero allocations.
// - Cached script path, GLSL shader cache, and detected GPU context.
// - Seamless in-place `loadfile` switching between episodes without tearing
//   down the OpenGL context, audio device, or Lua VM.

use std::ffi::{c_char, c_int, c_uint, c_ulong, c_void, CStr, CString};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

pub(crate) type Handle = *mut c_void;

#[repr(C)]
pub(crate) struct Event {
    pub(crate) event_id: c_int,
    pub(crate) error: c_int,
    pub(crate) reply_userdata: u64,
    pub(crate) data: *mut c_void,
}

#[repr(C)]
pub(crate) struct EventEndFile {
    pub(crate) reason: c_int,
    pub(crate) error: c_int,
    pub(crate) playlist_entry_id: i64,
    pub(crate) playlist_insert_id: i64,
    pub(crate) playlist_insert_num_entries: c_int,
}

#[repr(C)]
pub(crate) struct EventProperty {
    pub(crate) name: *const c_char,
    pub(crate) format: c_int,
    pub(crate) data: *mut c_void,
}

pub(crate) const FORMAT_STRING: c_int = 1;
pub(crate) const FORMAT_FLAG: c_int = 3;
pub(crate) const FORMAT_DOUBLE: c_int = 5;

pub(crate) const EVENT_NONE: c_int = 0;
pub(crate) const EVENT_SHUTDOWN: c_int = 1;
pub(crate) const EVENT_END_FILE: c_int = 7;
pub(crate) const EVENT_FILE_LOADED: c_int = 8;
pub(crate) const EVENT_SEEK: c_int = 20;
pub(crate) const EVENT_PLAYBACK_RESTART: c_int = 21;
pub(crate) const EVENT_PROPERTY_CHANGE: c_int = 22;

pub(crate) const END_FILE_EOF: c_int = 0;
pub(crate) const END_FILE_STOP: c_int = 2;
pub(crate) const END_FILE_QUIT: c_int = 3;

// Observed property reply_userdata IDs.
const PROP_FULLSCREEN: u64 = 1;
const PROP_MINI: u64 = 2;
const PROP_COMMAND: u64 = 3;
const PROP_NEXT_REQ: u64 = 4;
const PROP_SUB_SEARCH: u64 = 5;
const PROP_PAUSE: u64 = 6;
const PROP_DURATION: u64 = 7;
const PROP_VOLUME: u64 = 8;
const PROP_SPEED: u64 = 9;
const PROP_HAS_NEXT: u64 = 10;
const PROP_MEDIA_TITLE: u64 = 11;
const PROP_DRAGGING: u64 = 12;

pub(crate) struct Api {
    pub(crate) create: unsafe extern "C" fn() -> Handle,
    pub(crate) initialize: unsafe extern "C" fn(Handle) -> c_int,
    pub(crate) set_option_string: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int,
    pub(crate) set_property_string: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int,
    pub(crate) command: unsafe extern "C" fn(Handle, *const *const c_char) -> c_int,
    pub(crate) command_string: unsafe extern "C" fn(Handle, *const c_char) -> c_int,
    pub(crate) get_property: unsafe extern "C" fn(Handle, *const c_char, c_int, *mut c_void) -> c_int,
    pub(crate) observe_property: unsafe extern "C" fn(Handle, u64, *const c_char, c_int) -> c_int,
    pub(crate) wait_event: unsafe extern "C" fn(Handle, f64) -> *mut Event,
    pub(crate) terminate_destroy: unsafe extern "C" fn(Handle),
    pub(crate) error_string: unsafe extern "C" fn(c_int) -> *const c_char,
}

// SAFETY: the pointers are only plain function addresses from libmpv.
unsafe impl Send for Api {}
unsafe impl Sync for Api {}

#[derive(Clone, Debug)]
pub struct SubtitleInput {
    pub url: String,
    pub title: String,
    pub lang: String,
    pub is_default: bool,
}

struct ActivePlayer {
    handle: usize,
    pending_subs: Vec<SubtitleInput>,
    autoplay_next: bool,
    switching: bool,
}

static API: OnceLock<Result<Api, String>> = OnceLock::new();
static CURRENT: Mutex<Option<ActivePlayer>> = Mutex::new(None);
static STOP_CV: Condvar = Condvar::new();
static OVERLAY_SCRIPT: OnceLock<String> = OnceLock::new();
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct RenderBackend {
    vo: &'static str,
    gpu_context: Option<&'static str>,
}

const RENDER_BACKENDS: &[RenderBackend] = &[
    RenderBackend {
        vo: "gpu",
        gpu_context: Some("x11egl"),
    },
    RenderBackend {
        vo: "gpu",
        gpu_context: Some("x11"),
    },
    RenderBackend {
        vo: "gpu",
        gpu_context: Some("auto"),
    },
    RenderBackend {
        vo: "x11",
        gpu_context: None,
    },
];

static WORKING_BACKEND: OnceLock<RenderBackend> = OnceLock::new();
static SAVED_WINDOW_SIZE: Mutex<Option<(u32, u32)>> = Mutex::new(None);

struct X11Api {
    open_display: unsafe extern "C" fn(*const c_char) -> *mut c_void,
    close_display: unsafe extern "C" fn(*mut c_void) -> c_int,
    query_pointer: unsafe extern "C" fn(
        *mut c_void,
        c_ulong,
        *mut c_ulong,
        *mut c_ulong,
        *mut c_int,
        *mut c_int,
        *mut c_int,
        *mut c_int,
        *mut c_uint,
    ) -> c_int,
}

unsafe impl Send for X11Api {}
unsafe impl Sync for X11Api {}

static X11_API: OnceLock<Option<X11Api>> = OnceLock::new();

fn load_x11() -> Option<&'static X11Api> {
    X11_API
        .get_or_init(|| unsafe {
            for name in ["libX11.so.6", "libX11.so"] {
                let Ok(c_name) = CString::new(name) else { continue };
                let lib = libc::dlopen(c_name.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
                if lib.is_null() {
                    continue;
                }
                let Some(open_display) = symbol(lib, "XOpenDisplay") else { continue };
                let Some(close_display) = symbol(lib, "XCloseDisplay") else { continue };
                let Some(query_pointer) = symbol(lib, "XQueryPointer") else { continue };
                return Some(X11Api {
                    open_display,
                    close_display,
                    query_pointer,
                });
            }
            None
        })
        .as_ref()
}

/// Poll live X11 pointer coordinates while a Lua OSD drag is active.
/// On XWayland / GTK embedded `wid`, mpv's `mouse-pos` can freeze during a
/// Button1 grab; `XQueryPointer` reads true window-relative coordinates at 60Hz.
fn spawn_drag_tracker(
    api: &'static Api,
    handle: SendHandle,
    xid: u64,
    active_flag: Arc<AtomicBool>,
) {
    let Some(x11) = load_x11() else { return };
    thread::Builder::new()
        .name("kino-x11-drag".to_string())
        .spawn(move || unsafe {
            let dpy = (x11.open_display)(std::ptr::null());
            if dpy.is_null() {
                return;
            }
            let mut last_x: i32 = i32::MIN;
            let mut last_y: i32 = i32::MIN;
            let mut saw_button = false;
            let started = Instant::now();

            while active_flag.load(Ordering::Relaxed) {
                let mut root: c_ulong = 0;
                let mut child: c_ulong = 0;
                let mut rx: c_int = 0;
                let mut ry: c_int = 0;
                let mut wx: c_int = 0;
                let mut wy: c_int = 0;
                let mut mask: c_uint = 0;

                let ok = (x11.query_pointer)(
                    dpy,
                    xid as c_ulong,
                    &mut root,
                    &mut child,
                    &mut rx,
                    &mut ry,
                    &mut wx,
                    &mut wy,
                    &mut mask,
                );
                if ok != 0 {
                    // Button1Mask is (1 << 8) = 0x100.
                    let btn1 = (mask & 0x100) != 0;
                    if btn1 {
                        saw_button = true;
                    } else if saw_button || started.elapsed() > Duration::from_millis(120) {
                        if active_flag.load(Ordering::Relaxed) {
                            if let Ok(slot) = CURRENT.lock() {
                                if slot.as_ref().map(|a| a.handle) == Some(handle.ptr() as usize) {
                                    let _ = set_property(api, handle.ptr(), DRAG_POS_KEY, "up");
                                }
                            }
                        }
                        break;
                    }
                    if wx != last_x || wy != last_y {
                        last_x = wx;
                        last_y = wy;
                        if active_flag.load(Ordering::Relaxed) {
                            if let Ok(slot) = CURRENT.lock() {
                                if slot.as_ref().map(|a| a.handle) == Some(handle.ptr() as usize) {
                                    let val = format!("{wx},{wy}");
                                    let _ = set_property(api, handle.ptr(), DRAG_POS_KEY, &val);
                                } else {
                                    break;
                                }
                            }
                        }
                    }
                }
                thread::sleep(Duration::from_millis(16));
            }
            (x11.close_display)(dpy);
        })
        .ok();
}

/// A raw libmpv handle that we may move to another thread.
#[derive(Clone, Copy)]
struct SendHandle(Handle);
unsafe impl Send for SendHandle {}

impl SendHandle {
    fn ptr(self) -> Handle {
        self.0
    }
}

unsafe fn symbol<T: Copy>(lib: *mut c_void, name: &str) -> Option<T> {
    let c_name = CString::new(name).ok()?;
    let pointer = libc::dlsym(lib, c_name.as_ptr());
    if pointer.is_null() {
        None
    } else {
        Some(std::mem::transmute_copy::<*mut c_void, T>(&pointer))
    }
}

pub(crate) fn load_api() -> Result<&'static Api, String> {
    match API.get_or_init(|| unsafe { open_library() }) {
        Ok(api) => Ok(api),
        Err(error) => Err(error.clone()),
    }
}

fn libmpv_candidates(override_path: Option<&str>) -> Vec<String> {
    let mut candidates = Vec::with_capacity(4);
    if let Some(path) = override_path.map(str::trim).filter(|p| !p.is_empty()) {
        candidates.push(path.to_string());
    }
    for name in ["libmpv.so.2", "libmpv.so.1", "libmpv.so"] {
        candidates.push(name.to_string());
    }
    candidates
}

unsafe fn open_library() -> Result<Api, String> {
    let mut last_error = String::new();
    let override_path = std::env::var("KINO_LIBMPV_PATH").ok();
    for name in libmpv_candidates(override_path.as_deref()) {
        let Ok(c_name) = CString::new(name.as_str()) else { continue };
        let lib = libc::dlopen(c_name.as_ptr(), libc::RTLD_NOW | libc::RTLD_GLOBAL);
        if lib.is_null() {
            last_error = format!("libmpv not found ({name})");
            continue;
        }

        let Some(create) = symbol(lib, "mpv_create") else {
            last_error = "libmpv has no mpv_create.".to_string();
            continue;
        };
        let Some(initialize) = symbol(lib, "mpv_initialize") else { continue };
        let Some(set_option_string) = symbol(lib, "mpv_set_option_string") else { continue };
        let Some(set_property_string) = symbol(lib, "mpv_set_property_string") else { continue };
        let Some(command) = symbol(lib, "mpv_command") else { continue };
        let Some(command_string) = symbol(lib, "mpv_command_string") else { continue };
        let Some(get_property) = symbol(lib, "mpv_get_property") else { continue };
        let Some(observe_property) = symbol(lib, "mpv_observe_property") else { continue };
        let Some(wait_event) = symbol(lib, "mpv_wait_event") else { continue };
        let Some(terminate_destroy) = symbol(lib, "mpv_terminate_destroy") else { continue };
        let Some(error_string) = symbol(lib, "mpv_error_string") else { continue };

        return Ok(Api {
            create,
            initialize,
            set_option_string,
            set_property_string,
            command,
            command_string,
            get_property,
            observe_property,
            wait_event,
            terminate_destroy,
            error_string,
        });
    }

    Err(format!(
        "libmpv is not installed on this computer ({last_error}). Install it via your package manager (Ubuntu/Debian: libmpv2, Fedora: mpv-libs, Arch: mpv, openSUSE: libmpv2) or use the Flatpak release."
    ))
}

fn error_text(api: &Api, code: c_int) -> String {
    unsafe {
        let pointer = (api.error_string)(code);
        if pointer.is_null() {
            format!("mpv error {code}")
        } else {
            CStr::from_ptr(pointer).to_string_lossy().into_owned()
        }
    }
}

pub(crate) fn set_option(api: &Api, handle: Handle, name: &str, value: &str) -> Result<(), String> {
    let c_name = CString::new(name).map_err(|err| err.to_string())?;
    let c_value = CString::new(value).map_err(|err| err.to_string())?;
    let code = unsafe { (api.set_option_string)(handle, c_name.as_ptr(), c_value.as_ptr()) };
    if code < 0 {
        return Err(format!("mpv option {name} failed: {}", error_text(api, code)));
    }
    Ok(())
}

pub(crate) fn set_property(api: &Api, handle: Handle, name: &str, value: &str) -> Result<(), String> {
    let c_name = CString::new(name).map_err(|err| err.to_string())?;
    let c_value = CString::new(value).map_err(|err| err.to_string())?;
    let code = unsafe { (api.set_property_string)(handle, c_name.as_ptr(), c_value.as_ptr()) };
    if code < 0 {
        return Err(format!("mpv property {name} failed: {}", error_text(api, code)));
    }
    Ok(())
}

pub(crate) fn send_command_args(api: &Api, handle: Handle, args: &[&str]) -> Result<(), String> {
    let c_args: Vec<CString> = args
        .iter()
        .map(|s| CString::new(*s).map_err(|err| err.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    let mut ptrs: Vec<*const c_char> = c_args.iter().map(|s| s.as_ptr()).collect();
    ptrs.push(std::ptr::null());
    let code = unsafe { (api.command)(handle, ptrs.as_ptr()) };
    if code < 0 {
        return Err(format!("mpv command failed: {}", error_text(api, code)));
    }
    Ok(())
}

pub(crate) fn send_command(api: &Api, handle: Handle, command: &str) -> Result<(), String> {
    let c_command = CString::new(command).map_err(|err| err.to_string())?;
    let code = unsafe { (api.command_string)(handle, c_command.as_ptr()) };
    if code < 0 {
        return Err(format!("mpv command failed: {}", error_text(api, code)));
    }
    Ok(())
}

pub(crate) fn observe(api: &Api, handle: Handle, id: u64, name: &str, format: c_int) {
    if let Ok(c_name) = CString::new(name) {
        unsafe {
            let _ = (api.observe_property)(handle, id, c_name.as_ptr(), format);
        }
    }
}

/// Read one mpv numeric property directly as f64 with zero heap allocation.
pub(crate) fn get_property_f64(api: &Api, handle: Handle, name: &CStr) -> Option<f64> {
    let mut val: f64 = 0.0;
    let code = unsafe {
        (api.get_property)(
            handle,
            name.as_ptr(),
            FORMAT_DOUBLE,
            (&mut val as *mut f64).cast::<c_void>(),
        )
    };
    if code == 0 && val.is_finite() {
        Some(val)
    } else {
        None
    }
}

unsafe fn prop_str(prop: &EventProperty) -> Option<String> {
    if prop.format != FORMAT_STRING || prop.data.is_null() {
        return None;
    }
    let ptr = *(prop.data as *const *const c_char);
    if ptr.is_null() {
        return None;
    }
    Some(
        CStr::from_ptr(ptr)
            .to_string_lossy()
            .trim()
            .trim_matches('"')
            .to_string(),
    )
}

unsafe fn prop_flag(prop: &EventProperty) -> Option<bool> {
    if prop.format != FORMAT_FLAG || prop.data.is_null() {
        return None;
    }
    Some(*(prop.data as *const c_int) != 0)
}

unsafe fn prop_f64(prop: &EventProperty) -> Option<f64> {
    if prop.format != FORMAT_DOUBLE || prop.data.is_null() {
        return None;
    }
    let v = *(prop.data as *const f64);
    if v.is_finite() { Some(v) } else { None }
}

const FULLSCREEN_KEY: &str = "user-data/jf/fullscreen";
const TITLE_KEY: &str = "user-data/jf/title";
const SUBTITLE_KEY: &str = "user-data/jf/subtitle";
const MODE_KEY: &str = "user-data/jf/playback-mode";
const PALETTE_KEY: &str = "user-data/jf/palette";
const HAS_NEXT_KEY: &str = "user-data/jf/has-next";
const NEXT_TITLE_KEY: &str = "user-data/jf/next-title";
const NEXT_SUBTITLE_KEY: &str = "user-data/jf/next-subtitle";
const NEXT_REQ_KEY: &str = "user-data/jf/next";
const LOADING_NEXT_KEY: &str = "user-data/jf/loading-next";
const SEGMENTS_KEY: &str = "user-data/jf/segments";
const SUB_SEARCH_KEY: &str = "user-data/jf/sub-search";
const COMMAND_KEY: &str = "user-data/jf/command";
const MINI_KEY: &str = "user-data/jf/mini";
const REDUCE_MOTION_KEY: &str = "user-data/jf/reduce-motion";
const DRAGGING_KEY: &str = "user-data/jf/dragging";
const DRAG_POS_KEY: &str = "user-data/jf/drag-pos";

/// Write one user-data value on the running player.
pub fn set_user_data(key: &str, value: &str) -> Result<(), String> {
    if !matches!(
        key,
        "sub-results"
            | "command"
            | "has-next"
            | "next-title"
            | "next-subtitle"
            | "segments"
            | "palette"
            | "reduce-motion"
    ) {
        return Err(format!("Unknown player property: {key}"));
    }
    let api = load_api()?;
    let slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
    let active = slot
        .as_ref()
        .ok_or_else(|| "The player is not running.".to_string())?;
    let handle = active.handle as Handle;
    let full_key = format!("user-data/jf/{key}");
    set_property(api, handle, &full_key, value)
}

pub(crate) fn apply_fullscreen(app: &AppHandle, wanted: Option<bool>) {
    use tauri::Manager;

    if let Some(window) = app.get_webview_window("main") {
        let target = wanted.unwrap_or(false);
        if window.is_fullscreen().unwrap_or(false) != target {
            let _ = window.set_fullscreen(target);
        }
    }
}

/// Compact always-on-top mini-player window, preserving the previous window size.
pub(crate) fn apply_mini(app: &AppHandle, wanted: bool) {
    use tauri::Manager;
    use tauri::{LogicalSize, PhysicalSize, Size};

    let Some(window) = app.get_webview_window("main") else { return };
    if wanted {
        if window.is_fullscreen().unwrap_or(false) {
            return;
        }
        if let Ok(size) = window.inner_size() {
            if size.width > 520 && size.height > 300 {
                if let Ok(mut saved) = SAVED_WINDOW_SIZE.lock() {
                    *saved = Some((size.width, size.height));
                }
            }
        }
        let _ = window.set_always_on_top(true);
        let _ = window.set_size(Size::Logical(LogicalSize {
            width: 480.0,
            height: 270.0,
        }));
    } else {
        let _ = window.set_always_on_top(false);
        let restore = SAVED_WINDOW_SIZE.lock().ok().and_then(|mut s| s.take());
        if let Some((width, height)) = restore {
            let _ = window.set_size(Size::Physical(PhysicalSize { width, height }));
        } else {
            let _ = window.set_size(Size::Logical(LogicalSize {
                width: 1180.0,
                height: 760.0,
            }));
        }
    }
}

/// Send a command to the running player (used by MPRIS / remote control).
pub fn player_command(command: &str) -> Result<(), String> {
    let api = load_api()?;
    let slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
    let active = slot
        .as_ref()
        .ok_or_else(|| "The player is not running.".to_string())?;
    send_command(api, active.handle as Handle, command)
}

/// Ask the player to advance to the next item.
pub fn request_next() {
    if let (Ok(api), Ok(slot)) = (load_api(), CURRENT.lock()) {
        if let Some(active) = slot.as_ref() {
            let _ = set_property(api, active.handle as Handle, NEXT_REQ_KEY, "1");
        }
    }
}

/// libmpv refuses to start when LC_NUMERIC is not "C".
pub(crate) fn force_c_numeric_locale() {
    unsafe {
        libc::setlocale(libc::LC_NUMERIC, c"C".as_ptr());
    }
}

/// Write the control bar script to the cache folder once per app start.
fn overlay_script(app: &AppHandle) -> Option<&'static str> {
    if let Some(path) = OVERLAY_SCRIPT.get() {
        return Some(path.as_str());
    }
    use tauri::Manager;
    let dir = app.path().app_cache_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    let path = dir.join("osc.lua");
    std::fs::write(&path, include_str!("../assets/osc.lua")).ok()?;
    let text = path.to_string_lossy().into_owned();
    let _ = OVERLAY_SCRIPT.set(text);
    OVERLAY_SCRIPT.get().map(String::as_str)
}

fn shader_cache_dir(app: &AppHandle) -> Option<String> {
    use tauri::Manager;
    let dir = app.path().app_cache_dir().ok()?.join("mpv-shaders");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.to_string_lossy().into_owned())
}

/// The X11 id of the app window. Video is drawn into this window.
pub fn window_xid(window: &tauri::window::Window) -> Result<u64, String> {
    let gtk_window = window
        .gtk_window()
        .map_err(|err| format!("Cannot get the app window: {err}"))?;
    gtk_xid(&gtk_window)
}

/// The X11 id of a GTK window.
pub fn gtk_xid(gtk_window: &gtk::ApplicationWindow) -> Result<u64, String> {
    use gdkx11::X11Window;
    use gtk::prelude::*;

    let gdk_window = gtk_window
        .window()
        .ok_or_else(|| "The app window is not shown yet.".to_string())?;
    let x11_window: X11Window = gdk_window
        .downcast()
        .map_err(|_| "The app window is not an X11 window.".to_string())?;
    let xid = x11_window.xid();
    if xid == 0 {
        return Err("The app window has no X11 id. Start the app with GDK_BACKEND=x11.".to_string());
    }
    Ok(xid)
}

/// Stop the current player if running, waiting cleanly on a Condvar.
fn stop_current(api: &Api) {
    let mut slot = match CURRENT.lock() {
        Ok(s) => s,
        Err(_) => return,
    };
    if let Some(active) = slot.as_ref() {
        let _ = send_command(api, active.handle as Handle, "quit");
        let deadline = Instant::now() + Duration::from_secs(5);
        while slot.is_some() {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let wait = deadline - now;
            match STOP_CV.wait_timeout(slot, wait) {
                Ok((guard, res)) => {
                    slot = guard;
                    if res.timed_out() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    }
}

pub struct StartOptions<'a> {
    pub xid: u64,
    pub url: &'a str,
    pub title: &'a str,
    pub subtitle: Option<&'a str>,
    pub palette: Option<&'a str>,
    pub playback_mode: Option<&'a str>,
    pub has_next: bool,
    pub next_title: Option<&'a str>,
    pub next_subtitle: Option<&'a str>,
    pub autoplay_next: bool,
    pub reduce_motion: bool,
    pub start_seconds: f64,
    pub subtitles: &'a [SubtitleInput],
    pub segments: Option<&'a str>,
    pub subtitle_scale: Option<f64>,
    pub subtitle_position: Option<f64>,
    pub subtitle_background: Option<&'a str>,
    pub audio_lang: Option<&'a str>,
    pub subtitle_lang: Option<&'a str>,
    #[allow(dead_code)]
    pub item_id: Option<&'a str>,
    #[allow(dead_code)]
    pub series_id: Option<&'a str>,
    pub poster_url: Option<&'a str>,
    pub reuse: bool,
}

fn apply_item_metadata(api: &Api, handle: Handle, opts: &StartOptions<'_>) {
    let _ = set_property(api, handle, NEXT_REQ_KEY, "0");
    let _ = set_property(api, handle, LOADING_NEXT_KEY, "0");
    let _ = set_property(api, handle, HAS_NEXT_KEY, if opts.has_next { "1" } else { "0" });
    let _ = set_property(api, handle, NEXT_TITLE_KEY, opts.next_title.unwrap_or(""));
    let _ = set_property(api, handle, NEXT_SUBTITLE_KEY, opts.next_subtitle.unwrap_or(""));
    let _ = set_property(api, handle, TITLE_KEY, opts.title);
    let _ = set_property(api, handle, SUBTITLE_KEY, opts.subtitle.unwrap_or(""));
    let _ = set_property(
        api,
        handle,
        MODE_KEY,
        opts.playback_mode.unwrap_or("Direct Play"),
    );
    let _ = set_property(api, handle, PALETTE_KEY, opts.palette.unwrap_or(""));
    let _ = set_property(api, handle, SEGMENTS_KEY, opts.segments.unwrap_or(""));
    let _ = set_property(
        api,
        handle,
        REDUCE_MOTION_KEY,
        if opts.reduce_motion { "1" } else { "0" },
    );
    let _ = set_property(api, handle, "force-media-title", opts.title);
    let _ = set_property(api, handle, "title", opts.title);
}

fn attach_external_subtitles(api: &Api, handle: Handle, subs: &[SubtitleInput]) {
    let mut selected_any = false;
    for sub in subs {
        let mode = if sub.is_default && !selected_any {
            selected_any = true;
            "select"
        } else {
            "auto"
        };
        if !sub.title.is_empty() || !sub.lang.is_empty() {
            let _ = send_command_args(
                api,
                handle,
                &["sub-add", &sub.url, mode, &sub.title, &sub.lang],
            );
        } else {
            let _ = send_command_args(api, handle, &["sub-add", &sub.url, mode]);
        }
    }
}

/// Try to hot-swap the active mpv instance to a new item without tearing down
/// OpenGL, audio, or Lua. Returns `Ok(true)` if swapped in-place.
fn try_reuse_active(api: &Api, opts: &StartOptions<'_>) -> Result<bool, String> {
    let mut slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
    let Some(active) = slot.as_mut() else {
        return Ok(false);
    };
    let handle = active.handle as Handle;
    active.switching = true;
    active.autoplay_next = opts.autoplay_next;
    active.pending_subs = opts.subtitles.to_vec();

    // Update start offset for the new file before loadfile.
    if opts.start_seconds > 5.0 {
        let _ = set_property(api, handle, "start", &format!("{:.0}", opts.start_seconds));
    } else {
        let _ = set_property(api, handle, "start", "none");
    }

    apply_item_metadata(api, handle, opts);

    crate::mpris::set_item(crate::mpris::ItemSnapshot {
        id: opts.item_id.unwrap_or(opts.url).to_string(),
        title: opts.title.to_string(),
        subtitle: opts.subtitle.unwrap_or("").to_string(),
        art: opts.poster_url.unwrap_or("").to_string(),
    });

    if let Err(err) = send_command_args(api, handle, &["loadfile", opts.url, "replace"]) {
        active.switching = false;
        return Err(err);
    }
    // Ensure playback is unpaused when advancing to the next item.
    let _ = set_property(api, handle, "pause", "no");
    Ok(true)
}

/// Start playback inside the window with this X11 id.
pub fn start(app: AppHandle, options: &StartOptions<'_>) -> Result<(), String> {
    let api = load_api()?;

    if options.reuse && try_reuse_active(api, options)? {
        return Ok(());
    }

    stop_current(api);
    force_c_numeric_locale();

    // Reuse the detected working render backend so subsequent plays skip
    // probing failed contexts.
    if let Some(&backend) = WORKING_BACKEND.get() {
        if start_with_backend(api, &app, options, backend).is_ok() {
            return Ok(());
        }
    }

    let mut last_error = String::new();
    for &backend in RENDER_BACKENDS {
        match start_with_backend(api, &app, options, backend) {
            Ok(()) => {
                let _ = WORKING_BACKEND.set(backend);
                return Ok(());
            }
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

fn start_with_backend(
    api: &'static Api,
    app: &AppHandle,
    opts: &StartOptions<'_>,
    backend: RenderBackend,
) -> Result<(), String> {
    use tauri::Manager;

    let app = app.clone();
    let initial_fullscreen = app
        .get_webview_window("main")
        .and_then(|window| window.is_fullscreen().ok())
        .unwrap_or(false);

    unsafe {
        let handle = (api.create)();
        if handle.is_null() {
            return Err("mpv could not start.".to_string());
        }

        let setup = (|| -> Result<(), String> {
            set_option(api, handle, "wid", &opts.xid.to_string())?;
            if let Some(gpu_context) = backend.gpu_context {
                set_option(api, handle, "gpu-context", gpu_context)?;
            }
            set_option(api, handle, "config", "no")?;
            set_option(api, handle, "terminal", "no")?;
            // Keep mpv alive between playlist replacements; our event loop controls quit.
            set_option(api, handle, "idle", "yes")?;
            set_option(api, handle, "osc", "no")?;
            set_option(api, handle, "osd-bar", "no")?;
            set_option(api, handle, "load-scripts", "yes")?;
            if let Some(script) = overlay_script(&app) {
                set_option(api, handle, "scripts", script)?;
            }
            set_option(api, handle, "cursor-autohide", "1200")?;
            set_option(api, handle, "window-dragging", "no")?;
            set_option(api, handle, "input-default-bindings", "yes")?;
            set_option(api, handle, "input-vo-keyboard", "yes")?;
            set_option(api, handle, "force-window", "yes")?;
            set_option(api, handle, "keep-open", "no")?;
            set_option(api, handle, "hr-seek", "yes")?;
            set_option(api, handle, "hr-seek-framedrop", "yes")?;
            set_option(api, handle, "audio-pitch-correction", "yes")?;

            // Hardware decoding + renderer tuning.
            set_option(api, handle, "vo", backend.vo)?;
            if backend.vo == "gpu" {
                set_option(api, handle, "gpu-api", "opengl")?;
                let _ = set_option(api, handle, "gpu-shader-cache", "yes");
                if let Some(cache_dir) = shader_cache_dir(&app) {
                    let _ = set_option(api, handle, "gpu-shader-cache-dir", &cache_dir);
                }
                let _ = set_option(api, handle, "dither-depth", "auto");
                // Fast, high-quality HDR tone mapping on OpenGL.
                set_option(api, handle, "tone-mapping", "bt.2390")?;
                set_option(api, handle, "hdr-compute-peak", "no")?;
            }
            set_option(api, handle, "hwdec", "auto-safe")?;
            let _ = set_option(api, handle, "hwdec-codecs", "all");
            let _ = set_option(api, handle, "hwdec-software-fallback", "yes");
            set_option(api, handle, "vd-lavc-threads", "0")?;

            // Network resilience & high-bitrate 4K read-ahead buffer.
            set_option(api, handle, "cache", "yes")?;
            set_option(api, handle, "cache-secs", "30")?;
            set_option(api, handle, "demuxer-readahead-secs", "30")?;
            set_option(api, handle, "demuxer-max-bytes", "256MiB")?;
            set_option(api, handle, "demuxer-max-back-bytes", "64MiB")?;
            set_option(api, handle, "stream-buffer-size", "1MiB")?;
            let _ = set_option(api, handle, "cache-pause-initial", "yes");
            let _ = set_option(api, handle, "cache-pause-wait", "1.5");
            let _ = set_option(api, handle, "network-timeout", "15");
            let _ = set_option(
                api,
                handle,
                "stream-lavf-o",
                "reconnect=1,reconnect_streamed=1,reconnect_delay_max=5",
            );

            // Subtitles & external audio isolation.
            set_option(api, handle, "sub-auto", "no")?;
            set_option(api, handle, "audio-file-auto", "no")?;
            if let Some(scale) = opts.subtitle_scale {
                if (scale - 1.0).abs() > 0.001 {
                    let _ = set_option(api, handle, "sub-scale", &format!("{scale:.2}"));
                }
            }
            if let Some(pos) = opts.subtitle_position {
                if (pos - 100.0).abs() > 0.01 {
                    let _ = set_option(api, handle, "sub-pos", &format!("{pos:.0}"));
                }
            }
            match opts.subtitle_background.unwrap_or("shadow") {
                "box" => {
                    let _ = set_option(api, handle, "sub-back-color", "#A0000000");
                    let _ = set_option(api, handle, "sub-border-size", "2");
                }
                "none" => {
                    let _ = set_option(api, handle, "sub-back-color", "#00000000");
                    let _ = set_option(api, handle, "sub-border-size", "0");
                    let _ = set_option(api, handle, "sub-shadow-offset", "0");
                }
                _ => {
                    let _ = set_option(api, handle, "sub-back-color", "#00000000");
                    let _ = set_option(api, handle, "sub-shadow-offset", "1.5");
                    let _ = set_option(api, handle, "sub-shadow-color", "#B0000000");
                }
            }

            set_option(api, handle, "ytdl", "no")?;
            set_option(api, handle, "title", opts.title)?;
            set_option(api, handle, "force-media-title", opts.title)?;
            set_option(api, handle, "audio-client-name", "Kino")?;

            if let Some(lang) = opts.audio_lang {
                if !lang.is_empty() {
                    let _ = set_option(api, handle, "alang", lang);
                }
            }
            if let Some(lang) = opts.subtitle_lang {
                if !lang.is_empty() {
                    let _ = set_option(api, handle, "slang", lang);
                    let _ = set_option(api, handle, "subs-with-matching-audio", "yes");
                }
            }
            if opts.start_seconds > 5.0 {
                set_option(api, handle, "start", &format!("{:.0}", opts.start_seconds))?;
            }

            let code = (api.initialize)(handle);
            if code < 0 {
                return Err(format!("mpv could not start: {}", error_text(api, code)));
            }
            Ok(())
        })();

        if let Err(err) = setup {
            (api.terminate_destroy)(handle);
            return Err(err);
        }

        let _ = send_command(api, handle, "keybind ESC quit");
        let _ = set_property(
            api,
            handle,
            FULLSCREEN_KEY,
            if initial_fullscreen { "1" } else { "0" },
        );
        let _ = set_property(api, handle, MINI_KEY, "0");
        let _ = set_property(api, handle, COMMAND_KEY, "");
        let _ = set_property(api, handle, DRAGGING_KEY, "0");
        let _ = set_property(api, handle, DRAG_POS_KEY, "");
        apply_item_metadata(api, handle, opts);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_always_on_top(false);
        }

        // Register event-driven property observers so the event loop never polls.
        observe(api, handle, PROP_FULLSCREEN, FULLSCREEN_KEY, FORMAT_STRING);
        observe(api, handle, PROP_MINI, MINI_KEY, FORMAT_STRING);
        observe(api, handle, PROP_COMMAND, COMMAND_KEY, FORMAT_STRING);
        observe(api, handle, PROP_NEXT_REQ, NEXT_REQ_KEY, FORMAT_STRING);
        observe(api, handle, PROP_SUB_SEARCH, SUB_SEARCH_KEY, FORMAT_STRING);
        observe(api, handle, PROP_PAUSE, "pause", FORMAT_FLAG);
        observe(api, handle, PROP_DURATION, "duration", FORMAT_DOUBLE);
        observe(api, handle, PROP_VOLUME, "volume", FORMAT_DOUBLE);
        observe(api, handle, PROP_SPEED, "speed", FORMAT_DOUBLE);
        observe(api, handle, PROP_HAS_NEXT, HAS_NEXT_KEY, FORMAT_STRING);
        observe(api, handle, PROP_MEDIA_TITLE, "media-title", FORMAT_STRING);
        observe(api, handle, PROP_DRAGGING, DRAGGING_KEY, FORMAT_STRING);

        if let Err(err) = send_command_args(api, handle, &["loadfile", opts.url, "replace"]) {
            (api.terminate_destroy)(handle);
            return Err(err);
        }

        *CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())? = Some(ActivePlayer {
            handle: handle as usize,
            pending_subs: opts.subtitles.to_vec(),
            autoplay_next: opts.autoplay_next,
            switching: false,
        });

        let send_handle = SendHandle(handle);
        let xid = opts.xid;
        let item_id = opts.item_id.unwrap_or(opts.url).to_string();
        let item_title = opts.title.to_string();
        let item_subtitle = opts.subtitle.unwrap_or("").to_string();
        let item_art = opts.poster_url.unwrap_or("").to_string();
        let initial_has_next = opts.has_next;

        thread::Builder::new()
            .name("kino-mpv-events".to_string())
            .spawn(move || {
                let handle = send_handle.ptr();
                let mut fullscreen: Option<bool> = Some(initial_fullscreen);
                let mut mini = false;
                let mut last_pos: f64 = 0.0;
                let mut last_dur: f64 = 0.0;
                let mut last_paused = false;
                let mut last_volume: f64 = 100.0;
                let mut last_speed: f64 = 1.0;
                let mut last_has_next = initial_has_next;
                let mut last_title = item_title.clone();
                let mut reached_eof = false;
                let mut loaded = false;
                let mut last_report = Instant::now();
                let mut last_sub_search = String::new();
                let mut last_command = String::new();
                let mut drag_flag: Option<Arc<AtomicBool>> = None;

                crate::mpris::set_item(crate::mpris::ItemSnapshot {
                    id: item_id,
                    title: item_title,
                    subtitle: item_subtitle,
                    art: item_art,
                });

                let push_mpris = |title: &str,
                                  dur: f64,
                                  pos: f64,
                                  vol: f64,
                                  rate: f64,
                                  paused: bool,
                                  has_next: bool,
                                  event: Option<&'static str>| {
                    crate::mpris::set_state(crate::mpris::MediaSnapshot {
                        title: title.to_string(),
                        length: dur,
                        position: pos,
                        volume: vol,
                        rate,
                        paused,
                        has_next,
                        event,
                    });
                };

                loop {
                    // Event-driven wake-up; 1s timeout keeps last_pos fresh & drives
                    // 10-second Jellyfin progress heartbeats with minimal wake-ups.
                    let event = (api.wait_event)(handle, 1.0);
                    if event.is_null() {
                        break;
                    }
                    let ev = &*event;

                    match ev.event_id {
                        EVENT_NONE => {
                            if let Some(pos) = get_property_f64(api, handle, c"time-pos") {
                                last_pos = pos;
                            }
                        }
                        EVENT_SHUTDOWN => break,
                        EVENT_FILE_LOADED => {
                            loaded = true;
                            reached_eof = false;
                            if let Some(pos) = get_property_f64(api, handle, c"time-pos") {
                                last_pos = pos;
                            } else {
                                last_pos = 0.0;
                            }
                            if let Some(dur) = get_property_f64(api, handle, c"duration") {
                                last_dur = dur;
                            }

                            // Attach external subtitles once the file is loaded so they
                            // never block the first video frame.
                            let subs = CURRENT
                                .lock()
                                .ok()
                                .and_then(|mut slot| {
                                    slot.as_mut().map(|a| {
                                        a.switching = false;
                                        std::mem::take(&mut a.pending_subs)
                                    })
                                })
                                .unwrap_or_default();
                            if !subs.is_empty() {
                                attach_external_subtitles(api, handle, &subs);
                            }
                            let _ = set_property(api, handle, LOADING_NEXT_KEY, "0");

                            let _ = app.emit("player-started", ());
                            push_mpris(
                                &last_title,
                                last_dur,
                                last_pos,
                                last_volume,
                                last_speed,
                                last_paused,
                                last_has_next,
                                Some("loaded"),
                            );
                            last_report = Instant::now();
                        }
                        EVENT_SEEK | EVENT_PLAYBACK_RESTART => {
                            if let Some(pos) = get_property_f64(api, handle, c"time-pos") {
                                last_pos = pos;
                            }
                            if loaded && last_dur > 0.0 {
                                push_mpris(
                                    &last_title,
                                    last_dur,
                                    last_pos,
                                    last_volume,
                                    last_speed,
                                    last_paused,
                                    last_has_next,
                                    None,
                                );
                            }
                        }
                        EVENT_END_FILE => {
                            let reason = if ev.data.is_null() {
                                END_FILE_EOF
                            } else {
                                (*(ev.data as *const EventEndFile)).reason
                            };

                            if reason == END_FILE_STOP {
                                // Triggered by in-place `loadfile ... replace` — stay alive.
                                let is_switching = CURRENT
                                    .lock()
                                    .ok()
                                    .and_then(|s| s.as_ref().map(|a| a.switching))
                                    .unwrap_or(false);
                                if is_switching {
                                    continue;
                                }
                            }

                            if reason == END_FILE_EOF {
                                reached_eof = true;
                                if last_dur > 0.0 {
                                    last_pos = last_dur;
                                }
                                let autoplay = CURRENT
                                    .lock()
                                    .ok()
                                    .and_then(|s| s.as_ref().map(|a| a.autoplay_next))
                                    .unwrap_or(false);
                                if last_has_next && autoplay {
                                    let _ = set_property(api, handle, LOADING_NEXT_KEY, "1");
                                    let _ = app.emit(
                                        "player-next-requested",
                                        (last_pos, last_dur, loaded, true),
                                    );
                                    continue;
                                }
                            }

                            if reason != END_FILE_QUIT {
                                let _ = send_command(api, handle, "quit");
                            }
                        }
                        EVENT_PROPERTY_CHANGE => {
                            if ev.data.is_null() {
                                continue;
                            }
                            let prop = &*(ev.data as *const EventProperty);
                            match ev.reply_userdata {
                                PROP_FULLSCREEN => {
                                    if let Some(v) = prop_str(prop) {
                                        let wanted = v == "1";
                                        if fullscreen != Some(wanted) {
                                            fullscreen = Some(wanted);
                                            apply_fullscreen(&app, Some(wanted));
                                        }
                                    }
                                }
                                PROP_MINI => {
                                    if let Some(v) = prop_str(prop) {
                                        let wanted_mini = v == "1";
                                        if wanted_mini != mini {
                                            mini = wanted_mini;
                                            apply_mini(&app, mini);
                                        }
                                    }
                                }
                                PROP_COMMAND => {
                                    if let Some(cmd) = prop_str(prop) {
                                        if cmd != last_command {
                                            last_command = cmd.clone();
                                            if !cmd.is_empty() {
                                                let _ = send_command(api, handle, &cmd);
                                                let _ = set_property(api, handle, COMMAND_KEY, "");
                                            }
                                        }
                                    }
                                }
                                PROP_NEXT_REQ => {
                                    if let Some(v) = prop_str(prop) {
                                        if v == "1" {
                                            if let Some(pos) =
                                                get_property_f64(api, handle, c"time-pos")
                                            {
                                                last_pos = pos;
                                            }
                                            let _ = set_property(api, handle, NEXT_REQ_KEY, "0");
                                            if last_has_next {
                                                let _ = set_property(
                                                    api,
                                                    handle,
                                                    LOADING_NEXT_KEY,
                                                    "1",
                                                );
                                                let _ = app.emit(
                                                    "player-next-requested",
                                                    (last_pos, last_dur, loaded, false),
                                                );
                                            }
                                        }
                                    }
                                }
                                PROP_SUB_SEARCH => {
                                    if let Some(token) = prop_str(prop) {
                                        if token != last_sub_search {
                                            last_sub_search = token;
                                            if !last_sub_search.is_empty() {
                                                let _ =
                                                    app.emit("subtitle-search", &last_sub_search);
                                            }
                                        }
                                    }
                                }
                                PROP_PAUSE => {
                                    if let Some(paused) = prop_flag(prop) {
                                        if paused != last_paused {
                                            last_paused = paused;
                                            if let Some(pos) =
                                                get_property_f64(api, handle, c"time-pos")
                                            {
                                                last_pos = pos;
                                            }
                                            if loaded && last_dur > 0.0 {
                                                let _ = app.emit(
                                                    "player-progress",
                                                    (last_pos, last_dur, last_paused),
                                                );
                                                push_mpris(
                                                    &last_title,
                                                    last_dur,
                                                    last_pos,
                                                    last_volume,
                                                    last_speed,
                                                    last_paused,
                                                    last_has_next,
                                                    None,
                                                );
                                            }
                                        }
                                    }
                                }
                                PROP_DURATION => {
                                    if let Some(dur) = prop_f64(prop) {
                                        last_dur = dur;
                                    }
                                }
                                PROP_VOLUME => {
                                    if let Some(vol) = prop_f64(prop) {
                                        last_volume = vol;
                                        if loaded {
                                            push_mpris(
                                                &last_title,
                                                last_dur,
                                                last_pos,
                                                last_volume,
                                                last_speed,
                                                last_paused,
                                                last_has_next,
                                                None,
                                            );
                                        }
                                    }
                                }
                                PROP_SPEED => {
                                    if let Some(sp) = prop_f64(prop) {
                                        last_speed = sp;
                                        if loaded {
                                            push_mpris(
                                                &last_title,
                                                last_dur,
                                                last_pos,
                                                last_volume,
                                                last_speed,
                                                last_paused,
                                                last_has_next,
                                                None,
                                            );
                                        }
                                    }
                                }
                                PROP_HAS_NEXT => {
                                    if let Some(v) = prop_str(prop) {
                                        last_has_next = v == "1";
                                        if loaded {
                                            push_mpris(
                                                &last_title,
                                                last_dur,
                                                last_pos,
                                                last_volume,
                                                last_speed,
                                                last_paused,
                                                last_has_next,
                                                None,
                                            );
                                        }
                                    }
                                }
                                PROP_MEDIA_TITLE => {
                                    if let Some(title) = prop_str(prop) {
                                        if !title.is_empty() {
                                            last_title = title;
                                        }
                                    }
                                }
                                PROP_DRAGGING => {
                                    if let Some(v) = prop_str(prop) {
                                        let want = v == "1";
                                        if want {
                                            if drag_flag.is_none() {
                                                let flag = Arc::new(AtomicBool::new(true));
                                                drag_flag = Some(flag.clone());
                                                spawn_drag_tracker(api, send_handle, xid, flag);
                                            }
                                        } else if let Some(flag) = drag_flag.take() {
                                            flag.store(false, Ordering::Relaxed);
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                        _ => {}
                    }

                    if loaded && last_report.elapsed() >= Duration::from_secs(10) && last_dur > 0.0
                    {
                        if let Some(pos) = get_property_f64(api, handle, c"time-pos") {
                            last_pos = pos;
                        }
                        last_report = Instant::now();
                        let _ = app.emit("player-progress", (last_pos, last_dur, last_paused));
                        push_mpris(
                            &last_title,
                            last_dur,
                            last_pos,
                            last_volume,
                            last_speed,
                            last_paused,
                            last_has_next,
                            None,
                        );
                    }
                }

                if reached_eof && last_dur > 0.0 {
                    last_pos = last_dur;
                }

                if let Some(flag) = drag_flag.take() {
                    flag.store(false, Ordering::Relaxed);
                }

                crate::mpris::stopped();
                if mini {
                    apply_mini(&app, false);
                }

                destroy_handle(api, handle);
                apply_fullscreen(&app, Some(initial_fullscreen));
                let _ = app.emit("player-closed", (last_pos, last_dur, false, loaded));
            })
            .map_err(|err| format!("Could not start player thread: {err}"))?;
    }

    Ok(())
}

/// Tear down one mpv handle while keeping the handle slot locked, so no
/// command from another thread can race with `mpv_terminate_destroy`.
pub(crate) fn destroy_handle(api: &Api, handle: Handle) {
    match CURRENT.lock() {
        Ok(mut slot) => {
            unsafe { (api.terminate_destroy)(handle) };
            if slot.as_ref().map(|a| a.handle) == Some(handle as usize) {
                *slot = None;
                STOP_CV.notify_all();
            }
        }
        Err(_) => unsafe { (api.terminate_destroy)(handle) },
    }
}

/// Ask the running player to stop. Non-blocking; the event loop emits `player-closed`.
pub fn stop() {
    if let (Ok(api), Ok(slot)) = (load_api(), CURRENT.lock()) {
        if let Some(active) = slot.as_ref() {
            let _ = send_command(api, active.handle as Handle, "quit");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn libmpv_candidates_default_order() {
        assert_eq!(
            libmpv_candidates(None),
            vec!["libmpv.so.2", "libmpv.so.1", "libmpv.so"]
        );
        assert_eq!(
            libmpv_candidates(Some("   ")),
            vec!["libmpv.so.2", "libmpv.so.1", "libmpv.so"]
        );
    }

    #[test]
    fn libmpv_candidates_prepends_override() {
        assert_eq!(
            libmpv_candidates(Some("/custom/libmpv.so.2")),
            vec![
                "/custom/libmpv.so.2",
                "libmpv.so.2",
                "libmpv.so.1",
                "libmpv.so"
            ]
        );
    }

    #[test]
    fn render_backends_prefer_gpu_then_software_fallback() {
        assert_eq!(RENDER_BACKENDS[0].vo, "gpu");
        assert_eq!(RENDER_BACKENDS[0].gpu_context, Some("x11egl"));
        assert_eq!(RENDER_BACKENDS.last().unwrap().vo, "x11");
        assert_eq!(RENDER_BACKENDS.last().unwrap().gpu_context, None);
    }
}
