# Kino

A fast, cinema-style media client for **Jellyfin, Emby, Plex, and M3U playlists** built with Tauri, Svelte, and libmpv.

> Independent client — not affiliated with Jellyfin, Emby, or Plex.

![Kino Home](screenshots/kino-home-full-2026-12-20T21-52-00.png)

![Kino Detail View](screenshots/kino-detail-2026-12-20T21-53-44.png)

## Features

- **Multi-server support** — connect to **Jellyfin**, **Emby**, **Plex Media Server** (Token or Plex.tv), or any **M3U / M3U8** playlist
- **Direct play & hardware decoding** via embedded `libmpv` (no external player window)
- **Subtitles** — native `libass` rendering for ASS/SSA/SRT plus Stremio-compatible subtitle plugins
- **Browse & discover** — featured banner, Continue Watching, Next Up, filters, search (`Ctrl/⌘ + K`), and My List
- **Desktop integration** — mini player (`P`), Linux MPRIS, macOS Now Playing, & Windows SMTC media controls, live WebSocket sync, and SQLite caching

## Install

Download the latest release from the [GitHub Releases](https://github.com/MuhammadFarhanz/kino/releases) page:

### Windows (x64 & ARM64 — bundles `libmpv` + codecs)

- **Installer (Recommended):** Run `Kino_*_x64-setup.exe` (or `Kino_*_arm64-setup.exe` on Windows ARM64, or `*.msi` on x64).
- **Portable (`.zip`):** Extract `Kino_*_x64-portable.zip` (or `Kino_*_arm64-portable.zip`) and run `Kino.exe`.
  Override the library path with `KINO_LIBMPV_PATH=C:\path\to\libmpv-2.dll` if needed.

### macOS (Apple Silicon & Intel — bundles `libmpv` + codecs)

- Open `Kino_*_aarch64.dmg` (Apple Silicon) or `Kino_*_x86_64.dmg` (Intel) and drag **Kino** into Applications.

### Linux

- **All Distros — Flatpak (Recommended, bundles `libmpv` + codecs):**
  ```sh
  flatpak install --user ./Kino-*-x86_64.flatpak
  flatpak run dev.freebuff.kino
  ```
- **Ubuntu / Debian / Mint / Pop!\_OS (`.deb`):**
  ```sh
  sudo apt install ./kino_*_amd64.deb
  ```
- **Fedora / openSUSE / RHEL (`.rpm`):**
  ```sh
  sudo dnf install ./kino-*.x86_64.rpm
  ```
  *(On openSUSE: `sudo zypper install ./kino-*.x86_64.rpm`. On Fedora, `mpv-libs` is installed automatically from the default repo; enable [RPM Fusion](https://rpmfusion.org/) or use the Flatpak if you need patent-encumbered codecs like HEVC/H.265.)*
- **Arch Linux / EndeavourOS / CachyOS:**
  ```sh
  cd packaging/arch && makepkg -si
  ```
- **Portable (`AppImage`, bundles `libmpv`):**
  ```sh
  chmod +x Kino_*.AppImage && ./Kino_*.AppImage
  ```
  Override the library path with `KINO_LIBMPV_PATH=/path/to/libmpv.so.2` if you prefer a system `libmpv`.

### Android (Android 7.0+ / API 24+)

- Download `Kino_*_android-arm64.apk` from the [GitHub Releases](https://github.com/MuhammadFarhanz/kino/releases) page and install it on your Android device.
- Includes touch-friendly cinema playback (Direct Play + automatic HLS streaming via `hls.js`), subtitles (server WebVTT + Stremio plugins), Skip Intro/Recap, and Android MediaSession lock-screen controls.

## Building from Source

- [Node.js](https://nodejs.org/) 18+
- [Rust](https://www.rust-lang.org/) 1.77.2+ and [Tauri v2 system prerequisites](https://v2.tauri.app/start/prerequisites/)
- **Linux:** `libmpv` (`libmpv2` on Debian/Ubuntu/openSUSE, `mpv-libs` on Fedora, `mpv` on Arch) and X11 / XWayland
- **macOS:** `libmpv` (`brew install mpv`, or `mpv.app` / `IINA.app` in `/Applications`, or `KINO_LIBMPV_PATH=/path/to/libmpv.2.dylib`)
- **Windows:** `libmpv-2.dll` (run `pwsh scripts/fetch-windows-libmpv.ps1 -Arch x86_64` to download it into `src-tauri/`, or set `KINO_LIBMPV_PATH=C:\path\to\libmpv-2.dll`)

```sh
npm install
npm run tauri dev
```

Enter your Jellyfin server URL (e.g. `http://192.168.1.10:8096` or `https://media.example.com`) and sign in with your account.

To build installers locally:

```sh
npm run tauri build
```

Installers are written to `src-tauri/target/release/bundle/`.

To build for Android (requires JDK 17+, Android SDK, Android NDK, and `rustup target add aarch64-linux-android`):

```sh
npm run android:init
npm run android:build
```

## Player Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause |
| `←` / `→` | Seek ±10s |
| `↑` / `↓` | Volume |
| `F` / `P` | Fullscreen / Mini player |
| `C` / `A` | Subtitles / Audio menu |
| `N` | Next episode |
| `Esc` | Close menu or stop |

## Tests

```sh
npm run test:all
```
