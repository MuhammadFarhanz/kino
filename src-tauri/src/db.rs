// Small persistent cache for Jellyfin / Emby / Plex answers.
//
// On desktop (Linux, macOS, Windows), libsqlite3 is loaded at run time with
// dlopen/LoadLibrary so the app needs no extra crate or development headers.
// On Android, linker namespaces restrict dlopen of system libsqlite3.so, so we
// use a lightweight thread-safe JSON file cache backed by app_cache_dir.

#[cfg(not(target_os = "android"))]
mod sqlite_impl {
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::path::Path;
    use std::sync::Mutex;

    type Db = *mut c_void;
    type Stmt = *mut c_void;

    const SQLITE_OK: c_int = 0;
    const SQLITE_ROW: c_int = 100;
    // Default destructor value: SQLite copies the text, so we can free ours.
    const SQLITE_TRANSIENT: isize = -1;

    struct Api {
        open: unsafe extern "C" fn(*const c_char, *mut Db) -> c_int,
        close: unsafe extern "C" fn(Db) -> c_int,
        exec: unsafe extern "C" fn(
            Db,
            *const c_char,
            *mut c_void,
            *mut c_void,
            *mut *mut c_char,
        ) -> c_int,
        prepare: unsafe extern "C" fn(Db, *const c_char, c_int, *mut Stmt, *mut *const c_char) -> c_int,
        bind_text: unsafe extern "C" fn(Stmt, c_int, *const c_char, c_int, isize) -> c_int,
        bind_int64: unsafe extern "C" fn(Stmt, c_int, i64) -> c_int,
        step: unsafe extern "C" fn(Stmt) -> c_int,
        column_text: unsafe extern "C" fn(Stmt, c_int) -> *const u8,
        column_bytes: unsafe extern "C" fn(Stmt, c_int) -> c_int,
        finalize: unsafe extern "C" fn(Stmt) -> c_int,
        errmsg: unsafe extern "C" fn(Db) -> *const c_char,
    }

    // SAFETY: the fields are plain function addresses from libsqlite3.
    unsafe impl Send for Api {}
    unsafe impl Sync for Api {}

    struct Cache {
        api: Api,
        db: Db,
    }

    // SAFETY: every use of the db pointer is behind the CACHE mutex.
    unsafe impl Send for Cache {}

    static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

    unsafe fn open_api() -> Result<Api, String> {
        let mut last_error = String::from("libsqlite3 is not installed.");
        #[cfg(target_os = "macos")]
        let candidates: Vec<String> = vec![
            "/usr/lib/libsqlite3.dylib".to_string(),
            "libsqlite3.dylib".to_string(),
        ];
        #[cfg(target_os = "linux")]
        let candidates: Vec<String> =
            vec!["libsqlite3.so.0".to_string(), "libsqlite3.so".to_string()];
        #[cfg(target_os = "windows")]
        let candidates: Vec<String> = {
            let mut list = Vec::with_capacity(4);
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    list.push(dir.join("sqlite3.dll").to_string_lossy().into_owned());
                }
            }
            // Prefer the inbox Windows system SQLite (System32\winsqlite3.dll) over
            // arbitrary `sqlite3.dll` copies on PATH (e.g. MinGW / Strawberry Perl).
            list.push("winsqlite3.dll".to_string());
            list.push("sqlite3.dll".to_string());
            list
        };
        for name in candidates {
            let lib = crate::dynlib::open(&name, false);
            if lib.is_null() {
                last_error = format!("libsqlite3 not found ({name})");
                continue;
            }
            let Some(open) = crate::dynlib::symbol(lib, "sqlite3_open") else {
                continue;
            };
            let Some(close) = crate::dynlib::symbol(lib, "sqlite3_close") else {
                continue;
            };
            let Some(exec) = crate::dynlib::symbol(lib, "sqlite3_exec") else {
                continue;
            };
            let Some(prepare) = crate::dynlib::symbol(lib, "sqlite3_prepare_v2") else {
                continue;
            };
            let Some(bind_text) = crate::dynlib::symbol(lib, "sqlite3_bind_text") else {
                continue;
            };
            let Some(bind_int64) = crate::dynlib::symbol(lib, "sqlite3_bind_int64") else {
                continue;
            };
            let Some(step) = crate::dynlib::symbol(lib, "sqlite3_step") else {
                continue;
            };
            let Some(column_text) = crate::dynlib::symbol(lib, "sqlite3_column_text") else {
                continue;
            };
            let Some(column_bytes) = crate::dynlib::symbol(lib, "sqlite3_column_bytes") else {
                continue;
            };
            let Some(finalize) = crate::dynlib::symbol(lib, "sqlite3_finalize") else {
                continue;
            };
            let Some(errmsg) = crate::dynlib::symbol(lib, "sqlite3_errmsg") else {
                continue;
            };

            return Ok(Api {
                open,
                close,
                exec,
                prepare,
                bind_text,
                bind_int64,
                step,
                column_text,
                column_bytes,
                finalize,
                errmsg,
            });
        }
        Err(last_error)
    }

    fn error_of(api: &Api, db: Db) -> String {
        if db.is_null() {
            return "unknown SQLite error".to_string();
        }
        unsafe {
            let pointer = (api.errmsg)(db);
            if pointer.is_null() {
                "unknown SQLite error".to_string()
            } else {
                CStr::from_ptr(pointer).to_string_lossy().into_owned()
            }
        }
    }

    /// Open the cache file and create the table. Safe to call more than once.
    pub fn init(path: &Path) -> Result<(), String> {
        let mut guard = CACHE.lock().map_err(|_| "cache is broken".to_string())?;
        if guard.is_some() {
            return Ok(());
        }

        let api = unsafe { open_api()? };

        let sql_path =
            CString::new(path.to_string_lossy().as_bytes()).map_err(|err| err.to_string())?;
        let mut db: Db = std::ptr::null_mut();
        let code = unsafe { (api.open)(sql_path.as_ptr(), &mut db) };
        if code != SQLITE_OK || db.is_null() {
            return Err(format!("Cannot open the cache file: {}", error_of(&api, db)));
        }

        let schema = CString::new(
            "PRAGMA journal_mode=WAL;\
             PRAGMA synchronous=NORMAL;\
             CREATE TABLE IF NOT EXISTS cache (\
               key TEXT PRIMARY KEY,\
               body TEXT NOT NULL,\
               expires INTEGER NOT NULL\
             );",
        )
        .map_err(|err| err.to_string())?;
        let code = unsafe {
            (api.exec)(
                db,
                schema.as_ptr(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if code != SQLITE_OK {
            let message = error_of(&api, db);
            unsafe { (api.close)(db) };
            return Err(format!("Cannot create the cache table: {message}"));
        }

        *guard = Some(Cache { api, db });
        Ok(())
    }

    /// Read one cached answer. Returns None when it is missing or too old.
    pub fn get(key: &str) -> Option<String> {
        let guard = CACHE.lock().ok()?;
        let cache = guard.as_ref()?;
        let api = &cache.api;

        let sql = CString::new("SELECT body FROM cache WHERE key = ?1 AND expires > ?2").ok()?;
        let mut stmt: Stmt = std::ptr::null_mut();
        unsafe {
            if (api.prepare)(cache.db, sql.as_ptr(), -1, &mut stmt, std::ptr::null_mut())
                != SQLITE_OK
            {
                return None;
            }
        }
        let c_key = CString::new(key).ok()?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|time| time.as_secs() as i64)
            .unwrap_or(0);

        let value = unsafe {
            (api.bind_text)(
                stmt,
                1,
                c_key.as_ptr(),
                c_key.as_bytes().len() as c_int,
                SQLITE_TRANSIENT,
            );
            (api.bind_int64)(stmt, 2, now);
            if (api.step)(stmt) == SQLITE_ROW {
                let text = (api.column_text)(stmt, 0);
                let length = (api.column_bytes)(stmt, 0).max(0) as usize;
                if text.is_null() {
                    None
                } else {
                    let bytes = std::slice::from_raw_parts(text, length);
                    Some(String::from_utf8_lossy(bytes).into_owned())
                }
            } else {
                None
            }
        };
        unsafe { (api.finalize)(stmt) };
        value
    }

    /// Store one answer for the next `ttl_seconds` seconds.
    pub fn put(key: &str, body: &str, ttl_seconds: i64) {
        let Ok(guard) = CACHE.lock() else { return };
        let Some(cache) = guard.as_ref() else { return };
        let api = &cache.api;

        let Ok(sql) = CString::new(
            "INSERT OR REPLACE INTO cache (key, body, expires) VALUES (?1, ?2, ?3)",
        ) else {
            return;
        };
        let mut stmt: Stmt = std::ptr::null_mut();
        unsafe {
            if (api.prepare)(cache.db, sql.as_ptr(), -1, &mut stmt, std::ptr::null_mut())
                != SQLITE_OK
            {
                return;
            }
        }

        // A time to live of zero or less means "do not keep this".
        let expires = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|time| time.as_secs() as i64)
            .unwrap_or(0)
            + ttl_seconds.max(0);

        let c_key = CString::new(key).ok();
        let c_body = CString::new(body).ok();
        unsafe {
            if let Some(ref k) = c_key {
                (api.bind_text)(
                    stmt,
                    1,
                    k.as_ptr(),
                    k.as_bytes().len() as c_int,
                    SQLITE_TRANSIENT,
                );
            }
            if let Some(ref b) = c_body {
                (api.bind_text)(
                    stmt,
                    2,
                    b.as_ptr(),
                    b.as_bytes().len() as c_int,
                    SQLITE_TRANSIENT,
                );
            }
            (api.bind_int64)(stmt, 3, expires);
            (api.step)(stmt);
            (api.finalize)(stmt);
        }
    }

    /// Remove every cached answer.
    pub fn clear() {
        let Ok(guard) = CACHE.lock() else { return };
        let Some(cache) = guard.as_ref() else { return };
        let Ok(sql) = CString::new("DELETE FROM cache") else {
            return;
        };
        unsafe {
            (cache.api.exec)(
                cache.db,
                sql.as_ptr(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
        }
    }
}

#[cfg(target_os = "android")]
mod file_cache_impl {
    use serde::{Deserialize, Serialize};
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    #[derive(Clone, Serialize, Deserialize)]
    struct Entry {
        body: String,
        expires: i64,
    }

    struct Store {
        path: PathBuf,
        entries: HashMap<String, Entry>,
    }

    static CACHE: Mutex<Option<Store>> = Mutex::new(None);

    fn now_secs() -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|t| t.as_secs() as i64)
            .unwrap_or(0)
    }

    fn persist(store: &Store) {
        let tmp = store.path.with_extension("json.tmp");
        if let Ok(bytes) = serde_json::to_vec(&store.entries) {
            if std::fs::write(&tmp, bytes).is_ok() {
                let _ = std::fs::rename(&tmp, &store.path);
            }
        }
    }

    pub fn init(path: &Path) -> Result<(), String> {
        let mut guard = CACHE.lock().map_err(|_| "cache is broken".to_string())?;
        if guard.is_some() {
            return Ok(());
        }
        let json_path = path.with_extension("json");
        let now = now_secs();
        let mut entries: HashMap<String, Entry> = std::fs::read(&json_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        entries.retain(|_, v| v.expires > now);
        *guard = Some(Store {
            path: json_path,
            entries,
        });
        Ok(())
    }

    pub fn get(key: &str) -> Option<String> {
        let guard = CACHE.lock().ok()?;
        let store = guard.as_ref()?;
        let entry = store.entries.get(key)?;
        if entry.expires > now_secs() {
            Some(entry.body.clone())
        } else {
            None
        }
    }

    pub fn put(key: &str, body: &str, ttl_seconds: i64) {
        let Ok(mut guard) = CACHE.lock() else { return };
        let Some(store) = guard.as_mut() else { return };
        let now = now_secs();
        let expires = now + ttl_seconds.max(0);
        if expires <= now {
            store.entries.remove(key);
        } else {
            store.entries.insert(
                key.to_string(),
                Entry {
                    body: body.to_string(),
                    expires,
                },
            );
        }
        persist(store);
    }

    pub fn clear() {
        let Ok(mut guard) = CACHE.lock() else { return };
        let Some(store) = guard.as_mut() else { return };
        store.entries.clear();
        let _ = std::fs::remove_file(&store.path);
    }
}

#[cfg(not(target_os = "android"))]
pub use sqlite_impl::{clear, get, init, put};

#[cfg(target_os = "android")]
pub use file_cache_impl::{clear, get, init, put};

#[cfg(test)]
mod tests {
    #[test]
    fn round_trip() {
        let path = std::env::temp_dir().join("jellyfin-cache-test.db");
        let _ = std::fs::remove_file(&path);
        super::init(&path).expect("cache opens");
        assert_eq!(super::get("a"), None);
        super::put("a", "{\"Items\":[]}", 60);
        assert_eq!(super::get("a").as_deref(), Some("{\"Items\":[]}"));
        super::put("b", "old", -1);
        assert_eq!(super::get("b"), None);
        super::clear();
        assert_eq!(super::get("a"), None);
    }
}
