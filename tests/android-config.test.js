import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  patchAndroidManifest,
  patchMainActivity,
  configureAndroidProject,
  NETWORK_SECURITY_CONFIG_XML
} from '../scripts/configure-android.mjs';

const SAMPLE_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <application
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale">
        </activity>
    </application>
</manifest>
`;

const SAMPLE_MAIN_ACTIVITY = `package dev.freebuff.kino

class MainActivity : TauriActivity()
`;

describe('configure-android', () => {
  it('patches AndroidManifest.xml with cleartext traffic, network security config, configChanges, and resizeableActivity', () => {
    const patched = patchAndroidManifest(SAMPLE_MANIFEST);
    assert.match(patched, /android\.permission\.INTERNET/);
    assert.match(patched, /android\.permission\.ACCESS_NETWORK_STATE/);
    assert.match(patched, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
    assert.match(patched, /android:name="\.InstallResultReceiver"/);
    assert.match(patched, /android:usesCleartextTraffic="true"/);
    assert.match(patched, /android:networkSecurityConfig="@xml\/network_security_config"/);
    assert.match(patched, /android:resizeableActivity="true"/);
    assert.match(patched, /smallestScreenSize/);
    assert.match(patched, /uiMode/);

    // Idempotent on second run.
    assert.equal(patchAndroidManifest(patched), patched);
  });

  it('patches MainActivity.kt with KinoAndroid bridge for immersive mode, orientation, volume, and brightness', () => {
    const patched = patchMainActivity(SAMPLE_MAIN_ACTIVITY);
    assert.match(patched, /^package dev\.freebuff\.kino/m);
    assert.match(patched, /class MainActivity : TauriActivity\(\)/);
    assert.match(patched, /addJavascriptInterface\(KinoAndroidBridge\(\), "KinoAndroid"\)/);
    assert.match(patched, /setPlayerFullscreen/);
    assert.match(patched, /setImmersive/);
    assert.match(patched, /setOrientation/);
    assert.match(patched, /SCREEN_ORIENTATION_SENSOR_LANDSCAPE/);
    assert.match(patched, /FLAG_KEEP_SCREEN_ON/);
    assert.match(patched, /AudioManager\.STREAM_MUSIC/);
    assert.match(patched, /mediaPlaybackRequiresUserGesture = false/);
    assert.match(patched, /fun installApk\(path: String\): String/);
    assert.match(patched, /PackageInstaller\.SessionParams/);
    assert.match(patched, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
    assert.match(patched, /ViewCompat\.setOnApplyWindowInsetsListener/);
    assert.match(patched, /WindowInsetsCompat\.Type\.systemBars\(\)/);
    assert.match(patched, /WindowInsetsCompat\.Type\.displayCutout\(\)/);
    assert.match(patched, /OnBackPressedCallback/);
    assert.match(patched, /__kinoHandleBack/);

    // Idempotent on second run.
    assert.equal(patchMainActivity(patched), patched);
  });

  it('writes network_security_config.xml and patches manifest + MainActivity in a generated android folder', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-android-test-'));
    try {
      const mainDir = path.join(tmp, 'app', 'src', 'main');
      const javaDir = path.join(mainDir, 'java', 'dev', 'freebuff', 'kino');
      fs.mkdirSync(javaDir, { recursive: true });
      fs.writeFileSync(path.join(mainDir, 'AndroidManifest.xml'), SAMPLE_MANIFEST, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'MainActivity.kt'), SAMPLE_MAIN_ACTIVITY, 'utf8');

      const iconsDir = path.join(tmp, 'icons-src');
      fs.mkdirSync(path.join(iconsDir, 'mipmap-xxxhdpi'), { recursive: true });
      fs.mkdirSync(path.join(iconsDir, 'mipmap-anydpi-v26'), { recursive: true });
      fs.writeFileSync(path.join(iconsDir, 'mipmap-xxxhdpi', 'ic_launcher.png'), 'kino-icon');
      fs.writeFileSync(
        path.join(iconsDir, 'mipmap-anydpi-v26', 'ic_launcher.xml'),
        '<adaptive-icon />'
      );

      const { manifestPath, netSecPath, mainActivityPath, receiverPath, iconsCopied } =
        configureAndroidProject(tmp, { iconsDir });
      assert.equal(iconsCopied, 2);
      assert.equal(
        fs.readFileSync(path.join(mainDir, 'res', 'mipmap-xxxhdpi', 'ic_launcher.png'), 'utf8'),
        'kino-icon'
      );
      assert.equal(
        fs.readFileSync(path.join(mainDir, 'res', 'mipmap-anydpi-v26', 'ic_launcher_round.xml'), 'utf8'),
        '<adaptive-icon />'
      );
      assert.equal(fs.readFileSync(netSecPath, 'utf8'), NETWORK_SECURITY_CONFIG_XML);
      const manifest = fs.readFileSync(manifestPath, 'utf8');
      assert.match(manifest, /android:usesCleartextTraffic="true"/);
      assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
      assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
      assert.match(manifest, /android:name="\.InstallResultReceiver"/);
      assert.ok(mainActivityPath);
      const activity = fs.readFileSync(mainActivityPath, 'utf8');
      assert.match(activity, /KinoAndroidBridge/);
      assert.ok(receiverPath);
      const receiver = fs.readFileSync(receiverPath, 'utf8');
      assert.match(receiver, /class InstallResultReceiver : BroadcastReceiver\(\)/);
      assert.match(receiver, /PackageInstaller\.STATUS_PENDING_USER_ACTION/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
