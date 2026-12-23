import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  patchAndroidManifest,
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

describe('configure-android', () => {
  it('patches AndroidManifest.xml with cleartext traffic, network security config, and configChanges', () => {
    const patched = patchAndroidManifest(SAMPLE_MANIFEST);
    assert.match(patched, /android\.permission\.INTERNET/);
    assert.match(patched, /android\.permission\.ACCESS_NETWORK_STATE/);
    assert.match(patched, /android:usesCleartextTraffic="true"/);
    assert.match(patched, /android:networkSecurityConfig="@xml\/network_security_config"/);
    assert.match(patched, /smallestScreenSize/);
    assert.match(patched, /uiMode/);

    // Idempotent on second run.
    assert.equal(patchAndroidManifest(patched), patched);
  });

  it('writes network_security_config.xml and patches manifest in a generated android folder', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-android-test-'));
    try {
      const mainDir = path.join(tmp, 'app', 'src', 'main');
      fs.mkdirSync(mainDir, { recursive: true });
      fs.writeFileSync(path.join(mainDir, 'AndroidManifest.xml'), SAMPLE_MANIFEST, 'utf8');

      const { manifestPath, netSecPath } = configureAndroidProject(tmp);
      assert.equal(fs.readFileSync(netSecPath, 'utf8'), NETWORK_SECURITY_CONFIG_XML);
      const manifest = fs.readFileSync(manifestPath, 'utf8');
      assert.match(manifest, /android:usesCleartextTraffic="true"/);
      assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
