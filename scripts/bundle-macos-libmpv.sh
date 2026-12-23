#!/usr/bin/env bash
# Bundle libmpv and all its non-system dylib dependencies into Kino.app/Contents/Frameworks/
# so macOS users can drag Kino.app into /Applications with zero manual mpv installation.
#
# Usage:
#   ./scripts/bundle-macos-libmpv.sh <path/to/Kino.app> [--libmpv <path/to/libmpv.2.dylib>] [--dmg <output.dmg>]

set -euo pipefail

APP_BUNDLE="${1:-}"
if [ -z "$APP_BUNDLE" ] || [ ! -d "$APP_BUNDLE" ]; then
  echo "Usage: $0 <path/to/Kino.app> [--libmpv <path>] [--dmg <output.dmg>]" >&2
  exit 1
fi
shift

LIBMPV_PATH="${KINO_LIBMPV_PATH:-}"
DMG_OUT=""

while [ $# -gt 0 ]; do
  case "$1" in
    --libmpv)
      LIBMPV_PATH="${2:-}"
      shift 2
      ;;
    --dmg)
      DMG_OUT="${2:-}"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

find_libmpv() {
  if [ -n "$LIBMPV_PATH" ] && [ -f "$LIBMPV_PATH" ]; then
    echo "$LIBMPV_PATH"
    return 0
  fi
  for candidate in \
    /opt/homebrew/lib/libmpv.2.dylib \
    /opt/homebrew/lib/libmpv.dylib \
    /usr/local/lib/libmpv.2.dylib \
    /usr/local/lib/libmpv.dylib \
    /Applications/mpv.app/Contents/MacOS/lib/libmpv.2.dylib \
    /Applications/mpv.app/Contents/MacOS/lib/libmpv.dylib \
    /Applications/IINA.app/Contents/Frameworks/libmpv.2.dylib; do
    if [ -f "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

LIBMPV_SRC="$(find_libmpv || true)"
if [ -z "$LIBMPV_SRC" ] || [ ! -f "$LIBMPV_SRC" ]; then
  echo "Error: libmpv.2.dylib not found. Install mpv (brew install mpv / mpv.app / IINA.app) or pass --libmpv <path>." >&2
  exit 1
fi

FRAMEWORKS_DIR="${APP_BUNDLE}/Contents/Frameworks"
mkdir -p "$FRAMEWORKS_DIR"

LIBMPV_DIR="$(cd "$(dirname "$LIBMPV_SRC")" && pwd)"
echo "Bundling libmpv from ${LIBMPV_SRC} into ${FRAMEWORKS_DIR}"

resolve_dep() {
  local dep="$1"
  local parent_dir="$2"
  case "$dep" in
    /System/*|/usr/lib/*)
      return 1
      ;;
    @loader_path/*)
      local rel="${dep#@loader_path/}"
      for dir in "$parent_dir" "$LIBMPV_DIR"; do
        if [ -f "${dir}/${rel}" ]; then
          echo "${dir}/${rel}"
          return 0
        fi
      done
      ;;
    @executable_path/*)
      local rel="${dep#@executable_path/}"
      for dir in "$parent_dir" "$LIBMPV_DIR" "${LIBMPV_DIR}/.."; do
        if [ -f "${dir}/${rel}" ]; then
          echo "${dir}/${rel}"
          return 0
        fi
      done
      ;;
    @rpath/*)
      local rel="${dep#@rpath/}"
      for dir in "$parent_dir" "$LIBMPV_DIR" /opt/homebrew/lib /usr/local/lib; do
        if [ -f "${dir}/${rel}" ]; then
          echo "${dir}/${rel}"
          return 0
        fi
      done
      ;;
    /*)
      if [ -f "$dep" ]; then
        echo "$dep"
        return 0
      fi
      ;;
  esac
  return 1
}

# Copy a dylib and recursively queue its non-system dependencies.
SEEN_FILE="$(mktemp)"
QUEUE_FILE="$(mktemp)"
trap 'rm -f "$SEEN_FILE" "$QUEUE_FILE"' EXIT

enqueue_lib() {
  local src="$1"
  local dest_name="$2"
  if grep -Fxq "$dest_name" "$SEEN_FILE" 2>/dev/null; then
    return 0
  fi
  echo "$dest_name" >> "$SEEN_FILE"
  local real_src
  real_src="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$src")"
  local dest="${FRAMEWORKS_DIR}/${dest_name}"
  cp -f "$real_src" "$dest"
  chmod u+w "$dest"
  printf '%s\t%s\n' "$dest" "$(dirname "$real_src")" >> "$QUEUE_FILE"
}

enqueue_lib "$LIBMPV_SRC" "libmpv.2.dylib"

line_num=1
while true; do
  entry="$(sed -n "${line_num}p" "$QUEUE_FILE")"
  if [ -z "$entry" ]; then
    break
  fi
  line_num=$((line_num + 1))

  dylib_path="${entry%%	*}"
  orig_dir="${entry#*	}"
  dylib_name="$(basename "$dylib_path")"

  install_name_tool -id "@loader_path/${dylib_name}" "$dylib_path" 2>/dev/null || true

  while IFS= read -r dep; do
    [ -z "$dep" ] && continue
    case "$dep" in
      /System/*|/usr/lib/*) continue ;;
    esac
    dep_name="$(basename "$dep")"
    if [ "$dep_name" = "$dylib_name" ]; then
      continue
    fi
    if resolved="$(resolve_dep "$dep" "$orig_dir")"; then
      enqueue_lib "$resolved" "$dep_name"
      install_name_tool -change "$dep" "@loader_path/${dep_name}" "$dylib_path" 2>/dev/null || true
    else
      echo "Warning: could not resolve dependency '${dep}' referenced by ${dylib_name}" >&2
    fi
  done < <(otool -L "$dylib_path" | tail -n +2 | awk '{print $1}')
done

echo "Bundled $(wc -l < "$SEEN_FILE" | tr -d ' ') dylibs into ${FRAMEWORKS_DIR}"

# Verify every bundled dylib contains the architecture(s) of the app executable.
# This prevents shipping an Intel DMG with an arm64-only libmpv (or vice versa).
APP_EXECUTABLE_NAME="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "${APP_BUNDLE}/Contents/Info.plist" 2>/dev/null || true)"
if [ -z "$APP_EXECUTABLE_NAME" ]; then
  APP_EXECUTABLE_NAME="$(basename "$APP_BUNDLE" .app)"
fi
APP_BINARY="${APP_BUNDLE}/Contents/MacOS/${APP_EXECUTABLE_NAME}"
if [ ! -f "$APP_BINARY" ]; then
  echo "Error: app executable not found at ${APP_BINARY}" >&2
  exit 1
fi
APP_ARCHS="$(lipo -archs "$APP_BINARY")"
for dylib in "$FRAMEWORKS_DIR"/*.dylib; do
  [ -f "$dylib" ] || continue
  DYLIB_ARCHS="$(lipo -archs "$dylib")"
  for arch in $APP_ARCHS; do
    if ! printf '%s\n' "$DYLIB_ARCHS" | tr ' ' '\n' | grep -Fxq "$arch"; then
      echo "Error: $(basename "$dylib") is missing required architecture '${arch}' (app: ${APP_ARCHS}; dylib: ${DYLIB_ARCHS})" >&2
      exit 1
    fi
  done
done
echo "Verified bundled dylibs contain app architecture(s): ${APP_ARCHS}"

# Ad-hoc sign all bundled dylibs and re-sign the app bundle so dyld/macOS accepts them.
SIGN_ID="${APPLE_SIGNING_IDENTITY:--}"
find "$FRAMEWORKS_DIR" -maxdepth 1 -name '*.dylib' -exec codesign --force --sign "$SIGN_ID" {} \;
codesign --force --deep --sign "$SIGN_ID" "$APP_BUNDLE"

if [ -n "$DMG_OUT" ]; then
  STAGE_DIR="$(mktemp -d)"
  cp -R "$APP_BUNDLE" "${STAGE_DIR}/"
  ln -s /Applications "${STAGE_DIR}/Applications"
  rm -f "$DMG_OUT"
  hdiutil create -volname "Kino" -srcfolder "$STAGE_DIR" -ov -format UDZO "$DMG_OUT"
  rm -rf "$STAGE_DIR"
  echo "Created DMG: ${DMG_OUT}"
fi
