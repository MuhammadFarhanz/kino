# Kino

Kino lets you watch your own movies, shows, and live TV from your media server on your computer or Android device.

It works with **Jellyfin**, **Emby**, **Plex**, and **M3U playlists**.

![Kino Home](screenshots/kino-home-full-2026-12-20T21-52-00.png)

## What you can do

- Browse your movies and shows in one place
- Continue watching right where you left off
- Add your own subtitles
- Skip intros and recaps automatically
- Save separate profiles for everyone in the house
- Discover movies, TV shows, and anime, track a Wanted list, and optionally connect your own self-hosted qBittorrent and Torznab / Prowlarr / RSS indexers
- Make Kino look the way you like with themes and different layouts

## Download and install

Go to the [Releases page](https://github.com/MuhammadFarhanz/kino/releases) and download the file for your device.

### Windows

1. Download `Kino_*_x64-setup.exe` and open it. Follow the steps to finish installing.
2. If you use a Windows PC with an ARM chip, download `Kino_*_arm64-setup.exe` instead.
3. Prefer not to install anything? Download `Kino_*_x64-portable.zip`, extract it, and open `Kino.exe`.

### Mac

- **Newer Macs (Apple Silicon):** download `Kino_*_aarch64.dmg`.
- **Intel Macs:** download `Kino_*_x86_64.dmg`.

Open the downloaded file, then drag **Kino** into your Applications folder.

### Linux

- **Easiest — Flatpak:** download `Kino-*-x86_64.flatpak`, then run:
  ```sh
  flatpak install --user ./Kino-*-x86_64.flatpak
  flatpak run dev.freebuff.kino
  ```
- **Debian, Ubuntu, Mint, Pop!_OS:** download the `.deb` file and open it, or run:
  ```sh
  sudo apt install ./kino_*_amd64.deb
  ```
- **Fedora:** download the `.rpm` file and open it, or run:
  ```sh
  sudo dnf install ./kino-*.x86_64.rpm
  ```
- **Any Linux distro — AppImage:** download the `.AppImage` file, make it executable in its properties, then double-click it.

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
