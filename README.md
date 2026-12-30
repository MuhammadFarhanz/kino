# Kino

Kino lets you watch your own movies, shows, and live TV from your media server on your computer or Android device.

It works with **Jellyfin**, **Emby**, **Plex**, and **M3U playlists**.

[![Windows](https://img.shields.io/badge/Windows-Download-0078D6?style=for-the-badge)](https://github.com/MuhammadFarhanz/kino/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Download-111111?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/MuhammadFarhanz/kino/releases/latest)
[![Linux](https://img.shields.io/badge/Linux-Download-FCC624?style=for-the-badge&logo=linux&logoColor=black)](https://github.com/MuhammadFarhanz/kino/releases/latest)
[![Android](https://img.shields.io/badge/Android-Download-3DDC84?style=for-the-badge&logo=android&logoColor=white)](https://github.com/MuhammadFarhanz/kino/releases/latest)

[![Latest release](https://img.shields.io/github/v/release/MuhammadFarhanz/kino?style=flat-square&logo=github&label=release)](https://github.com/MuhammadFarhanz/kino/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/MuhammadFarhanz/kino/total?style=flat-square&logo=github&label=downloads)](https://github.com/MuhammadFarhanz/kino/releases)
[![License](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

![Kino Home](screenshots/kino-home-full-2026-12-20T21-52-00.png)

## Install

Grab the file for your device from [Releases](https://github.com/MuhammadFarhanz/kino/releases/latest):

- **Windows:** `Kino_*_x64-setup.exe` (or `arm64` for ARM)
- **macOS:** `Kino_*_aarch64.dmg` (Apple Silicon) or `Kino_*_x86_64.dmg` (Intel)
- **Linux:** `.AppImage`, `.deb`, `.rpm`, or `.flatpak`
- **Android:** `Kino_*_android-arm64.apk`

Kino updates itself automatically in place on Windows, macOS, Linux (AppImage, deb, rpm), and Android. On Android, just confirm the system install prompt. Flatpak builds update manually. Installs from v1.1.0 or older need a one-time manual update (uninstall the old Android APK first).

Prefer one command?

```sh
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/MuhammadFarhanz/kino/main/scripts/install.sh | sh
```

```powershell
# Windows
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/MuhammadFarhanz/kino/main/scripts/install.ps1 | iex"
```

Checksums are in `SHA256SUMS.txt` on the release page. Builds aren’t signed yet, so Windows or macOS may show a warning.

## What you can do

- Browse your movies and shows in one place
- Continue watching right where you left off
- Add your own subtitles
- Skip intros and recaps automatically
- Save separate profiles for everyone in the house
- Discover movies, TV shows, and anime, track a Wanted list, and optionally connect your own self-hosted qBittorrent and Torznab / Prowlarr / RSS indexers
- Make Kino look the way you like with themes and different layouts

## Build from source

Requires **Node.js 20+**, **Rust**, **libmpv**, and the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm install
npm run tauri dev
```

Run tests:

```sh
npm run test:all
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for full development details.

## License & Disclaimer

Kino is released under the [MIT License](LICENSE).

Kino is a media client and does not host, provide, or bundle any media, streams, or third-party indexers. Users are solely responsible for the content and services they connect to and for complying with applicable laws.
