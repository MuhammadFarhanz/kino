#!/usr/bin/env node
// Idempotently configures the generated Tauri Android project (`src-tauri/gen/android`)
// for self-hosted Jellyfin/Emby/Plex/M3U media streaming:
// - Allows cleartext HTTP (LAN servers like http://192.168.1.10:8096) and user CAs
// - Preserves WebView state across orientation/screen-size changes during video playback
// - Ensures INTERNET and ACCESS_NETWORK_STATE permissions

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NETWORK_SECURITY_CONFIG_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
      <certificates src="user" />
    </trust-anchors>
  </base-config>
</network-security-config>
`;

const REQUIRED_CONFIG_CHANGES =
  'orientation|keyboardHidden|keyboard|screenSize|smallestScreenSize|locale|layoutDirection|fontScale|screenLayout|density|uiMode';

export function patchAndroidManifest(xml) {
  let out = String(xml ?? '');

  // Ensure INTERNET and ACCESS_NETWORK_STATE permissions.
  for (const perm of [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE'
  ]) {
    if (!out.includes(perm)) {
      out = out.replace(
        /(<manifest\b[^>]*>)/,
        `$1\n    <uses-permission android:name="${perm}" />`
      );
    }
  }

  // Ensure cleartext traffic & networkSecurityConfig on <application ...>.
  out = out.replace(/<application\b([^>]*)>/, (match, attrs) => {
    let updated = attrs;
    if (/android:usesCleartextTraffic=/.test(updated)) {
      updated = updated.replace(
        /android:usesCleartextTraffic="[^"]*"/,
        'android:usesCleartextTraffic="true"'
      );
    } else {
      updated += '\n        android:usesCleartextTraffic="true"';
    }
    if (/android:networkSecurityConfig=/.test(updated)) {
      updated = updated.replace(
        /android:networkSecurityConfig="[^"]*"/,
        'android:networkSecurityConfig="@xml/network_security_config"'
      );
    } else {
      updated += '\n        android:networkSecurityConfig="@xml/network_security_config"';
    }
    return `<application${updated}>`;
  });

  // Ensure <activity ...> preserves WebView on rotation / screen changes.
  out = out.replace(/<activity\b([^>]*)>/, (match, attrs) => {
    let updated = attrs;
    if (/android:configChanges=/.test(updated)) {
      updated = updated.replace(
        /android:configChanges="[^"]*"/,
        `android:configChanges="${REQUIRED_CONFIG_CHANGES}"`
      );
    } else {
      updated += `\n            android:configChanges="${REQUIRED_CONFIG_CHANGES}"`;
    }
    return `<activity${updated}>`;
  });

  return out;
}

export function configureAndroidProject(androidRoot) {
  const mainDir = path.join(androidRoot, 'app', 'src', 'main');
  const manifestPath = path.join(mainDir, 'AndroidManifest.xml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `Android project not initialized at ${androidRoot}. Run "npm run android:init" first.`
    );
  }

  const xmlDir = path.join(mainDir, 'res', 'xml');
  fs.mkdirSync(xmlDir, { recursive: true });
  const netSecPath = path.join(xmlDir, 'network_security_config.xml');
  fs.writeFileSync(netSecPath, NETWORK_SECURITY_CONFIG_XML, 'utf8');

  const manifestBefore = fs.readFileSync(manifestPath, 'utf8');
  const manifestAfter = patchAndroidManifest(manifestBefore);
  if (manifestAfter !== manifestBefore) {
    fs.writeFileSync(manifestPath, manifestAfter, 'utf8');
  }

  return { manifestPath, netSecPath };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const androidRoot = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(repoRoot, 'src-tauri', 'gen', 'android');
  const res = configureAndroidProject(androidRoot);
  console.log(`Configured Android project:\n  - ${res.manifestPath}\n  - ${res.netSecPath}`);
}
