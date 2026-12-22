// Cross-platform runtime dynamic library loader and C numeric locale helper.
//
// Uses `dlopen`/`dlsym` on Linux & macOS and `LoadLibraryW`/`GetProcAddress`
// on Windows so neither `libmpv` nor `libsqlite3` requires compile-time SDKs
// or link-time import libraries.

use std::ffi::{c_void, CString};

/// Open a shared library by name or path. Returns null on failure.
pub(crate) unsafe fn open(name: &str, global: bool) -> *mut c_void {
    #[cfg(unix)]
    {
        let Ok(c_name) = CString::new(name) else {
            return std::ptr::null_mut();
        };
        let flags = if global {
            libc::RTLD_NOW | libc::RTLD_GLOBAL
        } else {
            libc::RTLD_NOW
        };
        libc::dlopen(c_name.as_ptr(), flags)
    }

    #[cfg(target_os = "windows")]
    {
        let _ = global;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::System::LibraryLoader::LoadLibraryW;

        let wide: Vec<u16> = std::ffi::OsStr::new(name)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        LoadLibraryW(wide.as_ptr())
    }
}

/// Resolve a C symbol from an open library handle.
pub(crate) unsafe fn symbol<T: Copy>(lib: *mut c_void, name: &str) -> Option<T> {
    let c_name = CString::new(name).ok()?;

    #[cfg(unix)]
    {
        let pointer = libc::dlsym(lib, c_name.as_ptr());
        if pointer.is_null() {
            None
        } else {
            Some(std::mem::transmute_copy::<*mut c_void, T>(&pointer))
        }
    }

    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::System::LibraryLoader::GetProcAddress;

        let proc = GetProcAddress(lib, c_name.as_ptr().cast::<u8>())?;
        let ptr = proc as *const c_void;
        Some(std::mem::transmute_copy::<*const c_void, T>(&ptr))
    }
}

/// libmpv refuses to initialize when `LC_NUMERIC` is not `"C"`.
pub(crate) fn force_c_numeric_locale() {
    #[cfg(unix)]
    unsafe {
        libc::setlocale(libc::LC_NUMERIC, c"C".as_ptr());
    }

    #[cfg(target_os = "windows")]
    unsafe {
        use std::ffi::{c_char, c_int};
        const LC_NUMERIC: c_int = 4;
        extern "C" {
            fn setlocale(category: c_int, locale: *const c_char) -> *mut c_char;
        }
        let _ = setlocale(LC_NUMERIC, c"C".as_ptr());
    }
}
