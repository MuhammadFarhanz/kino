#!/usr/bin/env node
// Builds the Tauri updater manifest (latest.json) and the Android update
// manifest (android-latest.json) from the downloaded release assets.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

export function buildUpdateManifests({
  assetsDir,
  repo = 'MuhammadFarhanz/kino',
  tag,
  version = tag.replace(/^v/, ''),
  pubDate = new Date().toISOString()
}) {
  const files = fs
    .readdirSync(assetsDir)
    .filter((name) => fs.statSync(path.join(assetsDir, name)).isFile());
  const find = (pattern) => files.find((name) => pattern.test(name));

  const baseUrl = `https://github.com/${repo}/releases/download/${tag}`;
  const assetUrl = (name) => `${baseUrl}/${name}`;
  const signatureOf = (name) => {
    const sigPath = path.join(assetsDir, `${name}.sig`);
    if (!fs.existsSync(sigPath)) {
      throw new Error(`Missing updater signature for ${name}`);
    }
    return fs.readFileSync(sigPath, 'utf8').trim();
  };

  const platforms = {};
  const addPlatform = (key, pattern) => {
    const name = find(pattern);
    if (!name) return null;
    platforms[key] = {
      signature: signatureOf(name),
      url: assetUrl(name)
    };
    return name;
  };

  addPlatform('linux-x86_64-appimage', /^Kino_.*_amd64\.AppImage$/);
  addPlatform('linux-x86_64-deb', /^Kino_.*_amd64\.deb$/);
  addPlatform('linux-x86_64-rpm', /^Kino-.*\.x86_64\.rpm$/);
  addPlatform('windows-x86_64-nsis', /^Kino_.*_x64-setup\.exe$/);
  addPlatform('windows-x86_64-msi', /^Kino_.*_x64.*\.msi$/);
  addPlatform('windows-aarch64-nsis', /^Kino_.*_arm64-setup\.exe$/);
  addPlatform('darwin-aarch64-app', /^Kino_.*_aarch64\.app\.tar\.gz$/);
  addPlatform('darwin-x86_64-app', /^Kino_.*_x86_64\.app\.tar\.gz$/);

  // Generic {os}-{arch} fallbacks so installs without a bundle marker still resolve an update.
  if (platforms['linux-x86_64-appimage']) {
    platforms['linux-x86_64'] = platforms['linux-x86_64-appimage'];
  }
  if (platforms['windows-x86_64-nsis']) {
    platforms['windows-x86_64'] = platforms['windows-x86_64-nsis'];
  }
  if (platforms['windows-aarch64-nsis']) {
    platforms['windows-aarch64'] = platforms['windows-aarch64-nsis'];
  }
  if (platforms['darwin-aarch64-app']) {
    platforms['darwin-aarch64'] = platforms['darwin-aarch64-app'];
  }
  if (platforms['darwin-x86_64-app']) {
    platforms['darwin-x86_64'] = platforms['darwin-x86_64-app'];
  }

  const notes = `Kino ${tag} — release notes: https://github.com/${repo}/releases/tag/${tag}`;
  let latestPath = null;
  if (Object.keys(platforms).length > 0) {
    const latest = {
      version,
      notes,
      pub_date: pubDate,
      platforms
    };
    latestPath = path.join(assetsDir, 'latest.json');
    fs.writeFileSync(latestPath, `${JSON.stringify(latest, null, 2)}\n`, 'utf8');
  }

  let androidPath = null;
  const apkName = find(/^Kino_.*_android-arm64\.apk$/);
  if (apkName) {
    const apkFile = path.join(assetsDir, apkName);
    const androidManifest = {
      version,
      notes,
      pub_date: pubDate,
      url: assetUrl(apkName),
      sha256: sha256File(apkFile),
      size: fs.statSync(apkFile).size
    };
    androidPath = path.join(assetsDir, 'android-latest.json');
    fs.writeFileSync(androidPath, `${JSON.stringify(androidManifest, null, 2)}\n`, 'utf8');
  }

  return {
    latestPath,
    androidPath,
    platforms: Object.keys(platforms),
    androidApk: apkName || null
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const assetsDir = path.resolve(process.argv[2] || 'release-assets');
  const tag = process.argv[3] || process.env.RELEASE_TAG;
  const repo = process.env.REPO || 'MuhammadFarhanz/kino';
  if (!tag) {
    console.error('Usage: generate-update-manifest.mjs <assets-dir> <tag>');
    process.exit(1);
  }
  const result = buildUpdateManifests({ assetsDir, repo, tag });
  console.log(
    `Generated update manifests: ${result.platforms.length} desktop platforms, ` +
      `android=${result.androidApk || 'none'}`
  );
}
