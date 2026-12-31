use serde::{Deserialize, Serialize};
use tauri::AppHandle;

const DESKTOP_MANIFEST_URL: &str =
    "https://github.com/MuhammadFarhanz/kino/releases/latest/download/latest.json";
const RELEASES_BASE_URL: &str = "https://github.com/MuhammadFarhanz/kino/releases";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopFallbackUpdateInfo {
    pub version: String,
    #[serde(default)]
    pub notes: String,
    pub release_url: String,
}

#[derive(Debug, Deserialize)]
struct DesktopManifest {
    version: String,
    #[serde(default)]
    notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AndroidUpdateInfo {
    pub version: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub pub_date: String,
    pub url: String,
    pub sha256: String,
    #[serde(default)]
    pub size: u64,
}

#[cfg(target_os = "android")]
#[derive(Clone, Serialize)]
struct DownloadProgress {
    downloaded: u64,
    total: Option<u64>,
}

/// Return the app version embedded in the installed package.
#[tauri::command]
pub fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Fallback update check for desktop builds where the Tauri updater target is
/// unsupported (e.g. Flatpak, portable tarball, or local dev builds).
#[tauri::command]
pub async fn desktop_update_check_fallback(
    app: AppHandle,
) -> Result<Option<DesktopFallbackUpdateInfo>, String> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("Kino-Updater/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Could not create updater client: {e}"))?;

    let response = client
        .get(DESKTOP_MANIFEST_URL)
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("Could not check for updates: {e}"))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let response = response
        .error_for_status()
        .map_err(|e| format!("Could not check for updates: {e}"))?;
    let manifest: DesktopManifest = response
        .json()
        .await
        .map_err(|e| format!("Invalid update manifest: {e}"))?;

    let current = semver::Version::parse(
        app.package_info()
            .version
            .to_string()
            .trim_start_matches('v'),
    )
    .map_err(|e| format!("Invalid installed version: {e}"))?;
    let latest_str = manifest.version.trim().trim_start_matches('v').to_string();
    let latest = semver::Version::parse(&latest_str)
        .map_err(|e| format!("Invalid update version: {e}"))?;

    if latest > current {
        Ok(Some(DesktopFallbackUpdateInfo {
            release_url: format!("{RELEASES_BASE_URL}/tag/v{latest_str}"),
            version: latest_str,
            notes: manifest.notes,
        }))
    } else {
        Ok(None)
    }
}

/// Open a validated http(s) URL in the user's default browser.
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http and https URLs can be opened".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Could not open browser: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Could not open browser: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()
            .map_err(|e| format!("Could not open browser: {e}"))?;
        Ok(())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = trimmed;
        Err("Opening external URLs is handled by the browser on this platform".to_string())
    }
}

/// Check the Android update manifest. Desktop builds use the Tauri updater plugin.
#[tauri::command]
pub async fn android_update_check(app: AppHandle) -> Result<Option<AndroidUpdateInfo>, String> {
    #[cfg(target_os = "android")]
    {
        imp::check(&app).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err("Android updates are only available on Android".to_string())
    }
}

/// Download and verify an Android APK. Returns the local path for the native installer.
#[tauri::command]
pub async fn android_update_download(
    app: AppHandle,
    url: String,
    sha256: String,
    version: String,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        imp::download(&app, &url, &sha256, &version).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, url, sha256, version);
        Err("Android updates are only available on Android".to_string())
    }
}

#[cfg(target_os = "android")]
mod imp {
    use std::io::Write;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    use sha2::{Digest, Sha256};
    use tauri::{AppHandle, Emitter, Manager};

    use super::{AndroidUpdateInfo, DownloadProgress};

    const MANIFEST_URL: &str =
        "https://github.com/MuhammadFarhanz/kino/releases/latest/download/android-latest.json";
    const RELEASE_URL_PREFIX: &str = "https://github.com/MuhammadFarhanz/kino/releases/download/";

    fn client() -> Result<reqwest::Client, String> {
        reqwest::Client::builder()
            .user_agent(concat!("Kino-Android-Updater/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("Could not create updater client: {e}"))
    }

    pub async fn check(app: &AppHandle) -> Result<Option<AndroidUpdateInfo>, String> {
        let response = client()?
            .get(MANIFEST_URL)
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|e| format!("Could not check for updates: {e}"))?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let response = response
            .error_for_status()
            .map_err(|e| format!("Could not check for updates: {e}"))?;
        let body = response
            .text()
            .await
            .map_err(|e| format!("Could not read update manifest: {e}"))?;
        let info: AndroidUpdateInfo =
            serde_json::from_str(&body).map_err(|e| format!("Invalid update manifest: {e}"))?;

        let current = semver::Version::parse(
            app.package_info()
                .version
                .to_string()
                .trim_start_matches('v'),
        )
        .map_err(|e| format!("Invalid installed version: {e}"))?;
        let latest = semver::Version::parse(info.version.trim_start_matches('v'))
            .map_err(|e| format!("Invalid update version: {e}"))?;

        if latest > current {
            Ok(Some(info))
        } else {
            Ok(None)
        }
    }

    pub async fn download(
        app: &AppHandle,
        url: &str,
        sha256: &str,
        version: &str,
    ) -> Result<String, String> {
        if !url.starts_with(RELEASE_URL_PREFIX) || !url.ends_with(".apk") {
            return Err("Unexpected update download URL".to_string());
        }
        let expected = sha256.trim().to_ascii_lowercase();
        if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("Invalid update checksum".to_string());
        }

        let dir = app
            .path()
            .app_cache_dir()
            .map_err(|e| format!("Could not resolve cache directory: {e}"))?
            .join("updates");
        std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create update dir: {e}"))?;

        let safe_version: String = version
            .trim_start_matches('v')
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
            .collect();
        if safe_version.is_empty() {
            return Err("Invalid update version".to_string());
        }
        let dest: PathBuf = dir.join(format!("Kino-{safe_version}.apk"));
        let part: PathBuf = dir.join(format!(".Kino-{safe_version}.apk.part"));

        let mut response = client()?
            .get(url)
            .timeout(Duration::from_secs(600))
            .send()
            .await
            .map_err(|e| format!("Could not download update: {e}"))?
            .error_for_status()
            .map_err(|e| format!("Could not download update: {e}"))?;

        let total = response.content_length();
        let mut file = std::fs::File::create(&part)
            .map_err(|e| format!("Could not create update file: {e}"))?;
        let mut hasher = Sha256::new();
        let mut downloaded = 0u64;
        let mut last_emit = Instant::now() - Duration::from_secs(1);

        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| format!("Download interrupted: {e}"))?
        {
            file.write_all(&chunk)
                .map_err(|e| format!("Could not write update file: {e}"))?;
            hasher.update(&chunk);
            downloaded += chunk.len() as u64;
            if last_emit.elapsed() >= Duration::from_millis(150) || Some(downloaded) == total {
                let _ = app.emit(
                    "android-update-progress",
                    DownloadProgress { downloaded, total },
                );
                last_emit = Instant::now();
            }
        }
        file.flush()
            .map_err(|e| format!("Could not finish update file: {e}"))?;
        drop(file);

        let digest = hasher.finalize();
        let actual: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        if actual != expected {
            let _ = std::fs::remove_file(&part);
            return Err("Update checksum mismatch".to_string());
        }
        if dest.exists() {
            let _ = std::fs::remove_file(&dest);
        }
        std::fs::rename(&part, &dest)
            .map_err(|e| format!("Could not finalize update file: {e}"))?;
        let _ = app.emit(
            "android-update-progress",
            DownloadProgress {
                downloaded,
                total: Some(downloaded),
            },
        );
        Ok(dest.to_string_lossy().into_owned())
    }
}
