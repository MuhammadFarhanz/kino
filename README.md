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

### Windows

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/MuhammadFarhanz/kino/main/scripts/install.ps1 | iex"
```

Or download the installer from [Releases](https://github.com/MuhammadFarhanz/kino/releases/latest): `Kino_*_x64-setup.exe` for Intel/AMD, `Kino_*_arm64-setup.exe` for ARM, or a portable ZIP.

Windows builds are not code-signed yet, so SmartScreen may ask you to confirm.

### macOS

```sh
brew install --cask MuhammadFarhanz/kino/kino
```

Or download the Apple Silicon or Intel DMG from [Releases](https://github.com/MuhammadFarhanz/kino/releases/latest).

macOS builds are not notarized yet. If Gatekeeper blocks the app, right-click it and choose **Open**.

### Linux

```sh
curl -fsSL https://raw.githubusercontent.com/MuhammadFarhanz/kino/main/scripts/install.sh | sh
```

The installer uses Flatpak if it's available, otherwise installs with apt, dnf, or zypper, and falls back to a user AppImage.

Prefer a manual file? All packages are on [Releases](https://github.com/MuhammadFarhanz/kino/releases/latest): `.flatpak`, `.deb`, `.rpm`, `.AppImage`, and `.tar.gz`.

### Android

Download `Kino_*_android-arm64.apk` from [Releases](https://github.com/MuhammadFarhanz/kino/releases/latest) and install it on your device (Android 7.0+).

## Verify downloads

Every release includes `SHA256SUMS.txt`. After downloading a file:

```sh
# Linux
sha256sum -c SHA256SUMS.txt

# macOS
shasum -a 256 -c SHA256SUMS.txt
```

On Windows, compare the file hash using `Get-FileHash <file> -Algorithm SHA256` or `certutil -hashfile <file> SHA256`.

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
