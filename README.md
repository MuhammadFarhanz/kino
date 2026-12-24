# Kino

A fast, cinema-style media client for **Jellyfin**, **Emby**, **Plex**, and **M3U/M3U8** playlists — built with Tauri, Svelte, and `libmpv`.

![Kino Home](screenshots/kino-home-full-2026-12-20T21-52-00.png)

## Features

- **Multi-server** — connect to Jellyfin, Emby, Plex (X-Plex-Token or Plex.tv account), or any M3U/M3U8 playlist with grouped movies, series, and live streams
- **Playback everywhere** — desktop direct play and hardware decoding in-app via `libmpv`; touch-friendly Android WebPlayer with direct play, automatic HLS streaming via `hls.js`, fullscreen, and lock-screen MediaSession controls
- **Subtitles & audio** — ASS/SSA/SRT rendering via `libass` on desktop, server WebVTT and converted SRT/ASS tracks on Android, Stremio-compatible subtitle plugins, and track switching
- **Skip intro & recap** — automatic or one-click skips from Jellyfin Intro Skipper (install and scan from Settings), Plex markers, and chapter segments
- **Profiles** — saved server profiles, local profiles with isolated watch history and preferences, optional 4-digit PIN locks, and per-profile home layouts
- **Browse & discover** — featured banner, Continue Watching, Next Up, Top Rated, Collections, My List, Recently Added, filters, sorting, and quick search (`Ctrl/⌘ + K`)
- **Desktop integration** — media controls on Linux (MPRIS), macOS (Now Playing), and Windows (SMTC), live WebSocket progress sync, SQLite cache, mini player, playback speed, HDR tone mapping, and multiple themes

## Install

Download the latest release from [GitHub Releases](https://github.com/MuhammadFarhanz/kino/releases).

### Windows (x64 & ARM64 — bundles `libmpv` + codecs)

- **Installer:** run `Kino_*_x64-setup.exe` or `Kino_*_arm64-setup.exe` (or the x64 `.msi`)
- **Portable:** extract `Kino_*_x64-portable.zip` or `Kino_*_arm64-portable.zip` and run `Kino.exe`
- Override `libmpv` with `KINO_LIBMPV_PATH=C:\path\to\libmpv-2.dll` if needed

### macOS (Apple Silicon & Intel — bundles `libmpv` + codecs)

- Open `Kino_*_aarch64.dmg` (Apple Silicon) or `Kino_*_x86_64.dmg` (Intel) and drag **Kino** into Applications

### Linux

- **Flatpak (recommended — bundles `libmpv` + codecs):**
  ```sh
  flatpak install --user ./Kino-*-x86_64.flatpak
  flatpak run dev.freebuff.kino
  ```
- **Debian / Ubuntu / Mint / Pop!_OS (`.deb`):**
  ```sh
  sudo apt install ./kino_*_amd64.deb
  ```
- **Fedora / openSUSE / RHEL (`.rpm`):**
  ```sh
  sudo dnf install ./kino-*.x86_64.rpm
  ```
  On openSUSE use `sudo zypper install ./kino-*.x86_64.rpm`. Enable [RPM Fusion](https://rpmfusion.org/) or use the Flatpak for HEVC/H.265 codecs on Fedora.
- **Arch Linux / EndeavourOS / CachyOS:**
  ```sh
  cd packaging/arch && makepkg -si
  ```
- **Portable (`AppImage` — bundles `libmpv`):**
  ```sh
  chmod +x Kino_*.AppImage && ./Kino_*.AppImage
  ```
- **Tarball:** extract `kino-*-linux-x86_64.tar.gz` and run `kino`. Requires system `libmpv`; override with `KINO_LIBMPV_PATH=/path/to/libmpv.so.2`.

### Android (Android 7.0+ / API 24+)

- Download `Kino_*_android-arm64.apk` from the [GitHub Releases](https://github.com/MuhammadFarhanz/kino/releases) page and install it on your Android device.

## Build from Source

Desktop requirements:

- [Node.js](https://nodejs.org/) 18+
- [Rust](https://www.rust-lang.org/) 1.77.2+ and [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/)
- **Linux:** `libmpv` (`libmpv2` on Debian/Ubuntu/openSUSE, `mpv-libs` on Fedora, `mpv` on Arch) and X11 / XWayland
- **macOS:** `libmpv` via `brew install mpv`, `mpv.app`, `IINA.app`, or `KINO_LIBMPV_PATH=/path/to/libmpv.2.dylib`
- **Windows:** `libmpv-2.dll` — run `pwsh scripts/fetch-windows-libmpv.ps1 -Arch x86_64` to download it into `src-tauri/`, or set `KINO_LIBMPV_PATH=C:\path\to\libmpv-2.dll`

```sh
npm install
npm run tauri dev
```

Sign in with your server URL (e.g. `http://192.168.1.10:8096`) or M3U playlist URL. For Plex, use an X-Plex-Token or your Plex.tv account.

Build desktop installers locally with:

```sh
npm run tauri build
```

Output is written to `src-tauri/target/release/bundle/`.

To build for Android (requires JDK 17+, Android SDK, Android NDK, and `rustup target add aarch64-linux-android`):

```sh
npm run android:init
npm run android:build
```

## Desktop Shortcuts

| Key | Action |
| --- | --- |
| `/` or `Ctrl/⌘ + K` | Focus search |
| `↑` `↓` `←` `→` | Navigate cards and menus |
| `Enter` | Open or play selected item |
| `Space` / `K` | Play / pause |
| `←` / `→` or `J` / `L` | Seek ±10s |
| `↑` / `↓` | Volume ±5% |
| `0` – `9` | Jump to 0–90% of the timeline |
| `F` | Toggle fullscreen |
| `P` | Toggle mini player |
| `M` | Mute |
| `S` | Skip intro/recap or play Up Next |
| `N` | Next episode |
| `C` / `A` | Subtitle / audio track menu |
| `B` / `V` | Cycle subtitles / audio track |
| `Z` / `X` (`Shift + Z` resets) | Subtitle delay −/+ 0.1s |
| `[` / `]` (`Backspace` resets) | Playback speed |
| `,` / `.` | Step one frame back / forward |
| `H` | Switch to the native Lua HUD |
| `I` | Show stream and engine telemetry |
| `R` / `Shift + R` | Move subtitles down / up |
| `Esc` | Close menu, leave info, or stop playback |

## Tests

```sh
npm run test:all
```
