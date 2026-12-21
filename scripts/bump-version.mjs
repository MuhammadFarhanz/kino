import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export function nextVersion(current, bump = 'patch') {
  if (SEMVER_RE.test(bump)) return bump;
  const match = SEMVER_RE.exec(current);
  if (!match) throw new Error(`Invalid current version: ${current}`);
  let [, major, minor, patch] = match.map(Number);
  switch (bump) {
    case 'patch':
      patch += 1;
      break;
    case 'minor':
      minor += 1;
      patch = 0;
      break;
    case 'major':
      major += 1;
      minor = 0;
      patch = 0;
      break;
    default:
      throw new Error(`Invalid bump type: ${bump}`);
  }
  return `${major}.${minor}.${patch}`;
}

export function detectBumpFromMessage(message = '') {
  if (/\[major\]|BREAKING CHANGE/i.test(message)) return 'major';
  if (/\[minor\]/i.test(message)) return 'minor';
  return 'patch';
}

function replaceOrThrow(content, regex, replacement, label) {
  if (!regex.test(content)) {
    throw new Error(`Could not find version field in ${label}`);
  }
  return content.replace(regex, replacement);
}

export function updateFiles(rootDir, version, date = new Date().toISOString().slice(0, 10)) {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.version = version;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

  const lockPath = path.join(rootDir, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    lock.version = version;
    if (lock.packages && lock.packages['']) {
      lock.packages[''].version = version;
    }
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
  }

  const tauriConfPath = path.join(rootDir, 'src-tauri/tauri.conf.json');
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  tauriConf.version = version;
  fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n');

  const cargoTomlPath = path.join(rootDir, 'src-tauri/Cargo.toml');
  const cargoToml = fs.readFileSync(cargoTomlPath, 'utf8');
  fs.writeFileSync(
    cargoTomlPath,
    replaceOrThrow(
      cargoToml,
      /^version\s*=\s*"[^"]+"/m,
      `version = "${version}"`,
      'src-tauri/Cargo.toml'
    )
  );

  const cargoLockPath = path.join(rootDir, 'src-tauri/Cargo.lock');
  if (fs.existsSync(cargoLockPath)) {
    const cargoLock = fs.readFileSync(cargoLockPath, 'utf8');
    fs.writeFileSync(
      cargoLockPath,
      replaceOrThrow(
        cargoLock,
        /(name\s*=\s*"kino"\r?\nversion\s*=\s*")[^"]+(")/,
        `$1${version}$2`,
        'src-tauri/Cargo.lock'
      )
    );
  }

  const apiPath = path.join(rootDir, 'src/lib/api.js');
  const apiJs = fs.readFileSync(apiPath, 'utf8');
  fs.writeFileSync(
    apiPath,
    replaceOrThrow(
      apiJs,
      /(export const CLIENT_VERSION = ')[^']+(')/,
      `$1${version}$2`,
      'src/lib/api.js'
    )
  );

  const pkgbuildPath = path.join(rootDir, 'packaging/arch/PKGBUILD');
  if (fs.existsSync(pkgbuildPath)) {
    const pkgbuild = fs.readFileSync(pkgbuildPath, 'utf8');
    fs.writeFileSync(
      pkgbuildPath,
      replaceOrThrow(pkgbuild, /^pkgver=.*$/m, `pkgver=${version}`, 'packaging/arch/PKGBUILD')
    );
  }

  const metainfoPath = path.join(rootDir, 'packaging/linux/dev.freebuff.kino.metainfo.xml');
  if (fs.existsSync(metainfoPath)) {
    const metainfo = fs.readFileSync(metainfoPath, 'utf8');
    if (!metainfo.includes(`version="${version}"`)) {
      fs.writeFileSync(
        metainfoPath,
        replaceOrThrow(
          metainfo,
          /(<releases>\r?\n)/,
          `$1    <release version="${version}" date="${date}" />\n`,
          'packaging/linux/dev.freebuff.kino.metainfo.xml'
        )
      );
    }
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const bump = process.argv[2] || 'patch';
  const rootDir = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const version = nextVersion(pkg.version, bump);
  updateFiles(rootDir, version);
  process.stdout.write(`${version}\n`);
}
