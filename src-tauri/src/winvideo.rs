// In-window Windows video embedding via a dedicated Win32 child HWND + libmpv `wid` (D3D11).
//
// Architecture:
// - During playback, a black Win32 child HWND (`KinoVideoHost`) is hosted inside
//   `main`'s client area while `main`'s WebView2 child window(s) are temporarily
//   hidden, giving `libmpv` (`vo=gpu`, `gpu-context=d3d11`, `hwdec=d3d11va`) a
//   clean zero-copy D3D11 swapchain surface.
// - The transparent Svelte HUD (`hud` WebviewWindow in `hud.rs`) is owned by
//   `main` (`GWLP_HWNDPARENT`) and tracks `main`'s client rect so DWM composites
//   it cleanly above the D3D11 video surface.
// - Also exposes the `RenderApi` / `waygl` signatures referenced by `embedded.rs`
//   and `hud.rs` so the shared player core stays platform-agnostic.

use std::ffi::{c_int, c_void};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, Once};

use tauri::{AppHandle, Manager};
use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
use windows_sys::Win32::Graphics::Gdi::{GetStockObject, BLACK_BRUSH, HBRUSH};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, EnumChildWindows, GetClientRect, IsWindowVisible,
    RegisterClassExW, SetWindowPos, ShowCursor, ShowWindow, CS_HREDRAW, CS_OWNDC, CS_VREDRAW,
    HWND_TOP, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOW, WNDCLASSEXW, WS_CHILD,
    WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_VISIBLE,
};

use crate::embedded::{Api, Handle};

#[repr(C)]
pub(crate) struct MpvRenderParam {
    pub param_type: c_int,
    pub data: *mut c_void,
}

#[allow(dead_code)]
pub(crate) struct RenderApi {
    pub create: unsafe extern "C" fn(*mut *mut c_void, Handle, *mut MpvRenderParam) -> c_int,
    pub set_update_callback:
        unsafe extern "C" fn(*mut c_void, Option<unsafe extern "C" fn(*mut c_void)>, *mut c_void),
    pub update: unsafe extern "C" fn(*mut c_void) -> u64,
    pub render: unsafe extern "C" fn(*mut c_void, *mut MpvRenderParam) -> c_int,
    pub report_swap: unsafe extern "C" fn(*mut c_void),
    pub free: unsafe extern "C" fn(*mut c_void),
}

#[derive(Default)]
struct VideoState {
    main_hwnd: usize,
    video_hwnd: usize,
    hidden_children: Vec<usize>,
    active: bool,
}

static STATE: Mutex<VideoState> = Mutex::new(VideoState {
    main_hwnd: 0,
    video_hwnd: 0,
    hidden_children: Vec::new(),
    active: false,
});
static CLASS_REGISTERED: Once = Once::new();
static CURSOR_HIDDEN: AtomicBool = AtomicBool::new(false);

fn wide_class_name() -> Vec<u16> {
    "KinoVideoHost\0".encode_utf16().collect()
}

fn ensure_window_class() {
    CLASS_REGISTERED.call_once(|| unsafe {
        let class_name = wide_class_name();
        let hinstance = GetModuleHandleW(null());
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW | CS_OWNDC,
            lpfnWndProc: Some(DefWindowProcW),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: null_mut(),
            hCursor: null_mut(),
            hbrBackground: GetStockObject(BLACK_BRUSH) as HBRUSH,
            lpszMenuName: null(),
            lpszClassName: class_name.as_ptr(),
            hIconSm: null_mut(),
        };
        let _ = RegisterClassExW(&wc);
    });
}

struct EnumCtx {
    parent: HWND,
    skip: HWND,
    hidden: Vec<usize>,
}

unsafe extern "system" fn hide_sibling_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam as *mut EnumCtx);
    if hwnd != ctx.skip && hwnd != ctx.parent && IsWindowVisible(hwnd) != 0 {
        ShowWindow(hwnd, SW_HIDE);
        ctx.hidden.push(hwnd as usize);
    }
    1
}

/// Create or reuse the dedicated child `HWND` inside `main` for `libmpv` `wid`
/// playback, hide WebView2's child window(s) for the duration of playback, and
/// return the `HWND` value as `u64`.
pub(crate) fn prepare_video_hwnd(app: &AppHandle) -> Result<u64, String> {
    let (tx, rx) = mpsc::sync_channel::<Result<u64, String>>(1);
    let app_clone = app.clone();

    app.run_on_main_thread(move || {
        let outcome = (|| -> Result<u64, String> {
            let main_win = app_clone
                .get_webview_window("main")
                .ok_or_else(|| "Main window not found.".to_string())?;
            let main_hwnd = main_win
                .hwnd()
                .map_err(|e| format!("Cannot get Win32 HWND: {e}"))?
                .0 as HWND;
            if main_hwnd.is_null() {
                return Err("Main window HWND is null.".to_string());
            }

            ensure_window_class();

            let mut rect = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            unsafe {
                let _ = GetClientRect(main_hwnd, &mut rect);
            }
            let width = (rect.right - rect.left).max(1);
            let height = (rect.bottom - rect.top).max(1);

            let mut state = STATE
                .lock()
                .map_err(|_| "Windows video state is broken.".to_string())?;

            let video_hwnd = if state.video_hwnd != 0 && state.main_hwnd == main_hwnd as usize {
                state.video_hwnd as HWND
            } else {
                let class_name = wide_class_name();
                let hinstance = unsafe { GetModuleHandleW(null()) };
                let child = unsafe {
                    CreateWindowExW(
                        0,
                        class_name.as_ptr(),
                        null(),
                        WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                        0,
                        0,
                        width,
                        height,
                        main_hwnd,
                        null_mut(),
                        hinstance,
                        null(),
                    )
                };
                if child.is_null() {
                    return Err("Failed to create Win32 video host window.".to_string());
                }
                state.main_hwnd = main_hwnd as usize;
                state.video_hwnd = child as usize;
                child
            };

            // Hide WebView2 child window(s) while libmpv owns the client area.
            if !state.active {
                let mut ctx = EnumCtx {
                    parent: main_hwnd,
                    skip: video_hwnd,
                    hidden: Vec::new(),
                };
                unsafe {
                    EnumChildWindows(
                        main_hwnd,
                        Some(hide_sibling_proc),
                        (&mut ctx as *mut EnumCtx) as LPARAM,
                    );
                }
                state.hidden_children = ctx.hidden;
                state.active = true;
            }

            unsafe {
                let _ = SetWindowPos(
                    video_hwnd,
                    HWND_TOP,
                    0,
                    0,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                ShowWindow(video_hwnd, SW_SHOW);
            }

            Ok(video_hwnd as usize as u64)
        })();

        let _ = tx.send(outcome);
    })
    .map_err(|e| format!("Failed to schedule Windows video setup: {e}"))?;

    rx.recv()
        .map_err(|_| "Windows video setup cancelled.".to_string())?
}

/// Resize the active Win32 video host child `HWND` synchronously on the UI thread.
pub(crate) fn sync_video_bounds_on_main_thread(_app: &AppHandle) {
    let Ok(state) = STATE.lock() else { return };
    if !state.active || state.main_hwnd == 0 || state.video_hwnd == 0 {
        return;
    }
    let main_hwnd = state.main_hwnd as HWND;
    let video_hwnd = state.video_hwnd as HWND;
    drop(state);

    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    unsafe {
        if GetClientRect(main_hwnd, &mut rect) != 0 {
            let width = (rect.right - rect.left).max(1);
            let height = (rect.bottom - rect.top).max(1);
            let _ = SetWindowPos(
                video_hwnd,
                HWND_TOP,
                0,
                0,
                width,
                height,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }
}

/// Give Win32 keyboard focus to the embedded libmpv video host (used in Lua OSC mode).
pub(crate) fn focus_video_on_main_thread() {
    let Ok(state) = STATE.lock() else { return };
    if state.active && state.video_hwnd != 0 {
        let video_hwnd = state.video_hwnd as HWND;
        drop(state);
        unsafe {
            let _ = SetFocus(video_hwnd);
        }
    }
}

/// Hide the Win32 video host child `HWND` and restore WebView2's child window(s).
pub(crate) fn teardown(app: &AppHandle) {
    let (tx, rx) = mpsc::sync_channel::<()>(1);
    let dispatched = app.run_on_main_thread(move || {
        apply_cursor_on_main_thread(false);
        if let Ok(mut state) = STATE.lock() {
            let video_hwnd = state.video_hwnd as HWND;
            let main_hwnd = state.main_hwnd as HWND;
            let hidden = std::mem::take(&mut state.hidden_children);
            state.active = false;
            drop(state);

            unsafe {
                if !video_hwnd.is_null() {
                    ShowWindow(video_hwnd, SW_HIDE);
                }
                for child in hidden {
                    if child != 0 {
                        ShowWindow(child as HWND, SW_SHOW);
                    }
                }
                if !main_hwnd.is_null() {
                    let _ = SetFocus(main_hwnd);
                }
            }
        }
        let _ = tx.send(());
    });
    if dispatched.is_ok() {
        let _ = rx.recv();
    }
}

fn apply_cursor_on_main_thread(hidden: bool) {
    let was = CURSOR_HIDDEN.swap(hidden, Ordering::Relaxed);
    if was != hidden {
        unsafe {
            ShowCursor(if hidden { 0 } else { 1 });
        }
    }
}

/// Hide or restore the Win32 cursor during fullscreen/idle playback.
pub(crate) fn set_cursor_hidden(app: &AppHandle, hidden: bool) {
    let _ = app.run_on_main_thread(move || {
        apply_cursor_on_main_thread(hidden);
    });
}

// Parity stubs for `waygl` inline-GL calls (Windows uses native `wid` + D3D11).
#[allow(dead_code)]
pub(crate) fn attach(
    _app: &AppHandle,
    _api: &'static Api,
    _render_api: &'static RenderApi,
    _handle: Handle,
    _svelte_hud: bool,
) -> Result<(), String> {
    Err("Inline OpenGL rendering is not used on Windows.".to_string())
}

pub(crate) fn queue_render(_app: &AppHandle) {}

pub(crate) fn set_svelte_hud(_app: &AppHandle, _visible: bool) {}
