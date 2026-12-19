# Kino

A fast, cinema-style desktop client for Jellyfin built with Tauri, Svelte, and libmpv.

> Independent client — not affiliated with the Jellyfin project.

## Features

- **Direct play & hardware decoding** via embedded `libmpv` (no external player window)
- **Subtitles** — native `libass` rendering for ASS/SSA/SRT plus Stremio-compatible subtitle plugins
- **Browse & discover** — featured banner, Continue Watching, Next Up, filters, search (`Ctrl/⌘ + K`), and My List
- **Desktop integration** — mini player (`P`), Linux MPRIS media controls, live WebSocket sync, and SQLite caching

## Requirements

- [Node.js](https://nodejs.org/) 18+
- [Rust](https://www.rust-lang.org/) 1.77.2+ and [Tauri v2 system prerequisites](https://v2.tauri.app/start/prerequisites/)
- **Linux:** `libmpv2` (e.g. `sudo apt install libmpv2`) and X11 / XWayland

## Getting Started

```sh
npm install
npm run tauri dev
```

Enter your Jellyfin server URL (e.g. `http://192.168.1.10:8096` or `https://media.example.com`) and sign in with your account.

To build an installer:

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
