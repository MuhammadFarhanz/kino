// In-window macOS video rendering via Cocoa NSOpenGLView + libmpv OpenGL render API.
//
// Exposes the same interface as `waygl.rs` so `embedded.rs` and `hud.rs` share
// the exact same inline-HUD playback flow on both Linux (Wayland) and macOS.

use std::ffi::{c_int, c_void};
use std::sync::mpsc;

use tauri::{AppHandle, Manager};

use crate::embedded::{Api, Handle};

#[repr(C)]
pub(crate) struct MpvRenderParam {
    pub param_type: c_int,
    pub data: *mut c_void,
}

pub(crate) struct RenderApi {
    pub create: unsafe extern "C" fn(*mut *mut c_void, Handle, *mut MpvRenderParam) -> c_int,
    pub set_update_callback:
        unsafe extern "C" fn(*mut c_void, Option<unsafe extern "C" fn(*mut c_void)>, *mut c_void),
    pub update: unsafe extern "C" fn(*mut c_void) -> u64,
    pub render: unsafe extern "C" fn(*mut c_void, *mut MpvRenderParam) -> c_int,
    pub report_swap: unsafe extern "C" fn(*mut c_void),
    pub free: unsafe extern "C" fn(*mut c_void),
}

extern "C" {
    fn kino_macgl_attach_main(
        ns_window_ptr: *mut c_void,
        wk_webview_ptr: *mut c_void,
        mpv_handle: Handle,
        create_fn: unsafe extern "C" fn(*mut *mut c_void, Handle, *mut MpvRenderParam) -> c_int,
        set_update_cb_fn: unsafe extern "C" fn(
            *mut c_void,
            Option<unsafe extern "C" fn(*mut c_void)>,
            *mut c_void,
        ),
        update_fn: unsafe extern "C" fn(*mut c_void) -> u64,
        render_fn: unsafe extern "C" fn(*mut c_void, *mut MpvRenderParam) -> c_int,
        report_swap_fn: unsafe extern "C" fn(*mut c_void),
        free_fn: unsafe extern "C" fn(*mut c_void),
        svelte_hud: bool,
    ) -> c_int;
    fn kino_macgl_teardown_main();
    fn kino_macgl_queue_render();
    fn kino_macgl_set_svelte_hud(visible: bool);
    fn kino_macgl_set_cursor_hidden(hidden: bool);
}

/// Attach a Retina-aware Cocoa NSOpenGLView behind `main`'s WKWebView and bind
/// `libmpv`'s OpenGL render context to it.
pub(crate) fn attach(
    app: &AppHandle,
    _api: &'static Api,
    render_api: &'static RenderApi,
    handle: Handle,
    svelte_hud: bool,
) -> Result<(), String> {
    let (tx, rx) = mpsc::sync_channel::<Result<(), String>>(1);
    let main_win = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found.".to_string())?;
    let handle_addr = handle as usize;
    let tx_err = tx.clone();

    let res = main_win.with_webview(move |webview| {
        let outcome = (|| -> Result<(), String> {
            let ns_window = webview.ns_window();
            let wk_ptr = webview.inner();
            if ns_window.is_null() {
                return Err("NSWindow handle is null.".to_string());
            }
            if wk_ptr.is_null() {
                return Err("WKWebView handle is null.".to_string());
            }

            let rc = unsafe {
                kino_macgl_attach_main(
                    ns_window,
                    wk_ptr,
                    handle_addr as Handle,
                    render_api.create,
                    render_api.set_update_callback,
                    render_api.update,
                    render_api.render,
                    render_api.report_swap,
                    render_api.free,
                    svelte_hud,
                )
            };
            if rc < 0 {
                Err(format!(
                    "Failed to initialize macOS OpenGL libmpv surface (code {rc})."
                ))
            } else {
                Ok(())
            }
        })();
        let _ = tx.send(outcome);
    });
    if let Err(err) = res {
        let _ = tx_err.send(Err(format!("Webview dispatch failed: {err}")));
    }

    rx.recv()
        .map_err(|_| "macOS OpenGL surface setup cancelled.".to_string())?
}

/// Free the libmpv render context, remove the NSOpenGLView, and restore WKWebView.
pub(crate) fn teardown(app: &AppHandle) {
    let (tx, rx) = mpsc::sync_channel::<()>(1);
    let dispatched = app.run_on_main_thread(move || {
        unsafe { kino_macgl_teardown_main() };
        let _ = tx.send(());
    });
    if dispatched.is_ok() {
        let _ = rx.recv();
    }
}

/// Trigger a redraw on the active NSOpenGLView.
pub(crate) fn queue_render(_app: &AppHandle) {
    unsafe { kino_macgl_queue_render() };
}

/// Toggle visibility of the inline Svelte HUD WebView over the video surface.
pub(crate) fn set_svelte_hud(_app: &AppHandle, visible: bool) {
    unsafe { kino_macgl_set_svelte_hud(visible) };
}

/// Hide or restore the macOS mouse cursor during fullscreen/idle playback.
pub(crate) fn set_cursor_hidden(_app: &AppHandle, hidden: bool) {
    unsafe { kino_macgl_set_cursor_hidden(hidden) };
}
