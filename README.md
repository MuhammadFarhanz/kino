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

### Android

Download `Kino_*_android-arm64.apk` and open it on your Android device. If asked, allow installing apps from this source. Requires Android 7 or newer.

## First time using Kino

1. Open Kino.
2. Choose your server type: Jellyfin, Emby, Plex, or M3U.
3. Enter your server address and sign in with your account.
   - For Plex, you can sign in with your Plex.tv account or paste a Plex token.
   - For M3U, paste the playlist link.
4. Pick a profile (if you have more than one) and start watching.

## Need help?

- Make sure your device is on the same network as your media server.
- If Kino cannot connect, check that your server address is correct and that the server is running.
- Still stuck? Open an issue on the [GitHub Issues page](https://github.com/MuhammadFarhanz/kino/issues).
