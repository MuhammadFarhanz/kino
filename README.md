# Kino

A fast, cinema-style desktop client for Jellyfin built with Tauri, Svelte, and libmpv.

> Independent client — not affiliated with the Jellyfin project.

![Kino Home](screenshots/kino-home-full-2026-12-20T21-52-00.png)

![Kino Detail View](screenshots/kino-detail-2026-12-20T21-53-44.png)

## Features

- **Direct play & hardware decoding** via embedded `libmpv` (no external player window)
- **Subtitles** — native `libass` rendering for ASS/SSA/SRT plus Stremio-compatible subtitle plugins
- **Browse & discover** — featured banner, Continue Watching, Next Up, filters, search (`Ctrl/⌘ + K`), and My List
- **Desktop integration** — mini player (`P`), Linux MPRIS media controls, live WebSocket sync, and SQLite caching

## Install (Linux)

Download the latest release from the [GitHub Releases](https://github.com/MuhammadFarhanz/kino/releases) page:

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

## Building from Source

- [Node.js](https://nodejs.org/) 18+
- [Rust](https://www.rust-lang.org/) 1.77.2+ and [Tauri v2 system prerequisites](https://v2.tauri.app/start/prerequisites/)
- **Linux:** `libmpv` (`libmpv2` on Debian/Ubuntu/openSUSE, `mpv-libs` on Fedora, `mpv` on Arch) and X11 / XWayland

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
