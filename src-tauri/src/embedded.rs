// Embedded mpv player for Linux.
//
// libmpv is loaded at run time with dlopen, so the app does not need mpv
// development headers. libmpv draws its video into the X11 app window (`wid`),
// and a transparent Svelte HUD window (src-tauri/src/hud.rs) renders the player
// interface on top, synced via Rust Tauri IPC.
// (Previously, Lua OSD assets/osc.lua rendered the player interface natively.)
//
// Performance design:
// - Event-driven property observation (`mpv_observe_property`) instead of
//   high-frequency polling.
// - Binary numeric property reads (`MPV_FORMAT_DOUBLE`) with zero allocations.
// - Cached GLSL shader cache and detected GPU context.
// - Seamless in-place `loadfile` switching between episodes without tearing
//   down the OpenGL context or audio device.

#[cfg(target_os = "linux")]
use std::ffi::{c_uint, c_ulong};
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

use crate::hud;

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
const PROP_MEDIA_TITLE: u64 = 11;
const PROP_DRAGGING: u64 = 12;
const PROP_MUTE: u64 = 13;
const PROP_SID: u64 = 14;
const PROP_AID: u64 = 15;
const PROP_SUB_DELAY: u64 = 16;
const PROP_SUB_SCALE: u64 = 17;
const PROP_BUFFERING: u64 = 18;
const PROP_TRACK_LIST: u64 = 20;
const PROP_VIDEO_W: u64 = 21;
const PROP_VIDEO_H: u64 = 22;
const PROP_VIDEO_PRIMARIES: u64 = 23;
const PROP_HWDEC: u64 = 24;
const PROP_HUD_SWITCH: u64 = 25;
const PROP_HUD_VISIBLE: u64 = 26;
const PROP_SUB_POS: u64 = 27;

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
    pub(crate) free: unsafe extern "C" fn(*mut c_void),
    pub(crate) render: Option<crate::waygl::RenderApi>,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HudMode {
    Svelte,
    Lua,
}

impl HudMode {
    pub fn from_str(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("lua") => Self::Lua,
            _ => Self::Svelte,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Svelte => "svelte",
            Self::Lua => "lua",
        }
    }
}

#[derive(Clone, Debug)]
struct LuaMetaCache {
    title: String,
    subtitle: String,
    palette: String,
    playback_mode: String,
    has_next: bool,
    next_title: String,
    next_subtitle: String,
    segments: String,
    reduce_motion: bool,
}

struct ActivePlayer {
    app: AppHandle,
    handle: usize,
    embedded: bool,
    pending_subs: Vec<SubtitleInput>,
    autoplay_next: bool,
    loaded: bool,
    switching: bool,
    next_pending: bool,
    has_next: bool,
    fullscreen: bool,
    mini: bool,
    playback_mode: String,
    hud_mode: HudMode,
    lua_loaded: bool,
    lua_meta: LuaMetaCache,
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

#[cfg(target_os = "linux")]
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

#[cfg(target_os = "linux")]
const WAYLAND_RENDER_BACKENDS: &[RenderBackend] = &[
    RenderBackend {
        vo: "libmpv",
        gpu_context: None,
    },
    RenderBackend {
        vo: "gpu",
        gpu_context: Some("wayland"),
    },
    RenderBackend {
        vo: "gpu",
        gpu_context: Some("auto"),
    },
    RenderBackend {
        vo: "wlshm",
        gpu_context: None,
    },
];

#[cfg(target_os = "macos")]
const MACOS_RENDER_BACKENDS: &[RenderBackend] = &[RenderBackend {
    vo: "libmpv",
    gpu_context: None,
}];

#[cfg(target_os = "windows")]
const WINDOWS_RENDER_BACKENDS: &[RenderBackend] = &[
    RenderBackend {
        vo: "gpu",
        gpu_context: Some("d3d11"),
    },
    RenderBackend {
        vo: "gpu",
        gpu_context: Some("auto"),
    },
    RenderBackend {
        vo: "direct3d",
        gpu_context: None,
    },
];

static WORKING_BACKEND: OnceLock<RenderBackend> = OnceLock::new();
static SAVED_WINDOW_SIZE: Mutex<Option<(u32, u32)>> = Mutex::new(None);

#[cfg(target_os = "linux")]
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

#[cfg(target_os = "linux")]
unsafe impl Send for X11Api {}
#[cfg(target_os = "linux")]
unsafe impl Sync for X11Api {}

#[cfg(target_os = "linux")]
static X11_API: OnceLock<Option<X11Api>> = OnceLock::new();

#[cfg(target_os = "linux")]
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
#[cfg(target_os = "linux")]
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
    crate::dynlib::symbol(lib, name)
}

pub(crate) fn load_api() -> Result<&'static Api, String> {
    match API.get_or_init(|| unsafe { open_library() }) {
        Ok(api) => Ok(api),
        Err(error) => Err(error.clone()),
    }
}

#[cfg(target_os = "linux")]
fn libmpv_candidates(override_path: Option<&str>, appdir: Option<&str>) -> Vec<String> {
    let mut candidates = Vec::with_capacity(7);
    if let Some(path) = override_path.map(str::trim).filter(|p| !p.is_empty()) {
        candidates.push(path.to_string());
    }
    if let Some(dir) = appdir.map(str::trim).filter(|p| !p.is_empty()) {
        let base = dir.trim_end_matches('/');
        for name in ["libmpv.so.2", "libmpv.so.1", "libmpv.so"] {
            candidates.push(format!("{base}/usr/lib/{name}"));
        }
    }
    for name in ["libmpv.so.2", "libmpv.so.1", "libmpv.so"] {
        candidates.push(name.to_string());
    }
    candidates
}

#[cfg(target_os = "macos")]
fn libmpv_candidates(override_path: Option<&str>, _appdir: Option<&str>) -> Vec<String> {
    let mut candidates = Vec::with_capacity(14);
    if let Some(path) = override_path.map(str::trim).filter(|p| !p.is_empty()) {
        candidates.push(path.to_string());
    }
    // Bundled inside Kino.app/Contents/Frameworks
    if let Ok(exe) = std::env::current_exe() {
        if let Some(frameworks) = exe.parent().and_then(|p| p.parent()).map(|p| p.join("Frameworks")) {
            for name in ["libmpv.2.dylib", "libmpv.dylib"] {
                candidates.push(frameworks.join(name).to_string_lossy().into_owned());
            }
        }
    }
    for path in [
        "/opt/homebrew/lib/libmpv.2.dylib",
        "/opt/homebrew/lib/libmpv.dylib",
        "/usr/local/lib/libmpv.2.dylib",
        "/usr/local/lib/libmpv.dylib",
        "/Applications/mpv.app/Contents/MacOS/lib/libmpv.2.dylib",
        "/Applications/mpv.app/Contents/MacOS/lib/libmpv.dylib",
        "/Applications/IINA.app/Contents/Frameworks/libmpv.2.dylib",
        "/Applications/IINA.app/Contents/Frameworks/libmpv.1.dylib",
        "libmpv.2.dylib",
        "libmpv.dylib",
    ] {
        candidates.push(path.to_string());
    }
    candidates
}

#[cfg(target_os = "windows")]
fn libmpv_candidates(override_path: Option<&str>, _appdir: Option<&str>) -> Vec<String> {
    let mut candidates = Vec::with_capacity(10);
    if let Some(path) = override_path.map(str::trim).filter(|p| !p.is_empty()) {
        candidates.push(path.to_string());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in ["libmpv-2.dll", "mpv-2.dll", "mpv-1.dll"] {
                candidates.push(dir.join(name).to_string_lossy().into_owned());
            }
        }
    }
    for name in ["libmpv-2.dll", "mpv-2.dll", "mpv-1.dll"] {
        candidates.push(name.to_string());
    }
    candidates
}

unsafe fn open_library() -> Result<Api, String> {
    let mut last_error = String::new();
    let override_path = std::env::var("KINO_LIBMPV_PATH").ok();
    let appdir = std::env::var("APPDIR").ok();
    for name in libmpv_candidates(override_path.as_deref(), appdir.as_deref()) {
        let lib = crate::dynlib::open(&name, true);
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
        let Some(free) = symbol(lib, "mpv_free") else { continue };

        let render = match (
            symbol(lib, "mpv_render_context_create"),
            symbol(lib, "mpv_render_context_set_update_callback"),
            symbol(lib, "mpv_render_context_update"),
            symbol(lib, "mpv_render_context_render"),
            symbol(lib, "mpv_render_context_report_swap"),
            symbol(lib, "mpv_render_context_free"),
        ) {
            (
                Some(create),
                Some(set_update_callback),
                Some(update),
                Some(render),
                Some(report_swap),
                Some(free),
            ) => Some(crate::waygl::RenderApi {
                create,
                set_update_callback,
                update,
                render,
                report_swap,
                free,
            }),
            _ => None,
        };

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
            free,
            render,
        });
    }

    #[cfg(target_os = "macos")]
    return Err(format!(
        "libmpv is not installed on this Mac ({last_error}). Install mpv (e.g. `brew install mpv` or mpv.app / IINA.app) or set KINO_LIBMPV_PATH=/path/to/libmpv.2.dylib."
    ));
    #[cfg(target_os = "windows")]
    return Err(format!(
        "libmpv-2.dll was not found ({last_error}). Reinstall Kino or set KINO_LIBMPV_PATH=C:\\path\\to\\libmpv-2.dll."
    ));
    #[cfg(target_os = "linux")]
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

/// Read one mpv string property (or JSON-encoded node property) and free the
/// libmpv allocation cleanly.
pub(crate) fn get_property_string(api: &Api, handle: Handle, name: &CStr) -> Option<String> {
    let mut ptr: *mut c_char = std::ptr::null_mut();
    let code = unsafe {
        (api.get_property)(
            handle,
            name.as_ptr(),
            FORMAT_STRING,
            (&mut ptr as *mut *mut c_char).cast::<c_void>(),
        )
    };
    if code != 0 || ptr.is_null() {
        return None;
    }
    let out = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
    unsafe { (api.free)(ptr.cast::<c_void>()) };
    Some(out)
}

fn parse_track_list(json: &str) -> Vec<hud::TrackInfo> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(json) else {
        return Vec::new();
    };
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    let mut tracks = Vec::new();
    for entry in arr {
        if entry.get("albumart").and_then(|v| v.as_bool()).unwrap_or(false) {
            continue;
        }
        let kind = entry.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if kind != "sub" && kind != "audio" {
            continue;
        }
        let id = entry.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        let title = entry
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let lang = entry
            .get("lang")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let codec = entry
            .get("codec")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let selected = entry
            .get("selected")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let is_default = entry
            .get("default")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let forced = entry
            .get("forced")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let external = entry
            .get("external")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let channels = entry.get("demux-channel-count").and_then(|v| v.as_i64());
        tracks.push(hud::TrackInfo {
            id,
            kind: kind.to_string(),
            title,
            lang,
            codec,
            selected,
            is_default,
            forced,
            external,
            channels,
        });
    }
    tracks
}

fn normalize_chapter_title(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    if let Some(rest) = s.strip_prefix('[') {
        if let Some((inside, after)) = rest.split_once(']') {
            s = format!("{} {}", inside.trim(), after.trim()).trim().to_string();
        }
    }
    if let Some(after_ch) = s.strip_prefix("chapter") {
        let trimmed = after_ch.trim_start();
        let digits_len = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits_len > 0 {
            let tail = trimmed[digits_len..].trim_start();
            if let Some(stripped) = tail
                .strip_prefix(':')
                .or_else(|| tail.strip_prefix('.'))
                .or_else(|| tail.strip_prefix('-'))
                .or_else(|| tail.strip_prefix(')'))
            {
                s = stripped.trim().to_string();
            }
        }
    } else {
        let digits_len = s.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits_len > 0 {
            let tail = s[digits_len..].trim_start();
            if let Some(stripped) = tail
                .strip_prefix(':')
                .or_else(|| tail.strip_prefix('.'))
                .or_else(|| tail.strip_prefix('-'))
                .or_else(|| tail.strip_prefix(')'))
            {
                s = stripped.trim().to_string();
            }
        }
    }
    s
}

fn starts_with_token(title: &str, token: &str) -> bool {
    if let Some(rest) = title.strip_prefix(token) {
        rest.is_empty()
            || rest.starts_with(' ')
            || rest.starts_with(':')
            || rest.starts_with('-')
            || rest.starts_with('/')
            || rest.starts_with('(')
    } else {
        false
    }
}

fn classify_chapter_kind(raw_title: &str) -> Option<&'static str> {
    let title = normalize_chapter_title(raw_title);
    if title.is_empty() {
        return None;
    }
    if starts_with_token(&title, "recap")
        || starts_with_token(&title, "episode recap")
        || starts_with_token(&title, "previously")
        || starts_with_token(&title, "previously on")
        || starts_with_token(&title, "last time on")
        || starts_with_token(&title, "story so far")
        || title.ends_with(" recap")
    {
        return Some("recap");
    }
    if starts_with_token(&title, "intro")
        || starts_with_token(&title, "introduction")
        || starts_with_token(&title, "intro credits")
        || starts_with_token(&title, "opening")
        || starts_with_token(&title, "title sequence")
        || starts_with_token(&title, "main title")
        || starts_with_token(&title, "main titles")
        || starts_with_token(&title, "theme song")
        || starts_with_token(&title, "op")
        || (title.starts_with("op")
            && title[2..]
                .split(|c: char| !c.is_ascii_alphanumeric())
                .next()
                .is_some_and(|tok| !tok.is_empty() && tok.chars().all(|c| c.is_ascii_digit())))
        || title.ends_with(" opening")
        || title.ends_with(" intro")
    {
        return Some("intro");
    }
    if starts_with_token(&title, "outro")
        || starts_with_token(&title, "ending")
        || starts_with_token(&title, "end credits")
        || starts_with_token(&title, "closing credits")
        || starts_with_token(&title, "end title")
        || starts_with_token(&title, "end titles")
        || starts_with_token(&title, "credits")
        || starts_with_token(&title, "ed")
        || (title.starts_with("ed")
            && title[2..]
                .split(|c: char| !c.is_ascii_alphanumeric())
                .next()
                .is_some_and(|tok| !tok.is_empty() && tok.chars().all(|c| c.is_ascii_digit())))
        || title.ends_with(" ending")
        || title.ends_with(" outro")
    {
        return Some("outro");
    }
    if starts_with_token(&title, "preview")
        || starts_with_token(&title, "episode preview")
        || starts_with_token(&title, "teaser")
        || starts_with_token(&title, "next episode")
        || starts_with_token(&title, "next time")
        || starts_with_token(&title, "next week")
    {
        return Some("preview");
    }
    None
}

fn canonical_segment_group(kind: &str) -> &str {
    match kind {
        "intro" | "opening" => "intro",
        "outro" | "credits" | "ending" => "outro",
        other => other,
    }
}

fn merge_segments(
    existing: &[hud::SegmentInfo],
    detected: Vec<hud::SegmentInfo>,
) -> Option<Vec<hud::SegmentInfo>> {
    if detected.is_empty() {
        return None;
    }
    let mut merged = existing.to_vec();
    let mut added = false;
    for seg in detected {
        let group = canonical_segment_group(&seg.kind);
        let already_covered = existing
            .iter()
            .any(|e| canonical_segment_group(&e.kind) == group);
        if !already_covered {
            merged.push(seg);
            added = true;
        }
    }
    if added {
        merged.sort_by(|a, b| a.start.total_cmp(&b.start));
        Some(merged)
    } else {
        None
    }
}

fn parse_chapter_segments(json: &str, duration: f64) -> Vec<hud::SegmentInfo> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(json) else {
        return Vec::new();
    };
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (idx, entry) in arr.iter().enumerate() {
        let title = entry.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let Some(kind) = classify_chapter_kind(title) else {
            continue;
        };
        let Some(start) = entry.get("time").and_then(|v| v.as_f64()) else {
            continue;
        };
        if !start.is_finite() || start < 0.0 {
            continue;
        }
        let end = arr
            .get(idx + 1)
            .and_then(|next| next.get("time"))
            .and_then(|v| v.as_f64())
            .filter(|&t| t.is_finite() && t > start)
            .unwrap_or(duration);
        if !(end > start) {
            continue;
        }
        // Skip unusually long chapters (> 8 minutes) to avoid false positives.
        if end - start > 480.0 {
            continue;
        }
        out.push(hud::SegmentInfo {
            kind: kind.to_string(),
            start,
            end,
        });
    }
    out
}

fn format_segments_for_lua(segments: &[hud::SegmentInfo]) -> String {
    segments
        .iter()
        .map(|s| format!("{}:{:.2}:{:.2}", s.kind, s.start, s.end))
        .collect::<Vec<_>>()
        .join(";")
}

fn is_hdr_primaries(primaries: &str) -> bool {
    matches!(
        primaries,
        "bt.2020" | "pq" | "hlg" | "st2084" | "dolbyvision"
    )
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
const LOADING_NEXT_KEY: &str = "user-data/jf/loading-next";
const SEGMENTS_KEY: &str = "user-data/jf/segments";
const SUB_SEARCH_KEY: &str = "user-data/jf/sub-search";
const COMMAND_KEY: &str = "user-data/jf/command";
const MINI_KEY: &str = "user-data/jf/mini";
const REDUCE_MOTION_KEY: &str = "user-data/jf/reduce-motion";
const DRAGGING_KEY: &str = "user-data/jf/dragging";
const DRAG_POS_KEY: &str = "user-data/jf/drag-pos";
const NEXT_REQ_KEY: &str = "user-data/jf/next";
const LUA_ENABLED_KEY: &str = "user-data/jf/lua-enabled";
const HUD_SWITCH_KEY: &str = "user-data/jf/hud-switch";
const HUD_VISIBLE_KEY: &str = "user-data/jf/hud-visible";

fn write_lua_meta(api: &Api, handle: Handle, meta: &LuaMetaCache, fullscreen: bool, mini: bool) {
    let _ = set_property(api, handle, LOADING_NEXT_KEY, "0");
    let _ = set_property(api, handle, HAS_NEXT_KEY, if meta.has_next { "1" } else { "0" });
    let _ = set_property(api, handle, NEXT_TITLE_KEY, &meta.next_title);
    let _ = set_property(api, handle, NEXT_SUBTITLE_KEY, &meta.next_subtitle);
    let _ = set_property(api, handle, TITLE_KEY, &meta.title);
    let _ = set_property(api, handle, SUBTITLE_KEY, &meta.subtitle);
    let _ = set_property(api, handle, MODE_KEY, &meta.playback_mode);
    let _ = set_property(api, handle, PALETTE_KEY, &meta.palette);
    let _ = set_property(api, handle, SEGMENTS_KEY, &meta.segments);
    let _ = set_property(
        api,
        handle,
        REDUCE_MOTION_KEY,
        if meta.reduce_motion { "1" } else { "0" },
    );
    let _ = set_property(api, handle, FULLSCREEN_KEY, if fullscreen { "1" } else { "0" });
    let _ = set_property(api, handle, MINI_KEY, if mini { "1" } else { "0" });
}

/// Write one user-data value on the running player (routes to both Svelte HUD
/// and Lua OSC when loaded).
pub fn set_user_data(app: &AppHandle, key: &str, value: &str) -> Result<(), String> {
    match key {
        "sub-results" => {
            hud::deliver_sub_results(app, value);
        }
        "has-next" => {
            let has = value == "1";
            if let Ok(mut slot) = CURRENT.lock() {
                if let Some(active) = slot.as_mut() {
                    active.has_next = has;
                    active.lua_meta.has_next = has;
                }
            }
            hud::update_next_meta(app, Some(has), None, None);
        }
        "next-title" => {
            if let Ok(mut slot) = CURRENT.lock() {
                if let Some(active) = slot.as_mut() {
                    active.lua_meta.next_title = value.to_string();
                }
            }
            hud::update_next_meta(app, None, Some(value.to_string()), None);
        }
        "next-subtitle" => {
            if let Ok(mut slot) = CURRENT.lock() {
                if let Some(active) = slot.as_mut() {
                    active.lua_meta.next_subtitle = value.to_string();
                }
            }
            hud::update_next_meta(app, None, None, Some(value.to_string()));
        }
        "theme" => {
            hud::update_theme(app, value.to_string());
            return Ok(());
        }
        "palette" => {
            if let Ok(mut slot) = CURRENT.lock() {
                if let Some(active) = slot.as_mut() {
                    active.lua_meta.palette = value.to_string();
                }
            }
        }
        "reduce-motion" => {
            if let Ok(mut slot) = CURRENT.lock() {
                if let Some(active) = slot.as_mut() {
                    active.lua_meta.reduce_motion = value == "1";
                }
            }
        }
        "command" => {
            return player_command(value);
        }
        _ => {}
    }

    if matches!(
        key,
        "sub-results"
            | "has-next"
            | "next-title"
            | "next-subtitle"
            | "segments"
            | "palette"
            | "reduce-motion"
    ) {
        if let (Ok(api), Ok(slot)) = (load_api(), CURRENT.lock()) {
            if let Some(active) = slot.as_ref() {
                if active.lua_loaded {
                    let full_key = format!("user-data/jf/{key}");
                    let _ = set_property(api, active.handle as Handle, &full_key, value);
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn apply_fullscreen(app: &AppHandle, wanted: Option<bool>) {
    use tauri::Manager;

    if let Some(window) = app.get_webview_window("main") {
        let target = wanted.unwrap_or(false);
        if window.is_fullscreen().unwrap_or(false) != target {
            let _ = window.set_fullscreen(target);
        }
    }
    hud::sync_geometry(app, None);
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
    hud::sync_geometry(app, Some(wanted));
}

/// Toggle fullscreen on `main` (embedded X11) or mpv's own window (Wayland).
pub fn toggle_fullscreen(app: &AppHandle) -> Result<bool, String> {
    let (target, is_embedded, handle) = {
        let mut slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
        let active = slot
            .as_mut()
            .ok_or_else(|| "The player is not running.".to_string())?;
        active.fullscreen = !active.fullscreen;
        if active.embedded && active.fullscreen && active.mini {
            active.mini = false;
            apply_mini(app, false);
        }
        (active.fullscreen, active.embedded, active.handle as Handle)
    };
    if is_embedded {
        apply_fullscreen(app, Some(target));
    } else if let Ok(api) = load_api() {
        let _ = set_property(api, handle, "fullscreen", if target { "yes" } else { "no" });
    }
    let mut snap = hud::get_snapshot().state;
    snap.fullscreen = target;
    if target {
        snap.mini = false;
    }
    hud::publish_state(app, snap);
    Ok(target)
}

/// Toggle compact always-on-top mini-player on `main` and sync the Svelte HUD.
pub fn toggle_mini(app: &AppHandle) -> Result<bool, String> {
    let target = {
        let mut slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
        let active = slot
            .as_mut()
            .ok_or_else(|| "The player is not running.".to_string())?;
        if active.fullscreen {
            active.fullscreen = false;
            apply_fullscreen(app, Some(false));
        }
        active.mini = !active.mini;
        active.mini
    };
    apply_mini(app, target);
    let mut snap = hud::get_snapshot().state;
    snap.mini = target;
    if target {
        snap.fullscreen = false;
    }
    hud::publish_state(app, snap);
    Ok(target)
}

/// Send a command to the running player (used by Svelte HUD / MPRIS / remote control).
pub fn player_command(command: &str) -> Result<(), String> {
    let api = load_api()?;
    let slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
    let active = slot
        .as_ref()
        .ok_or_else(|| "The player is not running.".to_string())?;
    send_command(api, active.handle as Handle, command)
}

/// Set one mpv property safely (no command-string quoting hazards).
pub fn set_player_property(app: &AppHandle, name: &str, value: &str) -> Result<(), String> {
    let api = load_api()?;
    let res = {
        let slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
        let active = slot
            .as_ref()
            .ok_or_else(|| "The player is not running.".to_string())?;
        set_property(api, active.handle as Handle, name, value)
    };
    if res.is_ok() && hud::is_inline() {
        crate::waygl::queue_render(app);
    }
    res
}

/// Attach and select an external subtitle URL safely via `mpv_command`.
pub fn add_subtitle(url: &str, title: &str, lang: &str) -> Result<(), String> {
    let api = load_api()?;
    let slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
    let active = slot
        .as_ref()
        .ok_or_else(|| "The player is not running.".to_string())?;
    let handle = active.handle as Handle;
    if !title.is_empty() || !lang.is_empty() {
        send_command_args(api, handle, &["sub-add", url, "select", title, lang])
    } else {
        send_command_args(api, handle, &["sub-add", url, "select"])
    }
}

/// Read live stream & engine telemetry on demand when the HUD info panel is open.
pub fn get_telemetry() -> Result<hud::HudTelemetry, String> {
    let api = load_api()?;
    let slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
    let active = slot
        .as_ref()
        .ok_or_else(|| "The player is not running.".to_string())?;
    let handle = active.handle as Handle;

    let video_width = get_property_f64(api, handle, c"video-params/w").unwrap_or(0.0) as i64;
    let video_height = get_property_f64(api, handle, c"video-params/h").unwrap_or(0.0) as i64;
    let video_codec = get_property_string(api, handle, c"video-codec").unwrap_or_default();
    let primaries = get_property_string(api, handle, c"video-params/primaries").unwrap_or_default();
    let sig_peak = get_property_f64(api, handle, c"video-params/sig-peak").unwrap_or(0.0);
    let is_hdr = is_hdr_primaries(&primaries) || sig_peak > 1.2;
    let hwdec_current = get_property_string(api, handle, c"hwdec-current").unwrap_or_default();
    let est_fps = get_property_f64(api, handle, c"estimated-vf-fps").unwrap_or(0.0);
    let container_fps = get_property_f64(api, handle, c"container-fps").unwrap_or(0.0);
    let fps = if est_fps > 0.0 && est_fps < 1000.0 {
        est_fps
    } else if container_fps > 0.0 && container_fps < 1000.0 {
        container_fps
    } else {
        0.0
    };
    let audio_codec = get_property_string(api, handle, c"audio-codec").unwrap_or_default();
    let audio_channels =
        get_property_string(api, handle, c"audio-params/channels").unwrap_or_default();
    let audio_sample_rate =
        get_property_f64(api, handle, c"audio-params/samplerate").unwrap_or(0.0) as i64;
    let cache_dur = get_property_f64(api, handle, c"demuxer-cache-duration").unwrap_or(0.0);
    let dropped_frames = get_property_f64(api, handle, c"frame-drop-count").unwrap_or(0.0) as i64;
    let avsync = get_property_f64(api, handle, c"avsync").unwrap_or(0.0);
    let speed = get_property_f64(api, handle, c"speed").unwrap_or(1.0);
    let sub_delay = get_property_f64(api, handle, c"sub-delay").unwrap_or(0.0);

    Ok(hud::HudTelemetry {
        mode: active.playback_mode.clone(),
        video_width,
        video_height,
        video_codec,
        is_hdr,
        hwdec_current,
        fps,
        audio_codec,
        audio_channels,
        audio_sample_rate,
        cache_dur,
        dropped_frames,
        avsync,
        speed,
        sub_delay,
    })
}

/// Ask the player to advance to the next item in the queue.
/// Returns `true` if a next-episode transition was started.
pub fn request_next() -> bool {
    request_next_inner(false)
}

fn request_next_inner(from_eof: bool) -> bool {
    let (app, handle, lua_loaded, loaded) = {
        let Ok(mut slot) = CURRENT.lock() else {
            return false;
        };
        let Some(active) = slot.as_mut() else {
            return false;
        };
        if !active.has_next || active.switching || active.next_pending {
            return false;
        }
        if from_eof && !active.autoplay_next {
            return false;
        }
        active.next_pending = true;
        (
            active.app.clone(),
            active.handle as Handle,
            active.lua_loaded,
            active.loaded,
        )
    };

    let snap_state = hud::get_snapshot().state;
    let (mut pos, dur) = if let Ok(api) = load_api() {
        if lua_loaded {
            let _ = set_property(api, handle, LOADING_NEXT_KEY, "1");
        }
        let pos = get_property_f64(api, handle, c"time-pos").unwrap_or(snap_state.pos);
        let dur = get_property_f64(api, handle, c"duration").unwrap_or(snap_state.dur);
        (pos, dur)
    } else {
        (snap_state.pos, snap_state.dur)
    };
    if from_eof && dur > 0.0 {
        pos = dur;
    }

    hud::set_loading_next(&app, true);
    let _ = app.emit_to("main", "player-next-requested", (pos, dur, loaded, from_eof));
    true
}

/// libmpv refuses to start when LC_NUMERIC is not "C".
pub(crate) fn force_c_numeric_locale() {
    crate::dynlib::force_c_numeric_locale();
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

/// Update whether the Svelte HUD controls are currently visible.
/// When hidden, the mpv event loop drops to 1 Hz and skips time-pos IPC
/// repaints; when shown again, a fresh snapshot is pushed immediately.
pub fn set_hud_visibility(app: &AppHandle, visible: bool) {
    let was = hud::controls_visible();
    hud::set_controls_visible(visible);
    if hud::is_active() {
        hud::set_cursor_hidden(app, !visible);
    }
    if visible && !was {
        if let (Ok(api), Ok(slot)) = (load_api(), CURRENT.lock()) {
            if let Some(active) = slot.as_ref() {
                if active.hud_mode == HudMode::Svelte {
                    let handle = active.handle as Handle;
                    let mut state = hud::get_snapshot().state;
                    if let Some(pos) = get_property_f64(api, handle, c"time-pos") {
                        state.pos = pos;
                    }
                    if let Some(cache) = get_property_f64(api, handle, c"demuxer-cache-duration") {
                        state.cache_dur = cache;
                    }
                    state.fullscreen = active.fullscreen;
                    state.mini = active.mini;
                    hud::publish_state(app, state);
                }
            }
        }
    }
}

/// Switch live between the Svelte HUD overlay and the native Lua OSC HUD
/// without restarting playback.
pub fn set_hud_mode(app: &AppHandle, mode_raw: &str) -> Result<String, String> {
    let requested = HudMode::from_str(Some(mode_raw));
    let api = load_api()?;

    let (target, handle, need_load_lua, lua_meta, fullscreen, mini) = {
        let mut slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
        let active = slot
            .as_mut()
            .ok_or_else(|| "The player is not running.".to_string())?;
        let effective = if active.embedded {
            requested
        } else {
            HudMode::Lua
        };
        active.hud_mode = effective;
        let need_load = effective == HudMode::Lua && !active.lua_loaded;
        if need_load {
            active.lua_loaded = true;
        }
        (
            effective,
            active.handle as Handle,
            need_load,
            active.lua_meta.clone(),
            active.fullscreen,
            active.mini,
        )
    };

    match target {
        HudMode::Lua => {
            write_lua_meta(api, handle, &lua_meta, fullscreen, mini);
            let _ = set_property(api, handle, HUD_SWITCH_KEY, "");
            let _ = set_property(api, handle, LUA_ENABLED_KEY, "1");
            let _ = set_property(api, handle, "cursor-autohide", "1200");
            if need_load_lua {
                if let Some(script) = overlay_script(app) {
                    let _ = send_command_args(api, handle, &["load-script", script]);
                }
            }
            hud::set_controls_visible(false);
            hud::set_cursor_hidden(app, false);
            hud::hide(app);
        }
        HudMode::Svelte => {
            let _ = set_property(api, handle, LUA_ENABLED_KEY, "0");
            let _ = set_property(api, handle, HUD_SWITCH_KEY, "");
            let _ = set_property(api, handle, "cursor-autohide", "no");

            let mut state = hud::get_snapshot().state;
            if let Some(pos) = get_property_f64(api, handle, c"time-pos") {
                state.pos = pos;
            }
            if let Some(dur) = get_property_f64(api, handle, c"duration") {
                state.dur = dur;
            }
            if let Some(cache) = get_property_f64(api, handle, c"demuxer-cache-duration") {
                state.cache_dur = cache;
            }
            state.fullscreen = fullscreen;
            state.mini = mini;
            hud::set_controls_visible(true);
            hud::set_cursor_hidden(app, false);
            hud::publish_state(app, state);
            if let Some(json) = get_property_string(api, handle, c"track-list") {
                hud::publish_tracks(app, parse_track_list(&json));
            }
            hud::show(app);
        }
    }

    let mode_str = target.as_str().to_string();
    let _ = app.emit_to("main", "player-hud-mode", &mode_str);
    Ok(mode_str)
}

fn shader_cache_dir(app: &AppHandle) -> Option<String> {
    use tauri::Manager;
    let dir = app.path().app_cache_dir().ok()?.join("mpv-shaders");
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.to_string_lossy().into_owned())
}

/// The X11 id of the app window. Video is drawn into this window.
#[cfg(target_os = "linux")]
pub fn window_xid(window: &tauri::window::Window) -> Result<u64, String> {
    let gtk_window = window
        .gtk_window()
        .map_err(|err| format!("Cannot get the app window: {err}"))?;
    gtk_xid(&gtk_window)
}

/// The X11 id of a GTK window.
#[cfg(target_os = "linux")]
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
    pub xid: Option<u64>,
    pub url: &'a str,
    pub title: &'a str,
    pub subtitle: Option<&'a str>,
    // UNUSED (Lua OSC ASS palette):
    #[allow(dead_code)]
    pub palette: Option<&'a str>,
    pub theme: Option<&'a str>,
    pub backdrop: Option<&'a str>,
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
    pub subtitle_delay: f64,
    pub audio_lang: Option<&'a str>,
    pub subtitle_lang: Option<&'a str>,
    pub item_id: Option<&'a str>,
    #[allow(dead_code)]
    pub series_id: Option<&'a str>,
    pub poster_url: Option<&'a str>,
    pub reuse: bool,
    pub hud_mode: HudMode,
}

fn build_lua_meta(opts: &StartOptions<'_>) -> LuaMetaCache {
    LuaMetaCache {
        title: opts.title.to_string(),
        subtitle: opts.subtitle.unwrap_or("").to_string(),
        palette: opts.palette.unwrap_or("").to_string(),
        playback_mode: opts.playback_mode.unwrap_or("Direct Play").to_string(),
        has_next: opts.has_next,
        next_title: opts.next_title.unwrap_or("").to_string(),
        next_subtitle: opts.next_subtitle.unwrap_or("").to_string(),
        segments: opts.segments.unwrap_or("").to_string(),
        reduce_motion: opts.reduce_motion,
    }
}

fn build_hud_meta(opts: &StartOptions<'_>) -> hud::HudMeta {
    hud::HudMeta {
        item_id: opts.item_id.unwrap_or("").to_string(),
        title: opts.title.to_string(),
        subtitle: opts.subtitle.unwrap_or("").to_string(),
        playback_mode: opts.playback_mode.unwrap_or("Direct Play").to_string(),
        has_next: opts.has_next,
        next_title: opts.next_title.unwrap_or("").to_string(),
        next_subtitle: opts.next_subtitle.unwrap_or("").to_string(),
        segments: hud::parse_segments(opts.segments),
        theme: opts.theme.unwrap_or("mono").to_string(),
        reduce_motion: opts.reduce_motion,
        backdrop: opts.backdrop.unwrap_or("").to_string(),
    }
}

fn apply_item_metadata(
    app: &AppHandle,
    api: &Api,
    handle: Handle,
    opts: &StartOptions<'_>,
    sync_lua: bool,
) {
    let _ = set_property(api, handle, NEXT_REQ_KEY, "0");
    if sync_lua {
        let lua_meta = build_lua_meta(opts);
        let _ = set_property(
            api,
            handle,
            HAS_NEXT_KEY,
            if lua_meta.has_next { "1" } else { "0" },
        );
        let _ = set_property(api, handle, NEXT_TITLE_KEY, &lua_meta.next_title);
        let _ = set_property(api, handle, NEXT_SUBTITLE_KEY, &lua_meta.next_subtitle);
        let _ = set_property(api, handle, TITLE_KEY, &lua_meta.title);
        let _ = set_property(api, handle, SUBTITLE_KEY, &lua_meta.subtitle);
        let _ = set_property(api, handle, MODE_KEY, &lua_meta.playback_mode);
        let _ = set_property(api, handle, PALETTE_KEY, &lua_meta.palette);
        let _ = set_property(api, handle, SEGMENTS_KEY, &lua_meta.segments);
        let _ = set_property(
            api,
            handle,
            REDUCE_MOTION_KEY,
            if lua_meta.reduce_motion { "1" } else { "0" },
        );
    }
    let _ = set_property(api, handle, "force-media-title", opts.title);
    let _ = set_property(api, handle, "title", opts.title);
    hud::publish_meta(app, build_hud_meta(opts));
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
/// OpenGL or audio. Returns `Ok(true)` if swapped in-place.
fn try_reuse_active(app: &AppHandle, api: &Api, opts: &StartOptions<'_>) -> Result<bool, String> {
    let mut slot = CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())?;
    let Some(active) = slot.as_mut() else {
        return Ok(false);
    };
    let handle = active.handle as Handle;
    active.switching = true;
    active.next_pending = false;
    active.loaded = false;
    active.autoplay_next = opts.autoplay_next;
    active.has_next = opts.has_next;
    active.playback_mode = opts.playback_mode.unwrap_or("Direct Play").to_string();
    active.pending_subs = opts.subtitles.to_vec();
    active.lua_meta = build_lua_meta(opts);
    let sync_lua = active.lua_loaded;

    // Update start offset for the new file before loadfile.
    if opts.start_seconds > 5.0 {
        let _ = set_property(api, handle, "start", &format!("{:.0}", opts.start_seconds));
    } else {
        let _ = set_property(api, handle, "start", "none");
    }
    let _ = set_property(api, handle, "sub-delay", &format!("{:.2}", opts.subtitle_delay));

    apply_item_metadata(app, api, handle, opts, sync_lua);

    crate::mpris::set_item(crate::mpris::ItemSnapshot {
        id: opts.item_id.unwrap_or(opts.url).to_string(),
        title: opts.title.to_string(),
        subtitle: opts.subtitle.unwrap_or("").to_string(),
        art: opts.poster_url.unwrap_or("").to_string(),
    });

    if let Err(err) = send_command_args(api, handle, &["loadfile", opts.url, "replace"]) {
        active.switching = false;
        active.next_pending = false;
        hud::set_loading_next(app, false);
        return Err(err);
    }
    // Ensure playback is unpaused when advancing to the next item.
    let _ = set_property(api, handle, "pause", "no");
    Ok(true)
}

/// Start playback inside the window with this X11 id.
pub fn start(app: AppHandle, options: &StartOptions<'_>) -> Result<(), String> {
    let api = load_api()?;

    if options.reuse && try_reuse_active(&app, api, options)? {
        return Ok(());
    }

    stop_current(api);
    force_c_numeric_locale();

    #[cfg(target_os = "windows")]
    let win_xid = crate::waygl::prepare_video_hwnd(&app)?;
    #[cfg(target_os = "windows")]
    let effective_options = StartOptions {
        xid: Some(win_xid),
        ..*options
    };
    #[cfg(target_os = "windows")]
    let options = &effective_options;

    // Reuse the detected working render backend so subsequent plays skip
    // probing failed contexts.
    if let Some(&backend) = WORKING_BACKEND.get() {
        if start_with_backend(api, &app, options, backend).is_ok() {
            return Ok(());
        }
    }

    #[cfg(target_os = "linux")]
    let backends = if options.xid.is_some() {
        RENDER_BACKENDS
    } else {
        WAYLAND_RENDER_BACKENDS
    };
    #[cfg(target_os = "macos")]
    let backends = MACOS_RENDER_BACKENDS;
    #[cfg(target_os = "windows")]
    let backends = WINDOWS_RENDER_BACKENDS;
    let mut last_error = String::new();
    for &backend in backends {
        match start_with_backend(api, &app, options, backend) {
            Ok(()) => {
                let _ = WORKING_BACKEND.set(backend);
                return Ok(());
            }
            Err(error) => last_error = error,
        }
    }
    #[cfg(target_os = "windows")]
    crate::waygl::teardown(&app);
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
    let use_gl_area = backend.vo == "libmpv";
    let x11_embedded = opts.xid.is_some();
    let is_embedded = x11_embedded || use_gl_area;
    let effective_hud_mode = if is_embedded {
        opts.hud_mode
    } else {
        HudMode::Lua
    };
    hud::set_inline(use_gl_area);
    let initial_fullscreen = if is_embedded {
        app.get_webview_window("main")
            .and_then(|window| window.is_fullscreen().ok())
            .unwrap_or(false)
    } else {
        false
    };

    if use_gl_area && api.render.is_none() {
        return Err("libmpv render API is not available.".to_string());
    }

    unsafe {
        let handle = (api.create)();
        if handle.is_null() {
            return Err("mpv could not start.".to_string());
        }

        let setup = (|| -> Result<(), String> {
            if let Some(xid) = opts.xid {
                set_option(api, handle, "wid", &xid.to_string())?;
                set_option(api, handle, "window-dragging", "no")?;
                set_option(api, handle, "force-window", "yes")?;
            } else if !use_gl_area {
                let _ = set_option(api, handle, "border", "yes");
                let _ = set_option(api, handle, "window-dragging", "yes");
                let _ = set_option(api, handle, "autofit-larger", "90%x90%");
                let _ = set_option(api, handle, "keepaspect-window", "no");
                let _ = set_option(api, handle, "wayland-app-id", "dev.freebuff.kino");
                set_option(api, handle, "force-window", "yes")?;
            }
            if let Some(gpu_context) = backend.gpu_context {
                set_option(api, handle, "gpu-context", gpu_context)?;
            }
            set_option(api, handle, "config", "no")?;
            set_option(api, handle, "terminal", "no")?;
            // Keep mpv alive between playlist replacements; our event loop controls quit.
            set_option(api, handle, "idle", "yes")?;
            set_option(api, handle, "osc", "no")?;
            set_option(api, handle, "osd-bar", "no")?;
            set_option(api, handle, "osd-level", "0")?;
            if effective_hud_mode == HudMode::Lua {
                set_option(api, handle, "load-scripts", "yes")?;
                if let Some(script) = overlay_script(&app) {
                    set_option(api, handle, "scripts", script)?;
                }
                set_option(api, handle, "cursor-autohide", "1200")?;
            } else {
                set_option(api, handle, "load-scripts", "no")?;
                set_option(api, handle, "cursor-autohide", "no")?;
            }
            set_option(api, handle, "input-default-bindings", "no")?;
            set_option(api, handle, "input-vo-keyboard", "yes")?;
            set_option(api, handle, "keep-open", "no")?;
            set_option(api, handle, "hr-seek", "yes")?;
            set_option(api, handle, "hr-seek-framedrop", "yes")?;
            set_option(api, handle, "audio-pitch-correction", "yes")?;

            // Hardware decoding + renderer tuning.
            set_option(api, handle, "vo", backend.vo)?;
            if backend.vo == "gpu" || backend.vo == "libmpv" {
                #[cfg(not(target_os = "windows"))]
                if backend.vo == "gpu" {
                    set_option(api, handle, "gpu-api", "opengl")?;
                }
                let _ = set_option(api, handle, "gpu-shader-cache", "yes");
                if let Some(cache_dir) = shader_cache_dir(&app) {
                    let _ = set_option(api, handle, "gpu-shader-cache-dir", &cache_dir);
                }
                #[cfg(target_os = "macos")]
                {
                    // Fast single-pass OpenGL pipeline for 4K 10-bit HDR remuxes on macOS
                    // (especially Intel iGPUs + Retina displays).
                    let _ = set_option(api, handle, "opengl-pbo", "yes");
                    let _ = set_option(api, handle, "scale", "bilinear");
                    let _ = set_option(api, handle, "cscale", "bilinear");
                    let _ = set_option(api, handle, "dscale", "bilinear");
                    let _ = set_option(api, handle, "correct-downscaling", "no");
                    let _ = set_option(api, handle, "linear-downscaling", "no");
                    let _ = set_option(api, handle, "sigmoid-upscaling", "no");
                    let _ = set_option(api, handle, "deband", "no");
                    let _ = set_option(api, handle, "dither-depth", "no");
                    let _ = set_option(api, handle, "tone-mapping", "hable");
                    let _ = set_option(api, handle, "hdr-compute-peak", "no");
                }
                #[cfg(not(target_os = "macos"))]
                {
                    let _ = set_option(api, handle, "dither-depth", "auto");
                    // Fast, high-quality HDR tone mapping on OpenGL / D3D11.
                    set_option(api, handle, "tone-mapping", "bt.2390")?;
                    set_option(api, handle, "hdr-compute-peak", "no")?;
                }
            }
            #[cfg(target_os = "macos")]
            set_option(api, handle, "hwdec", "videotoolbox")?;
            #[cfg(target_os = "windows")]
            set_option(api, handle, "hwdec", "d3d11va")?;
            #[cfg(target_os = "linux")]
            set_option(api, handle, "hwdec", "auto-safe")?;
            let _ = set_option(api, handle, "hwdec-codecs", "all");
            let _ = set_option(api, handle, "hwdec-software-fallback", "yes");
            set_option(api, handle, "vd-lavc-threads", "0")?;
            let _ = set_option(api, handle, "framedrop", "vo");
            #[cfg(target_os = "macos")]
            {
                // Decouple HEVC/TrueHD decoding from OpenGL presentation so
                // 150+ Mbps 4K UHD remux bitrate spikes don't drop frames.
                let _ = set_option(api, handle, "vd-queue-enable", "yes");
                let _ = set_option(api, handle, "vd-queue-max-secs", "2");
                let _ = set_option(api, handle, "vd-queue-max-samples", "60");
                let _ = set_option(api, handle, "vd-queue-max-bytes", "512MiB");
                let _ = set_option(api, handle, "ad-queue-enable", "yes");
                let _ = set_option(api, handle, "demuxer-thread", "yes");
            }

            // Network resilience & high-bitrate 4K remux read-ahead buffer.
            set_option(api, handle, "cache", "yes")?;
            set_option(api, handle, "cache-secs", "15")?;
            set_option(api, handle, "demuxer-readahead-secs", "15")?;
            set_option(api, handle, "demuxer-max-bytes", "256MiB")?;
            set_option(api, handle, "demuxer-max-back-bytes", "32MiB")?;
            set_option(api, handle, "stream-buffer-size", "4MiB")?;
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
            // Force long ASS subtitle lines back inside the safe margins so
            // they wrap instead of running off the edges of the video.
            let _ = set_option(api, handle, "sub-ass-force-margins", "yes");
            let _ = set_option(api, handle, "sub-margin-x", "45");
            if opts.subtitle_delay.abs() > 0.0005 {
                let _ = set_option(api, handle, "sub-delay", &format!("{:.2}", opts.subtitle_delay));
            }
            let scale = opts.subtitle_scale.unwrap_or(0.6);
            if (scale - 1.0).abs() > 0.001 {
                let _ = set_option(api, handle, "sub-scale", &format!("{scale:.2}"));
            }
            let pos = opts.subtitle_position.unwrap_or(85.0);
            if (pos - 100.0).abs() > 0.01 {
                let _ = set_option(api, handle, "sub-pos", &format!("{pos:.0}"));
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

        if use_gl_area {
            let render_api = api
                .render
                .as_ref()
                .ok_or_else(|| "libmpv render API is not available.".to_string())?;
            if let Err(err) = crate::waygl::attach(
                &app,
                api,
                render_api,
                handle,
                effective_hud_mode == HudMode::Svelte,
            ) {
                (api.terminate_destroy)(handle);
                return Err(err);
            }
        }

        let _ = send_command(api, handle, "keybind ESC quit");
        let start_lua = effective_hud_mode == HudMode::Lua;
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
        let _ = set_property(api, handle, LUA_ENABLED_KEY, if start_lua { "1" } else { "0" });
        let _ = set_property(api, handle, HUD_SWITCH_KEY, "");
        let _ = set_property(api, handle, HUD_VISIBLE_KEY, "1");
        apply_item_metadata(&app, api, handle, opts, start_lua);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.set_always_on_top(false);
        }

        // Register event-driven property observers so the event loop never polls.
        // Note: `demuxer-cache-duration` is intentionally NOT observed because
        // high-bitrate 4K remuxes fire it continuously; it is read on demand.
        observe(api, handle, PROP_FULLSCREEN, FULLSCREEN_KEY, FORMAT_STRING);
        observe(api, handle, PROP_MINI, MINI_KEY, FORMAT_STRING);
        observe(api, handle, PROP_COMMAND, COMMAND_KEY, FORMAT_STRING);
        observe(api, handle, PROP_SUB_SEARCH, SUB_SEARCH_KEY, FORMAT_STRING);
        observe(api, handle, PROP_DRAGGING, DRAGGING_KEY, FORMAT_STRING);
        observe(api, handle, PROP_HUD_SWITCH, HUD_SWITCH_KEY, FORMAT_STRING);
        observe(api, handle, PROP_HUD_VISIBLE, HUD_VISIBLE_KEY, FORMAT_STRING);
        observe(api, handle, PROP_NEXT_REQ, NEXT_REQ_KEY, FORMAT_STRING);
        observe(api, handle, PROP_PAUSE, "pause", FORMAT_FLAG);
        observe(api, handle, PROP_DURATION, "duration", FORMAT_DOUBLE);
        observe(api, handle, PROP_VOLUME, "volume", FORMAT_DOUBLE);
        observe(api, handle, PROP_SPEED, "speed", FORMAT_DOUBLE);
        observe(api, handle, PROP_MEDIA_TITLE, "media-title", FORMAT_STRING);
        observe(api, handle, PROP_MUTE, "mute", FORMAT_FLAG);
        observe(api, handle, PROP_SID, "sid", FORMAT_STRING);
        observe(api, handle, PROP_AID, "aid", FORMAT_STRING);
        observe(api, handle, PROP_SUB_DELAY, "sub-delay", FORMAT_DOUBLE);
        observe(api, handle, PROP_SUB_SCALE, "sub-scale", FORMAT_DOUBLE);
        observe(api, handle, PROP_SUB_POS, "sub-pos", FORMAT_DOUBLE);
        observe(api, handle, PROP_BUFFERING, "paused-for-cache", FORMAT_FLAG);
        observe(api, handle, PROP_TRACK_LIST, "track-list", FORMAT_STRING);
        observe(api, handle, PROP_VIDEO_W, "video-params/w", FORMAT_DOUBLE);
        observe(api, handle, PROP_VIDEO_H, "video-params/h", FORMAT_DOUBLE);
        observe(api, handle, PROP_VIDEO_PRIMARIES, "video-params/primaries", FORMAT_STRING);
        observe(api, handle, PROP_HWDEC, "hwdec-current", FORMAT_STRING);

        if let Err(err) = send_command_args(api, handle, &["loadfile", opts.url, "replace"]) {
            if use_gl_area {
                crate::waygl::teardown(&app);
            }
            (api.terminate_destroy)(handle);
            return Err(err);
        }

        let initial_sub_scale = opts.subtitle_scale.unwrap_or(0.6);
        let initial_sub_pos = opts.subtitle_position.unwrap_or(85.0);
        *CURRENT.lock().map_err(|_| "mpv state is broken.".to_string())? = Some(ActivePlayer {
            app: app.clone(),
            handle: handle as usize,
            embedded: is_embedded,
            pending_subs: opts.subtitles.to_vec(),
            autoplay_next: opts.autoplay_next,
            loaded: false,
            switching: false,
            next_pending: false,
            has_next: opts.has_next,
            fullscreen: initial_fullscreen,
            mini: false,
            playback_mode: opts.playback_mode.unwrap_or("Direct Play").to_string(),
            hud_mode: effective_hud_mode,
            lua_loaded: start_lua,
            lua_meta: build_lua_meta(opts),
        });

        let mut initial_hud_state = hud::HudState::empty();
        initial_hud_state.fullscreen = initial_fullscreen;
        initial_hud_state.sub_scale = initial_sub_scale;
        initial_hud_state.sub_pos = initial_sub_pos;
        initial_hud_state.sub_delay = opts.subtitle_delay;
        initial_hud_state.sid = "no".to_string();
        hud::publish_tracks(&app, Vec::new());
        hud::publish_state(&app, initial_hud_state.clone());
        if !start_lua {
            hud::set_controls_visible(true);
            hud::show(&app);
        } else {
            hud::set_controls_visible(false);
        }

        let send_handle = SendHandle(handle);
        let xid = opts.xid;
        let item_id = opts.item_id.unwrap_or(opts.url).to_string();
        let item_title = opts.title.to_string();
        let item_subtitle = opts.subtitle.unwrap_or("").to_string();
        let item_art = opts.poster_url.unwrap_or("").to_string();

        thread::Builder::new()
            .name("kino-mpv-events".to_string())
            .spawn(move || {
                let handle = send_handle.ptr();
                let mut hud_state = initial_hud_state;
                let mut last_title = item_title.clone();
                let mut reached_eof = false;
                let mut loaded = false;
                let mut last_report = Instant::now();
                let mut last_hud_push = Instant::now();
                let mut hud_dirty = false;
                let mut last_sub_search = String::new();
                let mut last_command = String::new();
                let mut drag_flag: Option<Arc<AtomicBool>> = None;

                crate::mpris::set_item(crate::mpris::ItemSnapshot {
                    id: item_id,
                    title: item_title,
                    subtitle: item_subtitle,
                    art: item_art,
                });

                let current_has_next = || {
                    CURRENT
                        .lock()
                        .ok()
                        .and_then(|s| s.as_ref().map(|a| a.has_next))
                        .unwrap_or(false)
                };

                let sync_window_flags = |state: &mut hud::HudState| {
                    if let Ok(slot) = CURRENT.lock() {
                        if let Some(a) = slot.as_ref() {
                            state.fullscreen = a.fullscreen;
                            state.mini = a.mini;
                            state.loading_next = a.switching || a.next_pending;
                        }
                    }
                };

                let push_mpris = |title: &str,
                                  state: &hud::HudState,
                                  has_next: bool,
                                  event: Option<&'static str>| {
                    crate::mpris::set_state(crate::mpris::MediaSnapshot {
                        title: title.to_string(),
                        length: state.dur,
                        position: state.pos,
                        volume: state.volume,
                        rate: state.speed,
                        paused: state.paused,
                        has_next,
                        event,
                    });
                };

                loop {
                    let svelte_active = hud::is_active();
                    let svelte_visible = svelte_active && hud::controls_visible();
                    // 1.0s sleep when Lua HUD is active or Svelte controls are hidden
                    // (zero idle churn on 4K remuxes); 250ms only while controls are shown.
                    let wait_secs = if svelte_visible { 0.25 } else { 1.0 };
                    let event = (api.wait_event)(handle, wait_secs);
                    if event.is_null() {
                        break;
                    }
                    let ev = &*event;

                    match ev.event_id {
                        EVENT_NONE => {
                            if loaded && svelte_active {
                                if svelte_visible {
                                    if let Some(pos) = get_property_f64(api, handle, c"time-pos") {
                                        if (pos - hud_state.pos).abs() >= 0.05 {
                                            hud_state.pos = pos;
                                            hud_dirty = true;
                                        }
                                    }
                                    if let Some(cache) =
                                        get_property_f64(api, handle, c"demuxer-cache-duration")
                                    {
                                        if (cache - hud_state.cache_dur).abs() >= 0.5 {
                                            hud_state.cache_dur = cache;
                                            hud_dirty = true;
                                        }
                                    }
                                } else {
                                    // Controls hidden: sync time-pos at 1 Hz only if segments or
                                    // Up Next might need to show a contextual action card.
                                    let needs_time = current_has_next()
                                        || !hud::get_snapshot().meta.segments.is_empty();
                                    if needs_time {
                                        if let Some(pos) =
                                            get_property_f64(api, handle, c"time-pos")
                                        {
                                            if (pos - hud_state.pos).abs() >= 0.8 {
                                                hud_state.pos = pos;
                                                hud_dirty = true;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        EVENT_SHUTDOWN => break,
                        EVENT_FILE_LOADED => {
                            loaded = true;
                            reached_eof = false;
                            hud_state.ready = true;
                            hud_state.loading_next = false;
                            hud_state.pos =
                                get_property_f64(api, handle, c"time-pos").unwrap_or(0.0);
                            if let Some(dur) = get_property_f64(api, handle, c"duration") {
                                hud_state.dur = dur;
                            }

                            // Attach external subtitles once the file is loaded so they
                            // never block the first video frame.
                            let (subs, lua_loaded) = CURRENT
                                .lock()
                                .ok()
                                .and_then(|mut slot| {
                                    slot.as_mut().map(|a| {
                                        a.loaded = true;
                                        a.switching = false;
                                        a.next_pending = false;
                                        (std::mem::take(&mut a.pending_subs), a.lua_loaded)
                                    })
                                })
                                .unwrap_or_default();
                            if lua_loaded {
                                let _ = set_property(api, handle, LOADING_NEXT_KEY, "0");
                            }
                            if !subs.is_empty() {
                                attach_external_subtitles(api, handle, &subs);
                            }

                            if let Some(json) = get_property_string(api, handle, c"track-list") {
                                hud::publish_tracks(&app, parse_track_list(&json));
                            }
                            if let Some(ch_json) =
                                get_property_string(api, handle, c"chapter-list")
                            {
                                let existing = hud::get_snapshot().meta.segments;
                                let detected = parse_chapter_segments(&ch_json, hud_state.dur);
                                if let Some(merged) = merge_segments(&existing, detected) {
                                    let serialized = format_segments_for_lua(&merged);
                                    if let Ok(mut slot) = CURRENT.lock() {
                                        if let Some(a) = slot.as_mut() {
                                            a.lua_meta.segments = serialized.clone();
                                            if a.lua_loaded {
                                                let _ = set_property(
                                                    api,
                                                    handle,
                                                    SEGMENTS_KEY,
                                                    &serialized,
                                                );
                                            }
                                        }
                                    }
                                    hud::update_segments(&app, merged);
                                }
                                #[cfg(debug_assertions)]
                                eprintln!(
                                    "[kino:segments] dur={:.1}s chapters={} final={:?}",
                                    hud_state.dur,
                                    ch_json,
                                    hud::get_snapshot().meta.segments
                                );
                            } else {
                                #[cfg(debug_assertions)]
                                eprintln!(
                                    "[kino:segments] dur={:.1}s chapters=none final={:?}",
                                    hud_state.dur,
                                    hud::get_snapshot().meta.segments
                                );
                            }
                            sync_window_flags(&mut hud_state);
                            hud::publish_state(&app, hud_state.clone());
                            last_hud_push = Instant::now();
                            hud_dirty = false;

                            let _ = app.emit("player-started", is_embedded);
                            push_mpris(
                                &last_title,
                                &hud_state,
                                current_has_next(),
                                Some("loaded"),
                            );
                            last_report = Instant::now();
                        }
                        EVENT_SEEK | EVENT_PLAYBACK_RESTART => {
                            if let Some(pos) = get_property_f64(api, handle, c"time-pos") {
                                hud_state.pos = pos;
                            }
                            if loaded {
                                sync_window_flags(&mut hud_state);
                                hud::publish_state(&app, hud_state.clone());
                                last_hud_push = Instant::now();
                                hud_dirty = false;
                                if hud_state.dur > 0.0 {
                                    push_mpris(&last_title, &hud_state, current_has_next(), None);
                                }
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
                                if hud_state.dur > 0.0 {
                                    hud_state.pos = hud_state.dur;
                                }
                                if request_next_inner(true) {
                                    hud_state.loading_next = true;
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
                                        let changed = CURRENT
                                            .lock()
                                            .ok()
                                            .and_then(|mut s| {
                                                s.as_mut().map(|a| {
                                                    let diff = a.fullscreen != wanted;
                                                    a.fullscreen = wanted;
                                                    if wanted && a.mini {
                                                        a.mini = false;
                                                    }
                                                    diff
                                                })
                                            })
                                            .unwrap_or(false);
                                        if changed {
                                            if is_embedded {
                                                apply_fullscreen(&app, Some(wanted));
                                            } else {
                                                let _ = set_property(
                                                    api,
                                                    handle,
                                                    "fullscreen",
                                                    if wanted { "yes" } else { "no" },
                                                );
                                            }
                                            hud_state.fullscreen = wanted;
                                            if wanted {
                                                hud_state.mini = false;
                                            }
                                            hud_dirty = true;
                                        }
                                    }
                                }
                                PROP_MINI => {
                                    if let Some(v) = prop_str(prop) {
                                        let wanted = v == "1";
                                        let changed = CURRENT
                                            .lock()
                                            .ok()
                                            .and_then(|mut s| {
                                                s.as_mut().map(|a| {
                                                    let diff = a.mini != wanted;
                                                    a.mini = wanted;
                                                    diff
                                                })
                                            })
                                            .unwrap_or(false);
                                        if changed {
                                            if is_embedded {
                                                apply_mini(&app, wanted);
                                            } else {
                                                let _ = set_property(
                                                    api,
                                                    handle,
                                                    "ontop",
                                                    if wanted { "yes" } else { "no" },
                                                );
                                            }
                                            hud_state.mini = wanted;
                                            hud_dirty = true;
                                        }
                                    }
                                }
                                PROP_COMMAND => {
                                    if let Some(cmd) = prop_str(prop) {
                                        if !cmd.is_empty() && cmd != last_command {
                                            last_command = cmd.clone();
                                            let _ = set_property(api, handle, COMMAND_KEY, "");
                                            let _ = send_command(api, handle, &cmd);
                                        } else if cmd.is_empty() {
                                            last_command.clear();
                                        }
                                    }
                                }
                                PROP_SUB_SEARCH => {
                                    if let Some(token) = prop_str(prop) {
                                        if !token.is_empty() && token != last_sub_search {
                                            last_sub_search = token.clone();
                                            let _ = app.emit_to("main", "subtitle-search", token);
                                        }
                                    }
                                }
                                PROP_DRAGGING => {
                                    #[cfg(target_os = "linux")]
                                    if let Some(v) = prop_str(prop) {
                                        if v == "1" {
                                            if let Some(prev) = drag_flag.take() {
                                                prev.store(false, Ordering::Relaxed);
                                            }
                                            if let Some(xid) = xid {
                                                let flag = Arc::new(AtomicBool::new(true));
                                                drag_flag = Some(flag.clone());
                                                spawn_drag_tracker(api, send_handle, xid, flag);
                                            }
                                        } else if let Some(prev) = drag_flag.take() {
                                            prev.store(false, Ordering::Relaxed);
                                        }
                                    }
                                    #[cfg(not(target_os = "linux"))]
                                    {
                                        let _ = (&mut drag_flag, xid);
                                    }
                                }
                                PROP_HUD_SWITCH => {
                                    if let Some(mode) = prop_str(prop) {
                                        if mode == "svelte" || mode == "lua" {
                                            let _ = set_hud_mode(&app, &mode);
                                        }
                                    }
                                }
                                PROP_HUD_VISIBLE => {
                                    if use_gl_area && !hud::is_active() {
                                        if let Some(v) = prop_str(prop) {
                                            let visible = v != "0";
                                            crate::waygl::set_cursor_hidden(&app, !visible);
                                        }
                                    }
                                }
                                PROP_NEXT_REQ => {
                                    if let Some(v) = prop_str(prop) {
                                        if v == "1" {
                                            let _ = set_property(api, handle, NEXT_REQ_KEY, "0");
                                            if request_next() {
                                                hud_state.loading_next = true;
                                            }
                                        }
                                    }
                                }
                                PROP_PAUSE => {
                                    if let Some(paused) = prop_flag(prop) {
                                        if paused != hud_state.paused {
                                            hud_state.paused = paused;
                                            if let Some(pos) =
                                                get_property_f64(api, handle, c"time-pos")
                                            {
                                                hud_state.pos = pos;
                                            }
                                            if loaded {
                                                sync_window_flags(&mut hud_state);
                                                hud::publish_state(&app, hud_state.clone());
                                                last_hud_push = Instant::now();
                                                hud_dirty = false;
                                                if hud_state.dur > 0.0 {
                                                    let _ = app.emit(
                                                        "player-progress",
                                                        (
                                                            hud_state.pos,
                                                            hud_state.dur,
                                                            hud_state.paused,
                                                        ),
                                                    );
                                                    push_mpris(
                                                        &last_title,
                                                        &hud_state,
                                                        current_has_next(),
                                                        None,
                                                    );
                                                }
                                            }
                                        }
                                    }
                                }
                                PROP_DURATION => {
                                    if let Some(dur) = prop_f64(prop) {
                                        let was_unknown = hud_state.dur <= 0.0 && dur > 0.0;
                                        hud_state.dur = dur;
                                        hud_dirty = true;
                                        if loaded && was_unknown {
                                            if let Some(ch_json) =
                                                get_property_string(api, handle, c"chapter-list")
                                            {
                                                let existing = hud::get_snapshot().meta.segments;
                                                let detected =
                                                    parse_chapter_segments(&ch_json, dur);
                                                if let Some(merged) =
                                                    merge_segments(&existing, detected)
                                                {
                                                    let serialized =
                                                        format_segments_for_lua(&merged);
                                                    if let Ok(mut slot) = CURRENT.lock() {
                                                        if let Some(a) = slot.as_mut() {
                                                            a.lua_meta.segments =
                                                                serialized.clone();
                                                            if a.lua_loaded {
                                                                let _ = set_property(
                                                                    api,
                                                                    handle,
                                                                    SEGMENTS_KEY,
                                                                    &serialized,
                                                                );
                                                            }
                                                        }
                                                    }
                                                    hud::update_segments(&app, merged);
                                                }
                                            }
                                        }
                                    }
                                }
                                PROP_VOLUME => {
                                    if let Some(vol) = prop_f64(prop) {
                                        hud_state.volume = vol;
                                        hud_dirty = true;
                                        if loaded {
                                            push_mpris(
                                                &last_title,
                                                &hud_state,
                                                current_has_next(),
                                                None,
                                            );
                                        }
                                    }
                                }
                                PROP_MUTE => {
                                    if let Some(muted) = prop_flag(prop) {
                                        hud_state.muted = muted;
                                        hud_dirty = true;
                                    }
                                }
                                PROP_SPEED => {
                                    if let Some(sp) = prop_f64(prop) {
                                        hud_state.speed = sp;
                                        hud_dirty = true;
                                        if loaded {
                                            push_mpris(
                                                &last_title,
                                                &hud_state,
                                                current_has_next(),
                                                None,
                                            );
                                        }
                                    }
                                }
                                PROP_SID => {
                                    hud_state.sid =
                                        prop_str(prop).unwrap_or_else(|| "no".to_string());
                                    hud_dirty = true;
                                }
                                PROP_AID => {
                                    hud_state.aid = prop_str(prop).unwrap_or_default();
                                    hud_dirty = true;
                                }
                                PROP_SUB_DELAY => {
                                    if let Some(v) = prop_f64(prop) {
                                        hud_state.sub_delay = v;
                                        hud_dirty = true;
                                    }
                                }
                                PROP_SUB_SCALE => {
                                    if let Some(v) = prop_f64(prop) {
                                        hud_state.sub_scale = v;
                                        hud_dirty = true;
                                    }
                                }
                                PROP_SUB_POS => {
                                    if let Some(v) = prop_f64(prop) {
                                        hud_state.sub_pos = v;
                                        hud_dirty = true;
                                    }
                                }
                                PROP_BUFFERING => {
                                    if let Some(b) = prop_flag(prop) {
                                        hud_state.buffering = b;
                                        hud_dirty = true;
                                    }
                                }
                                PROP_TRACK_LIST => {
                                    if let Some(json) = prop_str(prop) {
                                        hud::publish_tracks(&app, parse_track_list(&json));
                                    }
                                }
                                PROP_VIDEO_W => {
                                    if let Some(w) = prop_f64(prop) {
                                        hud_state.video_width = w as i64;
                                        hud_dirty = true;
                                    }
                                }
                                PROP_VIDEO_H => {
                                    if let Some(h) = prop_f64(prop) {
                                        hud_state.video_height = h as i64;
                                        hud_dirty = true;
                                    }
                                }
                                PROP_VIDEO_PRIMARIES => {
                                    if let Some(p) = prop_str(prop) {
                                        hud_state.is_hdr = is_hdr_primaries(&p);
                                        hud_dirty = true;
                                    }
                                }
                                PROP_HWDEC => {
                                    hud_state.hwdec_current = prop_str(prop).unwrap_or_default();
                                    hud_dirty = true;
                                }
                                PROP_MEDIA_TITLE => {
                                    if let Some(title) = prop_str(prop) {
                                        if !title.is_empty() {
                                            last_title = title;
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                        _ => {}
                    }

                    if hud_dirty
                        && hud::is_active()
                        && last_hud_push.elapsed() >= Duration::from_millis(250)
                    {
                        sync_window_flags(&mut hud_state);
                        hud::publish_state(&app, hud_state.clone());
                        last_hud_push = Instant::now();
                        hud_dirty = false;
                    }

                    if loaded
                        && last_report.elapsed() >= Duration::from_secs(10)
                        && hud_state.dur > 0.0
                    {
                        if let Some(pos) = get_property_f64(api, handle, c"time-pos") {
                            hud_state.pos = pos;
                        }
                        last_report = Instant::now();
                        let _ = app.emit(
                            "player-progress",
                            (hud_state.pos, hud_state.dur, hud_state.paused),
                        );
                        push_mpris(&last_title, &hud_state, current_has_next(), None);
                    }
                }

                if let Some(prev) = drag_flag.take() {
                    prev.store(false, Ordering::Relaxed);
                }
                if reached_eof && hud_state.dur > 0.0 {
                    hud_state.pos = hud_state.dur;
                }

                let was_mini = CURRENT
                    .lock()
                    .ok()
                    .and_then(|s| s.as_ref().map(|a| a.mini))
                    .unwrap_or(false);

                crate::mpris::stopped();
                hud::hide(&app);
                if was_mini {
                    apply_mini(&app, false);
                }

                if use_gl_area || cfg!(target_os = "windows") {
                    crate::waygl::teardown(&app);
                }
                destroy_handle(api, handle);
                if is_embedded {
                    apply_fullscreen(&app, Some(initial_fullscreen));
                } else if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_focus();
                }
                let _ = app.emit(
                    "player-closed",
                    (hud_state.pos, hud_state.dur, false, loaded),
                );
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

    #[cfg(target_os = "linux")]
    #[test]
    fn libmpv_candidates_default_order() {
        assert_eq!(
            libmpv_candidates(None, None),
            vec!["libmpv.so.2", "libmpv.so.1", "libmpv.so"]
        );
        assert_eq!(
            libmpv_candidates(Some("   "), Some("  ")),
            vec!["libmpv.so.2", "libmpv.so.1", "libmpv.so"]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn libmpv_candidates_prepends_override_and_appdir() {
        assert_eq!(
            libmpv_candidates(Some("/custom/libmpv.so.2"), Some("/tmp/.mount_Kino/")),
            vec![
                "/custom/libmpv.so.2",
                "/tmp/.mount_Kino/usr/lib/libmpv.so.2",
                "/tmp/.mount_Kino/usr/lib/libmpv.so.1",
                "/tmp/.mount_Kino/usr/lib/libmpv.so",
                "libmpv.so.2",
                "libmpv.so.1",
                "libmpv.so"
            ]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn render_backends_prefer_gpu_then_software_fallback() {
        assert_eq!(RENDER_BACKENDS[0].vo, "gpu");
        assert_eq!(RENDER_BACKENDS[0].gpu_context, Some("x11egl"));
        assert_eq!(RENDER_BACKENDS.last().unwrap().vo, "x11");
        assert_eq!(RENDER_BACKENDS.last().unwrap().gpu_context, None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_libmpv_candidates_prepends_override_and_includes_homebrew() {
        let candidates = libmpv_candidates(Some("/custom/libmpv.2.dylib"), None);
        assert_eq!(candidates[0], "/custom/libmpv.2.dylib");
        assert!(candidates.iter().any(|c| c == "/opt/homebrew/lib/libmpv.2.dylib"));
        assert!(candidates.iter().any(|c| c == "/usr/local/lib/libmpv.2.dylib"));
        assert!(candidates.iter().any(|c| c == "libmpv.2.dylib"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_render_backends_use_libmpv() {
        assert_eq!(MACOS_RENDER_BACKENDS[0].vo, "libmpv");
        assert_eq!(MACOS_RENDER_BACKENDS[0].gpu_context, None);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_libmpv_candidates_prepends_override_and_includes_dll() {
        let candidates = libmpv_candidates(Some("C:\\custom\\libmpv-2.dll"), None);
        assert_eq!(candidates[0], "C:\\custom\\libmpv-2.dll");
        assert!(candidates.iter().any(|c| c == "libmpv-2.dll"));
        assert!(candidates.iter().any(|c| c == "mpv-2.dll"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_render_backends_prefer_d3d11_then_fallback() {
        assert_eq!(WINDOWS_RENDER_BACKENDS[0].vo, "gpu");
        assert_eq!(WINDOWS_RENDER_BACKENDS[0].gpu_context, Some("d3d11"));
        assert_eq!(WINDOWS_RENDER_BACKENDS.last().unwrap().vo, "direct3d");
        assert_eq!(WINDOWS_RENDER_BACKENDS.last().unwrap().gpu_context, None);
    }

    #[test]
    fn parse_chapter_segments_detects_intro_recap_outro() {
        let json = r#"[
            {"title":"Previously On","time":0.0},
            {"title":"OP1","time":45.0},
            {"title":"Part A","time":135.0},
            {"title":"ED1","time":1320.0},
            {"title":"Next Episode Preview","time":1380.0}
        ]"#;
        let segs = parse_chapter_segments(json, 1410.0);
        assert_eq!(segs.len(), 4);
        assert_eq!(segs[0].kind, "recap");
        assert_eq!(segs[0].start, 0.0);
        assert_eq!(segs[0].end, 45.0);
        assert_eq!(segs[1].kind, "intro");
        assert_eq!(segs[1].start, 45.0);
        assert_eq!(segs[1].end, 135.0);
        assert_eq!(segs[2].kind, "outro");
        assert_eq!(segs[2].start, 1320.0);
        assert_eq!(segs[2].end, 1380.0);
        assert_eq!(segs[3].kind, "preview");
        assert_eq!(segs[3].start, 1380.0);
        assert_eq!(segs[3].end, 1410.0);
    }

    #[test]
    fn merge_segments_adds_missing_chapter_kinds_without_duplicating() {
        let existing = vec![hud::SegmentInfo {
            kind: "outro".to_string(),
            start: 1320.0,
            end: 1410.0,
        }];
        let detected = vec![
            hud::SegmentInfo {
                kind: "intro".to_string(),
                start: 30.0,
                end: 120.0,
            },
            hud::SegmentInfo {
                kind: "credits".to_string(),
                start: 1325.0,
                end: 1410.0,
            },
        ];
        let merged = merge_segments(&existing, detected).expect("should merge intro");
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].kind, "intro");
        assert_eq!(merged[1].kind, "outro");
    }
}
