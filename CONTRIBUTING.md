# Contributing to Kino

Thanks for your interest in contributing to Kino!

## Prerequisites

- **Node.js** 20+ and **npm**
- **Rust** toolchain (`rustup`)
- **Tauri v2 system dependencies** for your OS (see [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/))
- **libmpv** (for native desktop playback):
  - Debian / Ubuntu: `sudo apt install libmpv-dev`
  - Fedora: `sudo dnf install mpv-libs-devel`
  - Arch: `sudo pacman -S mpv`
  - macOS: `brew install mpv`

## Local development

```sh
npm install
npm run tauri dev
```

To preview only the frontend in a browser (note: direct local-network HTTP/qBittorrent proxying requires Tauri):

```sh
npm run dev
```

## Running tests

Run both the JavaScript and Rust test suites before opening a pull request:

```sh
npm run test:all
npm run build
```

## Pull request guidelines

- Keep pull requests focused on a single bug fix or feature.
- Do not bundle hardcoded third-party tracker domains, proprietary keys, or copyrighted assets.
- Add or update unit tests in `tests/` when changing logic in `src/lib/`.
- Verify `npm run test:all` and `npm run build` pass locally.
