#!/bin/sh
# Install the latest Kino release on Linux or macOS.
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/MuhammadFarhanz/kino/main/scripts/install.sh | sh
#   KINO_VERSION=1.1.0 sh scripts/install.sh

set -eu

REPO="MuhammadFarhanz/kino"
VERSION="${KINO_VERSION:-}"

say() {
  printf '%s\n' "$*"
}

fail() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

need_curl() {
  command -v curl >/dev/null 2>&1 || fail "curl is required"
}

run_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    fail "root privileges are required (install sudo or run as root)"
  fi
}

need_curl

if [ -z "$VERSION" ]; then
  tag=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" |
    sed -n 's/^[[:space:]]*"tag_name":[[:space:]]*"\([^"]*\)".*/\1/p' |
    head -n 1)
  [ -n "$tag" ] || fail "could not find the latest Kino release"
else
  case "$VERSION" in
    v*) tag="$VERSION" ;;
    *) tag="v${VERSION}" ;;
  esac
fi

version="${tag#v}"
base_url="https://github.com/${REPO}/releases/download/${tag}"
tmp_dir=$(mktemp -d 2>/dev/null || mktemp -d -t kino)
mount_dir=""

cleanup() {
  if [ -n "$mount_dir" ]; then
    hdiutil detach -quiet "$mount_dir" >/dev/null 2>&1 || true
  fi
  rm -rf "$tmp_dir"
}
trap cleanup EXIT INT TERM

download() {
  curl -fL --retry 3 --proto '=https' --tlsv1.2 -o "$2" "$1"
}

install_appimage() {
  say "Installing Kino as a user AppImage..."

  data_dir="${XDG_DATA_HOME:-$HOME/.local/share}"
  app_dir="${data_dir}/kino"
  bin_dir="$HOME/.local/bin"
  apps_dir="${data_dir}/applications"
  icon_root="${data_dir}/icons/hicolor"

  mkdir -p "$app_dir" "$bin_dir" "$apps_dir" \
    "$icon_root/32x32/apps" "$icon_root/128x128/apps" "$icon_root/256x256/apps"

  appimage="$app_dir/kino.AppImage"
  download "${base_url}/Kino_${version}_amd64.AppImage" "$appimage"
  chmod +x "$appimage"
  # Launch the AppImage directly so in-place updates write to the real file.
  rm -f "$bin_dir/kino"
  escaped_appimage=$(printf '%s' "$appimage" | sed "s/'/'\\\\''/g")
  {
    printf '%s\n' '#!/bin/sh'
    printf 'exec %s "$@"\n' "'${escaped_appimage}'"
  } > "$bin_dir/kino"
  chmod +x "$bin_dir/kino"

  tarball="${tmp_dir}/kino.tar.gz"
  download "${base_url}/kino-${version}-linux-x86_64.tar.gz" "$tarball"
  tar -xzf "$tarball" -C "$tmp_dir"
  bundle="${tmp_dir}/kino-${version}-linux-x86_64"

  cp "${bundle}/icons/32x32.png" "${icon_root}/32x32/apps/dev.freebuff.kino.png"
  cp "${bundle}/icons/128x128.png" "${icon_root}/128x128/apps/dev.freebuff.kino.png"
  cp "${bundle}/icons/256x256.png" "${icon_root}/256x256/apps/dev.freebuff.kino.png"
  sed \
    -e "s|^Exec=.*|Exec=${bin_dir}/kino|" \
    -e "s|^Icon=.*|Icon=${icon_root}/256x256/apps/dev.freebuff.kino.png|" \
    "${bundle}/dev.freebuff.kino.desktop" \
    > "${apps_dir}/dev.freebuff.kino.desktop"
  chmod 644 "${apps_dir}/dev.freebuff.kino.desktop"

  if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "$icon_root" >/dev/null 2>&1 || true
  fi
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$apps_dir" >/dev/null 2>&1 || true
  fi

  say "Done. Run: ${bin_dir}/kino"
  say "If your desktop does not show Kino, make sure ${bin_dir} is in your PATH."
  say "If the AppImage does not start, install FUSE (libfuse2) for your distro."
}

install_linux_flatpak() {
  say "Installing Kino with Flatpak..."
  flatpak_file="${tmp_dir}/kino.flatpak"
  download "${base_url}/Kino-${version}-x86_64.flatpak" "$flatpak_file"
  flatpak remote-add --user --if-not-exists flathub \
    https://flathub.org/repo/flathub.flatpakrepo >/dev/null 2>&1 || true
  flatpak install --user -y --reinstall "$flatpak_file"
  say "Done. Run: flatpak run dev.freebuff.kino"
}

install_linux_package() {
  if command -v apt-get >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1; then
    say "Installing Kino with apt..."
    deb_file="${tmp_dir}/kino.deb"
    download "${base_url}/Kino_${version}_amd64.deb" "$deb_file"
    run_root apt-get update -qq
    run_root apt-get install -y "$deb_file"
    say "Done. Run: kino"
  elif command -v dnf >/dev/null 2>&1; then
    say "Installing Kino with dnf..."
    rpm_file="${tmp_dir}/kino.rpm"
    download "${base_url}/Kino-${version}-1.x86_64.rpm" "$rpm_file"
    run_root dnf install -y "$rpm_file"
    say "Done. Run: kino"
  elif command -v zypper >/dev/null 2>&1; then
    say "Installing Kino with zypper..."
    rpm_file="${tmp_dir}/kino.rpm"
    download "${base_url}/Kino-${version}-1.x86_64.rpm" "$rpm_file"
    run_root zypper --non-interactive install "$rpm_file"
    say "Done. Run: kino"
  else
    fail "no supported package manager found; use KINO_LINUX_FORMAT=appimage"
  fi
}

install_linux() {
  arch=$(uname -m)
  if [ "$arch" != "x86_64" ]; then
    fail "Linux builds are x86_64 only (found ${arch})"
  fi

  # AppImage updates itself in place without needing root.
  case "${KINO_LINUX_FORMAT:-appimage}" in
    appimage) install_appimage ;;
    flatpak)
      command -v flatpak >/dev/null 2>&1 || fail "flatpak is not installed"
      install_linux_flatpak
      ;;
    package) install_linux_package ;;
    *) fail "unknown KINO_LINUX_FORMAT (use appimage, flatpak, or package)" ;;
  esac
}

install_macos() {
  case "$(uname -m)" in
    arm64) dmg_arch="aarch64" ;;
    x86_64) dmg_arch="x86_64" ;;
    *) fail "unsupported macOS architecture: $(uname -m)" ;;
  esac

  say "Installing Kino from the macOS DMG..."
  dmg="${tmp_dir}/Kino_${version}_${dmg_arch}.dmg"
  download "${base_url}/Kino_${version}_${dmg_arch}.dmg" "$dmg"

  mount_dir="${tmp_dir}/mnt"
  mkdir -p "$mount_dir"
  hdiutil attach -nobrowse -quiet -mountpoint "$mount_dir" "$dmg"

  if [ -w /Applications ]; then
    rm -rf /Applications/Kino.app
    ditto "${mount_dir}/Kino.app" /Applications/Kino.app
  else
    run_root rm -rf /Applications/Kino.app
    run_root ditto "${mount_dir}/Kino.app" /Applications/Kino.app
  fi

  hdiutil detach -quiet "$mount_dir"
  mount_dir=""
  say "Done. Open Kino from Applications."
  say "If macOS blocks the app, right-click Kino and choose Open."
}

case "$(uname -s)" in
  Linux) install_linux ;;
  Darwin) install_macos ;;
  *) fail "this installer supports Linux and macOS; on Windows use scripts/install.ps1" ;;
esac
