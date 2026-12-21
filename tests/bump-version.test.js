import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectBumpFromMessage, nextVersion, updateFiles } from '../scripts/bump-version.mjs';

describe('nextVersion', () => {
  it('increments patch, minor, and major versions', () => {
    assert.equal(nextVersion('0.2.0', 'patch'), '0.2.1');
    assert.equal(nextVersion('0.2.3', 'minor'), '0.3.0');
    assert.equal(nextVersion('0.2.3', 'major'), '1.0.0');
  });

  it('accepts an explicit semver version', () => {
    assert.equal(nextVersion('0.2.0', '1.4.2'), '1.4.2');
  });

  it('throws on invalid bump type or current version', () => {
    assert.throws(() => nextVersion('0.2.0', 'bogus'));
    assert.throws(() => nextVersion('not-a-version', 'patch'));
  });
});

describe('detectBumpFromMessage', () => {
  it('detects bump kind from commit message markers', () => {
    assert.equal(detectBumpFromMessage('Fix video scaling'), 'patch');
    assert.equal(detectBumpFromMessage('Add Wayland HUD [minor]'), 'minor');
    assert.equal(detectBumpFromMessage('Rewrite player [major]'), 'major');
    assert.equal(detectBumpFromMessage('Drop old config\n\nBREAKING CHANGE: new format'), 'major');
  });
});

describe('updateFiles', () => {
  it('updates version across all manifest and packaging files', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kino-bump-'));
    try {
      fs.mkdirSync(path.join(tmp, 'src-tauri'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'src/lib'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'packaging/arch'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'packaging/linux'), { recursive: true });

      fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'kino', version: '0.2.0' }, null, 2));
      fs.writeFileSync(
        path.join(tmp, 'package-lock.json'),
        JSON.stringify({ name: 'kino', version: '0.2.0', packages: { '': { name: 'kino', version: '0.2.0' } } }, null, 2)
      );
      fs.writeFileSync(path.join(tmp, 'src-tauri/tauri.conf.json'), JSON.stringify({ version: '0.2.0' }, null, 2));
      fs.writeFileSync(path.join(tmp, 'src-tauri/Cargo.toml'), '[package]\nname = "kino"\nversion = "0.2.0"\n');
      fs.writeFileSync(path.join(tmp, 'src-tauri/Cargo.lock'), '[[package]]\nname = "kino"\nversion = "0.2.0"\n');
      fs.writeFileSync(path.join(tmp, 'src/lib/api.js'), "export const CLIENT_VERSION = '0.2.0';\n");
      fs.writeFileSync(path.join(tmp, 'packaging/arch/PKGBUILD'), 'pkgname=kino-bin\npkgver=0.2.0\npkgrel=1\n');
      fs.writeFileSync(
        path.join(tmp, 'packaging/linux/dev.freebuff.kino.metainfo.xml'),
        '<component>\n  <releases>\n    <release version="0.2.0" date="2026-12-20" />\n  </releases>\n</component>\n'
      );

      updateFiles(tmp, '0.2.1', '2026-12-21');

      assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).version, '0.2.1');
      const lock = JSON.parse(fs.readFileSync(path.join(tmp, 'package-lock.json'), 'utf8'));
      assert.equal(lock.version, '0.2.1');
      assert.equal(lock.packages[''].version, '0.2.1');
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'src-tauri/tauri.conf.json'), 'utf8')).version, '0.2.1');
      assert.match(fs.readFileSync(path.join(tmp, 'src-tauri/Cargo.toml'), 'utf8'), /version = "0\.2\.1"/);
      assert.match(fs.readFileSync(path.join(tmp, 'src-tauri/Cargo.lock'), 'utf8'), /name = "kino"\nversion = "0\.2\.1"/);
      assert.match(fs.readFileSync(path.join(tmp, 'src/lib/api.js'), 'utf8'), /CLIENT_VERSION = '0\.2\.1'/);
      assert.match(fs.readFileSync(path.join(tmp, 'packaging/arch/PKGBUILD'), 'utf8'), /pkgver=0\.2\.1/);
      const metainfo = fs.readFileSync(path.join(tmp, 'packaging/linux/dev.freebuff.kino.metainfo.xml'), 'utf8');
      assert.match(metainfo, /<release version="0\.2\.1" date="2026-12-21" \/>/);
      assert.match(metainfo, /<release version="0\.2\.0" date="2026-12-20" \/>/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
