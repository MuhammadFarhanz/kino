// In-window Wayland video rendering via GTK GLArea + libmpv OpenGL render API.
//
// On Wayland, libmpv cannot embed into a GTK window via an X11 window ID (`wid`).
// Instead, we pack a `gtk::GLArea` into the main Tauri window's vbox, hide the
// WebKitGTK WebView while playing, and let libmpv (`vo=libmpv`) render both the
// hardware-decoded video and `osc.lua`'s HUD directly into the GLArea's FBO.

use std::cell::RefCell;
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::ptr::null_mut;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, OnceLock};

use tauri::{AppHandle, Manager};

use crate::embedded::{Api, Handle};

const MPV_RENDER_PARAM_INVALID: c_int = 0;
const MPV_RENDER_PARAM_API_TYPE: c_int = 1;
const MPV_RENDER_PARAM_OPENGL_INIT_PARAMS: c_int = 2;
const MPV_RENDER_PARAM_OPENGL_FBO: c_int = 3;
const MPV_RENDER_PARAM_FLIP_Y: c_int = 4;
const MPV_RENDER_PARAM_WL_DISPLAY: c_int = 9;
const MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME: c_int = 12;

const GL_FRAMEBUFFER_BINDING: u32 = 0x8CA6;

#[repr(C)]
pub(crate) struct MpvRenderParam {
    pub param_type: c_int,
    pub data: *mut c_void,
}

#[repr(C)]
struct MpvOpenglInitParams {
    get_proc_address: unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_void,
    get_proc_address_ctx: *mut c_void,
    extra_exts: *const c_char,
}

#[repr(C)]
struct MpvOpenglFbo {
    fbo: c_int,
    w: c_int,
    h: c_int,
    internal_format: c_int,
}

pub(crate) struct RenderApi {
    pub create: unsafe extern "C" fn(*mut *mut c_void, Handle, *mut MpvRenderParam) -> c_int,
    pub set_update_callback:
        unsafe extern "C" fn(*mut c_void, Option<unsafe extern "C" fn(*mut c_void)>, *mut c_void),
    pub update: unsafe extern "C" fn(*mut c_void) -> u64,
    pub render: unsafe extern "C" fn(*mut c_void, *mut MpvRenderParam) -> c_int,
    #[allow(dead_code)]
    pub report_swap: unsafe extern "C" fn(*mut c_void),
    pub free: unsafe extern "C" fn(*mut c_void),
}

type GdkWaylandDisplayGetWlDisplayFn = unsafe extern "C" fn(*mut c_void) -> *mut c_void;

/// Fetch the raw `wl_display*` from GTK's default GDK display so libmpv can use
/// zero-copy VA-API / EGL hardware decoding on Wayland.
fn wayland_display_ptr(area: &gtk::GLArea) -> *mut c_void {
    use gtk::glib::object::ObjectType;
    use gtk::prelude::*;

    if std::env::var_os("WAYLAND_DISPLAY").is_none() {
        return null_mut();
    }
    let display = area.display();
    let display_ptr = display.as_ptr() as *mut c_void;
    if display_ptr.is_null() {
        return null_mut();
    }
    unsafe {
        let sym = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"gdk_wayland_display_get_wl_display".as_ptr(),
        );
        if sym.is_null() {
            return null_mut();
        }
        let get_wl: GdkWaylandDisplayGetWlDisplayFn =
            std::mem::transmute::<*mut c_void, GdkWaylandDisplayGetWlDisplayFn>(sym);
        get_wl(display_ptr)
    }
}

type EglGetProcAddressFn = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type GlGetIntegervFn = unsafe extern "C" fn(u32, *mut c_int);

struct GlLoader {
    egl_get_proc: Option<EglGetProcAddressFn>,
    gl_get_integerv: Option<GlGetIntegervFn>,
}

unsafe impl Send for GlLoader {}
unsafe impl Sync for GlLoader {}

static GL_LOADER: OnceLock<GlLoader> = OnceLock::new();
static RENDER_QUEUED: AtomicBool = AtomicBool::new(false);

fn gl_loader() -> &'static GlLoader {
    GL_LOADER.get_or_init(|| unsafe {
        let mut egl_get_proc: Option<EglGetProcAddressFn> = None;
        for lib_name in [c"libEGL.so.1", c"libEGL.so"] {
            let lib = libc::dlopen(lib_name.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL);
            if !lib.is_null() {
                let sym = libc::dlsym(lib, c"eglGetProcAddress".as_ptr());
                if !sym.is_null() {
                    egl_get_proc = Some(std::mem::transmute::<*mut c_void, EglGetProcAddressFn>(sym));
                    break;
                }
            }
        }

        let mut gl_get_integerv: Option<GlGetIntegervFn> = None;
        if let Some(get_proc) = egl_get_proc {
            let sym = get_proc(c"glGetIntegerv".as_ptr());
            if !sym.is_null() {
                gl_get_integerv = Some(std::mem::transmute::<*mut c_void, GlGetIntegervFn>(sym));
            }
        }
        if gl_get_integerv.is_none() {
            for lib_name in [c"libGL.so.1", c"libGLESv2.so.2", c"libGL.so"] {
                let lib = libc::dlopen(lib_name.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL);
                if !lib.is_null() {
                    let sym = libc::dlsym(lib, c"glGetIntegerv".as_ptr());
                    if !sym.is_null() {
                        gl_get_integerv =
                            Some(std::mem::transmute::<*mut c_void, GlGetIntegervFn>(sym));
                        break;
                    }
                }
            }
        }

        GlLoader {
            egl_get_proc,
            gl_get_integerv,
        }
    })
}

unsafe extern "C" fn get_proc_address(_ctx: *mut c_void, name: *const c_char) -> *mut c_void {
    if name.is_null() {
        return null_mut();
    }
    let loader = gl_loader();
    if let Some(egl_get) = loader.egl_get_proc {
        let ptr = egl_get(name);
        if !ptr.is_null() {
            return ptr;
        }
    }
    libc::dlsym(libc::RTLD_DEFAULT, name)
}

struct GlState {
    gl_area: Option<gtk::GLArea>,
    overlay: Option<gtk::Overlay>,
    webviews: Vec<gtk::Widget>,
    render_ctx: *mut c_void,
    render_api: Option<&'static RenderApi>,
    mpv_api: Option<&'static Api>,
    mpv_handle: Handle,
}

impl GlState {
    const fn new() -> Self {
        Self {
            gl_area: None,
            overlay: None,
            webviews: Vec::new(),
            render_ctx: null_mut(),
            render_api: None,
            mpv_api: None,
            mpv_handle: null_mut(),
        }
    }
}

thread_local! {
    static STATE: RefCell<GlState> = const { RefCell::new(GlState::new()) };
}

static UPDATE_APP: OnceLock<AppHandle> = OnceLock::new();
static CURSOR_HIDDEN: AtomicBool = AtomicBool::new(false);

fn apply_cursor_recursive(win: &gtk::gdk::Window, cursor: Option<&gtk::gdk::Cursor>) {
    win.set_cursor(cursor);
    for child in win.children() {
        apply_cursor_recursive(&child, cursor);
    }
}

fn apply_cursor_on_main_thread(app: &AppHandle, hidden: bool) {
    use gtk::prelude::*;

    CURSOR_HIDDEN.store(hidden, Ordering::Relaxed);
    let Some(main_win) = app.get_webview_window("main") else { return };
    let Ok(main_gtk) = main_win.gtk_window() else { return };
    let Some(root_gdk) = main_gtk.window() else { return };

    let cursor = if hidden {
        let display = root_gdk.display();
        gtk::gdk::Cursor::for_display(&display, gtk::gdk::CursorType::BlankCursor)
    } else {
        None
    };

    apply_cursor_recursive(&root_gdk, cursor.as_ref());
    STATE.with(|cell| {
        let s = cell.borrow();
        if let Some(area) = &s.gl_area {
            if let Some(gdk_win) = area.window() {
                gdk_win.set_cursor(cursor.as_ref());
            }
        }
    });
}

/// Hide or restore the GDK pointer cursor on the Wayland player surface.
pub(crate) fn set_cursor_hidden(app: &AppHandle, hidden: bool) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        apply_cursor_on_main_thread(&app_clone, hidden);
    });
}

/// Trigger an immediate GLArea redraw (e.g. after changing scaling/aspect while paused).
pub(crate) fn queue_render(app: &AppHandle) {
    let _ = app.run_on_main_thread(|| {
        use gtk::prelude::*;
        STATE.with(|cell| {
            let s = cell.borrow();
            if !s.render_ctx.is_null() {
                if let Some(area) = &s.gl_area {
                    area.queue_render();
                }
            }
        });
    });
}

/// Show or hide the transparent Svelte WebView layered over the Wayland GLArea.
pub(crate) fn set_svelte_hud(app: &AppHandle, show_svelte: bool) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        use gtk::prelude::*;

        let Some(main_win) = app_clone.get_webview_window("main") else { return };
        if show_svelte {
            let _ = main_win.with_webview(|wv| {
                use webkit2gtk::WebViewExt;
                wv.inner()
                    .set_background_color(&gtk::gdk::RGBA::new(0.0, 0.0, 0.0, 0.0));
            });
            STATE.with(|cell| {
                let s = cell.borrow();
                for wv in &s.webviews {
                    wv.set_app_paintable(true);
                    wv.show();
                    wv.grab_focus();
                }
            });
        } else {
            STATE.with(|cell| {
                let s = cell.borrow();
                for wv in &s.webviews {
                    wv.hide();
                }
                if let Some(area) = &s.gl_area {
                    if !s.render_ctx.is_null() {
                        area.grab_focus();
                        area.queue_render();
                    }
                }
            });
        }
    });
}

unsafe extern "C" fn on_mpv_render_update(_ctx: *mut c_void) {
    if RENDER_QUEUED.swap(true, Ordering::AcqRel) {
        return;
    }
    let Some(app) = UPDATE_APP.get() else {
        RENDER_QUEUED.store(false, Ordering::Release);
        return;
    };
    let _ = app.run_on_main_thread(|| {
        use gtk::prelude::*;
        RENDER_QUEUED.store(false, Ordering::Release);
        STATE.with(|cell| {
            let state = cell.borrow();
            if !state.render_ctx.is_null() {
                if let Some(area) = &state.gl_area {
                    area.queue_render();
                }
            }
        });
    });
}

fn send_mpv_args(args: &[&str]) {
    STATE.with(|cell| {
        let state = cell.borrow();
        if state.mpv_handle.is_null() {
            return;
        }
        let Some(api) = state.mpv_api else {
            return;
        };
        let Ok(cstrings): Result<Vec<CString>, _> = args.iter().map(|s| CString::new(*s)).collect()
        else {
            return;
        };
        let mut ptrs: Vec<*const c_char> = cstrings.iter().map(|s| s.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        unsafe {
            let _ = (api.command)(state.mpv_handle, ptrs.as_mut_ptr());
        }
    });
}

fn map_gdk_key(keyval: gtk::gdk::keys::Key) -> Option<String> {
    use gtk::gdk::keys::constants as k;
    let mapped = match keyval {
        k::space => "SPACE",
        k::Return | k::KP_Enter => "ENTER",
        k::Escape => "ESC",
        k::BackSpace => "BS",
        k::Tab => "TAB",
        k::Left => "LEFT",
        k::Right => "RIGHT",
        k::Up => "UP",
        k::Down => "DOWN",
        k::Home => "HOME",
        k::End => "END",
        k::Page_Up => "PGUP",
        k::Page_Down => "PGDWN",
        k::bracketleft => "[",
        k::bracketright => "]",
        k::period => ".",
        k::comma => ",",
        k::minus => "-",
        k::plus => "+",
        k::equal => "=",
        k::slash => "/",
        _ => {
            if let Some(ch) = keyval.to_unicode() {
                if !ch.is_control() {
                    return Some(ch.to_string());
                }
            }
            return None;
        }
    };
    Some(mapped.to_string())
}

fn ensure_gl_area(app: &AppHandle) -> Result<(gtk::GLArea, Vec<gtk::Widget>), String> {
    use gtk::gdk::EventMask;
    use gtk::prelude::*;

    if let Some(existing) = STATE.with(|cell| {
        let s = cell.borrow();
        s.gl_area
            .as_ref()
            .map(|a| (a.clone(), s.webviews.clone()))
    }) {
        return Ok(existing);
    }

    let main_win = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window is not available.".to_string())?;
    let vbox = main_win
        .default_vbox()
        .map_err(|err| format!("Cannot access main window container: {err}"))?;

    let overlay = gtk::Overlay::new();
    overlay.set_hexpand(true);
    overlay.set_vexpand(true);

    let gl_area = gtk::GLArea::new();
    gl_area.set_hexpand(true);
    gl_area.set_vexpand(true);
    gl_area.set_has_alpha(false);
    gl_area.set_has_depth_buffer(false);
    gl_area.set_has_stencil_buffer(false);
    gl_area.set_auto_render(false);
    gl_area.set_can_focus(true);
    gl_area.add_events(
        EventMask::POINTER_MOTION_MASK
            | EventMask::BUTTON_PRESS_MASK
            | EventMask::BUTTON_RELEASE_MASK
            | EventMask::SCROLL_MASK
            | EventMask::SMOOTH_SCROLL_MASK
            | EventMask::KEY_PRESS_MASK,
    );

    gl_area.connect_render(|area, _gl_ctx| {
        STATE.with(|cell| {
            let state = cell.borrow();
            if state.render_ctx.is_null() {
                return;
            }
            let Some(rapi) = state.render_api else {
                return;
            };
            unsafe {
                let _ = (rapi.update)(state.render_ctx);
                let mut fbo: c_int = 0;
                if let Some(gl_get_int) = gl_loader().gl_get_integerv {
                    gl_get_int(GL_FRAMEBUFFER_BINDING, &mut fbo);
                }
                let scale = area.scale_factor().max(1);
                let w = (area.allocated_width() * scale).max(1);
                let h = (area.allocated_height() * scale).max(1);
                let mut fbo_param = MpvOpenglFbo {
                    fbo,
                    w,
                    h,
                    internal_format: 0,
                };
                let mut flip_y: c_int = 1;
                // Do not block GTK's Wayland VSync frame clock inside render.
                let mut block_for_target_time: c_int = 0;
                let mut params = [
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_OPENGL_FBO,
                        data: (&mut fbo_param as *mut MpvOpenglFbo).cast::<c_void>(),
                    },
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_FLIP_Y,
                        data: (&mut flip_y as *mut c_int).cast::<c_void>(),
                    },
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME,
                        data: (&mut block_for_target_time as *mut c_int).cast::<c_void>(),
                    },
                    MpvRenderParam {
                        param_type: MPV_RENDER_PARAM_INVALID,
                        data: null_mut(),
                    },
                ];
                let _ = (rapi.render)(state.render_ctx, params.as_mut_ptr());
            }
        });
        gtk::glib::Propagation::Stop
    });

    let app_for_motion = app.clone();
    gl_area.connect_motion_notify_event(move |area, ev| {
        if CURSOR_HIDDEN.load(Ordering::Relaxed) {
            apply_cursor_on_main_thread(&app_for_motion, false);
        }
        let (x, y) = ev.position();
        let scale = area.scale_factor().max(1) as f64;
        let sx = (x * scale).round() as i32;
        let sy = (y * scale).round() as i32;
        send_mpv_args(&["mouse", &sx.to_string(), &sy.to_string()]);
        gtk::glib::Propagation::Stop
    });

    let app_for_btn = app.clone();
    gl_area.connect_button_press_event(move |area, ev| {
        if CURSOR_HIDDEN.load(Ordering::Relaxed) {
            apply_cursor_on_main_thread(&app_for_btn, false);
        }
        area.grab_focus();
        let (x, y) = ev.position();
        let scale = area.scale_factor().max(1) as f64;
        let sx = (x * scale).round() as i32;
        let sy = (y * scale).round() as i32;
        send_mpv_args(&["mouse", &sx.to_string(), &sy.to_string()]);

        let is_dbl = ev.event_type() == gtk::gdk::EventType::DoubleButtonPress;
        match ev.button() {
            1 if is_dbl => send_mpv_args(&["keypress", "MBTN_LEFT_DBL"]),
            1 => send_mpv_args(&["keydown", "MBTN_LEFT"]),
            2 => send_mpv_args(&["keypress", "MBTN_MID"]),
            3 => send_mpv_args(&["keypress", "MBTN_RIGHT"]),
            _ => {}
        }
        gtk::glib::Propagation::Stop
    });

    gl_area.connect_button_release_event(|area, ev| {
        let (x, y) = ev.position();
        let scale = area.scale_factor().max(1) as f64;
        let sx = (x * scale).round() as i32;
        let sy = (y * scale).round() as i32;
        send_mpv_args(&["mouse", &sx.to_string(), &sy.to_string()]);
        if ev.button() == 1 {
            send_mpv_args(&["keyup", "MBTN_LEFT"]);
        }
        gtk::glib::Propagation::Stop
    });

    gl_area.connect_scroll_event(|_area, ev| {
        use gtk::gdk::ScrollDirection;
        match ev.direction() {
            ScrollDirection::Up => send_mpv_args(&["keypress", "WHEEL_UP"]),
            ScrollDirection::Down => send_mpv_args(&["keypress", "WHEEL_DOWN"]),
            ScrollDirection::Smooth => {
                let (_, dy) = ev.delta();
                if dy < -0.05 {
                    send_mpv_args(&["keypress", "WHEEL_UP"]);
                } else if dy > 0.05 {
                    send_mpv_args(&["keypress", "WHEEL_DOWN"]);
                }
            }
            _ => {}
        }
        gtk::glib::Propagation::Stop
    });

    gl_area.connect_key_press_event(|_area, ev| {
        if let Some(key) = map_gdk_key(ev.keyval()) {
            send_mpv_args(&["keypress", &key]);
            return gtk::glib::Propagation::Stop;
        }
        gtk::glib::Propagation::Proceed
    });

    overlay.add(&gl_area);
    let webviews = vbox.children();
    for child in &webviews {
        vbox.remove(child);
        overlay.add_overlay(child);
    }
    vbox.pack_start(&overlay, true, true, 0);
    overlay.show();

    STATE.with(|cell| {
        let mut s = cell.borrow_mut();
        s.gl_area = Some(gl_area.clone());
        s.overlay = Some(overlay);
        s.webviews = webviews.clone();
    });

    Ok((gl_area, webviews))
}

/// Attach `mpv_render_context` to the in-window `gtk::GLArea`.
/// When `svelte_hud` is true, the main WebView stays layered transparently on
/// top of `gl_area` inside the `gtk::Overlay`; otherwise it is hidden for pure
/// native Lua OSD rendering.
pub(crate) fn attach(
    app: &AppHandle,
    api: &'static Api,
    render_api: &'static RenderApi,
    mpv_handle: Handle,
    svelte_hud: bool,
) -> Result<(), String> {
    let _ = UPDATE_APP.set(app.clone());
    let app_clone = app.clone();
    let handle_addr = mpv_handle as usize;
    let (tx, rx) = mpsc::sync_channel::<Result<(), String>>(1);

    app.run_on_main_thread(move || {
        use gtk::prelude::*;

        let res = (|| -> Result<(), String> {
            let (gl_area, webviews) = ensure_gl_area(&app_clone)?;
            if svelte_hud {
                if let Some(main_win) = app_clone.get_webview_window("main") {
                    let _ = main_win.with_webview(|wv| {
                        use webkit2gtk::WebViewExt;
                        wv.inner()
                            .set_background_color(&gtk::gdk::RGBA::new(0.0, 0.0, 0.0, 0.0));
                    });
                }
                for wv in &webviews {
                    wv.set_app_paintable(true);
                    wv.show();
                }
            } else {
                for wv in &webviews {
                    wv.hide();
                }
            }
            gl_area.show();
            gl_area.realize();
            gl_area.make_current();
            if let Some(err) = gl_area.error() {
                for wv in &webviews {
                    wv.show();
                }
                gl_area.hide();
                return Err(format!("OpenGL context error: {err}"));
            }

            let mut gl_init = MpvOpenglInitParams {
                get_proc_address,
                get_proc_address_ctx: null_mut(),
                extra_exts: std::ptr::null(),
            };
            let api_type = c"opengl";
            let wl_display = wayland_display_ptr(&gl_area);
            let mut params = Vec::with_capacity(4);
            params.push(MpvRenderParam {
                param_type: MPV_RENDER_PARAM_API_TYPE,
                data: api_type.as_ptr() as *mut c_void,
            });
            params.push(MpvRenderParam {
                param_type: MPV_RENDER_PARAM_OPENGL_INIT_PARAMS,
                data: (&mut gl_init as *mut MpvOpenglInitParams).cast::<c_void>(),
            });
            if !wl_display.is_null() {
                params.push(MpvRenderParam {
                    param_type: MPV_RENDER_PARAM_WL_DISPLAY,
                    data: wl_display,
                });
            }
            params.push(MpvRenderParam {
                param_type: MPV_RENDER_PARAM_INVALID,
                data: null_mut(),
            });

            let mut render_ctx: *mut c_void = null_mut();
            let code = unsafe {
                (render_api.create)(&mut render_ctx, handle_addr as Handle, params.as_mut_ptr())
            };
            if code < 0 || render_ctx.is_null() {
                for wv in &webviews {
                    wv.show();
                }
                gl_area.hide();
                let err_txt = unsafe {
                    let p = (api.error_string)(code);
                    if p.is_null() {
                        format!("error {code}")
                    } else {
                        CStr::from_ptr(p).to_string_lossy().into_owned()
                    }
                };
                return Err(format!("mpv_render_context_create failed: {err_txt}"));
            }

            RENDER_QUEUED.store(false, Ordering::Release);
            unsafe {
                (render_api.set_update_callback)(render_ctx, Some(on_mpv_render_update), null_mut());
            }

            STATE.with(|cell| {
                let mut s = cell.borrow_mut();
                s.render_ctx = render_ctx;
                s.render_api = Some(render_api);
                s.mpv_api = Some(api);
                s.mpv_handle = handle_addr as Handle;
            });

            if svelte_hud {
                for wv in &webviews {
                    wv.grab_focus();
                }
            } else {
                gl_area.grab_focus();
            }
            gl_area.queue_render();
            Ok(())
        })();

        let _ = tx.send(res);
    })
    .map_err(|err| format!("Failed to schedule OpenGL setup: {err}"))?;

    rx.recv()
        .map_err(|_| "OpenGL setup channel closed unexpectedly.".to_string())?
}

/// Tear down the `mpv_render_context` on the GTK main thread and restore the WebView.
pub(crate) fn teardown(app: &AppHandle) {
    let app_clone = app.clone();
    let (tx, rx) = mpsc::sync_channel::<()>(1);
    let scheduled = app.run_on_main_thread(move || {
        use gtk::prelude::*;

        apply_cursor_on_main_thread(&app_clone, false);
        if let Some(main_win) = app_clone.get_webview_window("main") {
            let _ = main_win.with_webview(|wv| {
                use webkit2gtk::WebViewExt;
                wv.inner()
                    .set_background_color(&gtk::gdk::RGBA::new(0.035, 0.055, 0.043, 1.0));
            });
        }

        STATE.with(|cell| {
            let mut s = cell.borrow_mut();
            let ctx = s.render_ctx;
            let rapi = s.render_api;
            s.render_ctx = null_mut();
            s.mpv_handle = null_mut();

            if !ctx.is_null() {
                if let Some(area) = &s.gl_area {
                    area.make_current();
                }
                if let Some(rapi) = rapi {
                    unsafe {
                        (rapi.set_update_callback)(ctx, None, null_mut());
                        (rapi.free)(ctx);
                    }
                }
            }

            if let Some(area) = &s.gl_area {
                area.hide();
            }
            for wv in &s.webviews {
                wv.show();
                wv.grab_focus();
            }
        });

        let _ = tx.send(());
    });

    if scheduled.is_ok() {
        let _ = rx.recv();
    }
}
