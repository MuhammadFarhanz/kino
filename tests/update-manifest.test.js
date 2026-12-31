import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildUpdateManifests } from '../scripts/generate-update-manifest.mjs';

function writeAsset(dir, name, content = name) {
  fs.writeFileSync(path.join(dir, name), content);
}

function writeSignedAsset(dir, name, content = name) {
  writeAsset(dir, name, content);
  writeAsset(dir, `${name}.sig`, `sig-${name}`);
}

describe('generate-update-manifest', () => {
  it('builds desktop and Android manifests from release assets', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-manifest-test-'));
    try {
      const apk = Buffer.from('fake-apk');
      writeSignedAsset(dir, 'Kino_1.2.0_amd64.AppImage');
      writeSignedAsset(dir, 'Kino_1.2.0_amd64.deb');
      writeSignedAsset(dir, 'Kino-1.2.0-1.x86_64.rpm');
      writeSignedAsset(dir, 'Kino_1.2.0_x64-setup.exe');
      writeSignedAsset(dir, 'Kino_1.2.0_x64_en-US.msi');
      writeSignedAsset(dir, 'Kino_1.2.0_arm64-setup.exe');
      writeSignedAsset(dir, 'Kino_1.2.0_aarch64.app.tar.gz');
      writeSignedAsset(dir, 'Kino_1.2.0_x86_64.app.tar.gz');
      writeAsset(dir, 'Kino_1.2.0_android-arm64.apk', apk);

      const result = buildUpdateManifests({
        assetsDir: dir,
        tag: 'v1.2.0',
        pubDate: '2026-12-31T00:00:00Z'
      });

      assert.equal(result.androidApk, 'Kino_1.2.0_android-arm64.apk');
      const latest = JSON.parse(fs.readFileSync(result.latestPath, 'utf8'));
      assert.equal(latest.version, '1.2.0');
      assert.equal(latest.pub_date, '2026-12-31T00:00:00Z');
      assert.deepEqual(Object.keys(latest.platforms).sort(), [
        'darwin-aarch64',
        'darwin-aarch64-app',
        'darwin-x86_64',
        'darwin-x86_64-app',
        'linux-x86_64',
        'linux-x86_64-appimage',
        'linux-x86_64-deb',
        'linux-x86_64-rpm',
        'windows-aarch64',
        'windows-aarch64-nsis',
        'windows-x86_64',
        'windows-x86_64-msi',
        'windows-x86_64-nsis'
      ]);
      assert.match(
        latest.platforms['linux-x86_64-appimage'].url,
        /\/releases\/download\/v1\.2\.0\/Kino_1\.2\.0_amd64\.AppImage$/
      );
      assert.equal(
        latest.platforms['windows-x86_64-nsis'].signature,
        'sig-Kino_1.2.0_x64-setup.exe'
      );

      const android = JSON.parse(fs.readFileSync(result.androidPath, 'utf8'));
      assert.equal(android.version, '1.2.0');
      assert.equal(
        android.url,
        'https://github.com/MuhammadFarhanz/kino/releases/download/v1.2.0/Kino_1.2.0_android-arm64.apk'
      );
      assert.equal(android.sha256, crypto.createHash('sha256').update(apk).digest('hex'));
      assert.equal(android.size, apk.length);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails when a release asset is missing its updater signature', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-manifest-test-'));
    try {
      writeAsset(dir, 'Kino_1.2.0_amd64.AppImage');
      assert.throws(
        () => buildUpdateManifests({ assetsDir: dir, tag: 'v1.2.0' }),
        /Missing updater signature/
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
