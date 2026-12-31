import { invoke, isTauri, isAndroid, isIOS, listen } from './tauri.js';
import { notify } from './state.svelte.js';

const DISMISS_KEY = 'kino.updateDismissedVersion';
const RELEASES_LATEST_URL = 'https://github.com/MuhammadFarhanz/kino/releases/latest';

function readDismissedVersion() {
  try {
    return localStorage.getItem(DISMISS_KEY) || '';
  } catch {
    return '';
  }
}

function clearDismissedVersion() {
  updates.dismissedVersion = '';
  try {
    localStorage.removeItem(DISMISS_KEY);
  } catch {
    /* ignore storage errors */
  }
}

function releaseTagUrl(version) {
  const clean = String(version || '').trim().replace(/^v/, '');
  return clean
    ? `https://github.com/MuhammadFarhanz/kino/releases/tag/v${clean}`
    : RELEASES_LATEST_URL;
}

export const updates = $state({
  status: 'idle', // idle | checking | available | downloading | installing | ready | up-to-date | unsupported | error
  currentVersion: '',
  version: '',
  notes: '',
  url: '',
  releaseUrl: RELEASES_LATEST_URL,
  canAutoInstall: true,
  sha256: '',
  downloadedPath: '',
  progress: null,
  error: '',
  dismissedVersion: readDismissedVersion()
});

let desktopUpdate = null;
let started = false;
let progressUnlisten = null;

function cleanError(err) {
  return String(err?.message ?? err ?? 'Unknown error');
}

function isUnsupportedTarget(message) {
  return /TargetsNotFound|TargetNotFound|UnsupportedOs|UnsupportedArch|fallback|not supported|unsupported/i.test(
    message
  );
}

async function releaseDesktopHandle() {
  const prev = desktopUpdate;
  desktopUpdate = null;
  if (prev && typeof prev.close === 'function') {
    await prev.close().catch(() => {});
  }
}

export async function openReleasePage(url = updates.releaseUrl || RELEASES_LATEST_URL) {
  const target = url || RELEASES_LATEST_URL;
  if (isTauri && !isAndroid && !isIOS) {
    try {
      await invoke('open_external_url', { url: target });
      return;
    } catch {
      /* fall back to browser open */
    }
  }
  try {
    window.open(target, '_blank', 'noopener,noreferrer');
  } catch {
    notify(`Open ${target} to download the update.`, 'info');
  }
}

export async function initUpdates() {
  if (!isTauri || started) return;
  started = true;
  try {
    updates.currentVersion = await invoke('get_app_version');
  } catch {
    /* version label is optional */
  }
  setTimeout(() => {
    checkForUpdates({ silent: true });
  }, 2500);
}

export async function checkForUpdates({ silent = false } = {}) {
  if (!isTauri) {
    if (!silent) notify('Updates are available in the installed app.', 'info');
    return;
  }
  if (['checking', 'downloading', 'installing'].includes(updates.status)) return;

  updates.status = 'checking';
  updates.error = '';
  updates.progress = null;

  try {
    if (isAndroid) {
      const info = await invoke('android_update_check');
      if (info) {
        updates.version = String(info.version || '').replace(/^v/, '');
        updates.notes = info.notes || '';
        updates.url = info.url || '';
        updates.releaseUrl = releaseTagUrl(updates.version);
        updates.canAutoInstall = true;
        updates.sha256 = info.sha256 || '';
        updates.downloadedPath = '';
        updates.status = 'available';
        if (!silent) {
          clearDismissedVersion();
          notify(`Kino ${updates.version} is available`, 'info');
        }
      } else {
        updates.status = 'up-to-date';
        if (!silent) notify('Kino is up to date', 'success');
      }
      return;
    }

    if (isIOS) {
      updates.status = 'unsupported';
      updates.canAutoInstall = false;
      if (!silent) notify('Updates are handled by the App Store.', 'info');
      return;
    }

    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check({ timeout: 30000 });
    await releaseDesktopHandle();
    if (update) {
      desktopUpdate = update;
      updates.version = String(update.version || '').replace(/^v/, '');
      updates.notes = update.body || '';
      updates.url = '';
      updates.releaseUrl = releaseTagUrl(updates.version);
      updates.canAutoInstall = true;
      updates.sha256 = '';
      updates.downloadedPath = '';
      updates.status = 'available';
      if (!silent) {
        clearDismissedVersion();
        notify(`Kino ${updates.version} is available`, 'info');
      }
    } else {
      updates.status = 'up-to-date';
      if (!silent) notify('Kino is up to date', 'success');
    }
  } catch (err) {
    const message = cleanError(err);
    await releaseDesktopHandle();

    // If the Tauri updater rejects this install target (e.g. Flatpak, portable tarball,
    // or local dev build), fall back to checking latest.json directly so the user still
    // gets a working update button that opens the release page.
    if (!isAndroid && !isIOS && isUnsupportedTarget(message)) {
      try {
        const fallback = await invoke('desktop_update_check_fallback');
        if (fallback) {
          updates.version = String(fallback.version || '').replace(/^v/, '');
          updates.notes = fallback.notes || '';
          updates.releaseUrl = fallback.release_url || releaseTagUrl(updates.version);
          updates.canAutoInstall = false;
          updates.status = 'available';
          updates.error = '';
          if (!silent) {
            clearDismissedVersion();
            notify(`Kino ${updates.version} is available`, 'info');
          }
          return;
        }
        updates.status = 'up-to-date';
        updates.error = '';
        if (!silent) notify('Kino is up to date', 'success');
        return;
      } catch {
        updates.status = 'unsupported';
        updates.canAutoInstall = false;
        updates.releaseUrl = RELEASES_LATEST_URL;
        updates.error = '';
        if (!silent) notify('Automatic updates are not available for this install.', 'info');
        return;
      }
    }

    updates.error = message;
    updates.status = silent ? 'idle' : 'error';
    if (!silent) notify(`Could not check for updates: ${message}`, 'error');
  }
}

export async function installUpdate() {
  if (updates.status === 'downloading' || updates.status === 'installing') return;

  if (isAndroid) {
    await installAndroidUpdate();
    return;
  }

  if (isIOS) {
    notify('Updates are handled by the App Store.', 'info');
    return;
  }

  if (!updates.canAutoInstall) {
    await openReleasePage(updates.releaseUrl);
    return;
  }

  if (!desktopUpdate) {
    await checkForUpdates({ silent: true });
    if (!updates.canAutoInstall && updates.status === 'available') {
      await openReleasePage(updates.releaseUrl);
      return;
    }
    if (!desktopUpdate) {
      if (updates.status === 'up-to-date') {
        notify('Kino is already up to date.', 'info');
      } else {
        updates.status = 'available';
        updates.error = updates.error || 'Could not prepare the update. Try downloading from GitHub.';
        notify(updates.error, 'error');
      }
      return;
    }
  }

  updates.status = 'downloading';
  updates.progress = null;
  updates.error = '';
  let total = 0;
  let downloaded = 0;

  try {
    await desktopUpdate.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        total = event.data?.contentLength || 0;
        updates.progress = total > 0 ? 0 : null;
      } else if (event.event === 'Progress') {
        downloaded += event.data?.chunkLength || 0;
        if (total > 0) {
          updates.progress = Math.min(99, Math.round((downloaded / total) * 100));
        }
      } else if (event.event === 'Finished') {
        updates.progress = 100;
        updates.status = 'installing';
      }
    });
    await releaseDesktopHandle();
    updates.progress = 100;
    updates.status = 'ready';
    notify('Update installed. Restart Kino to finish.', 'success');
  } catch (err) {
    await releaseDesktopHandle();
    updates.status = 'available';
    updates.error = cleanError(err);
    updates.progress = null;
    notify(`Could not install update: ${updates.error}`, 'error');
  }
}

async function installAndroidUpdate() {
  const bridge = typeof window !== 'undefined' ? window.KinoAndroid : null;
  if (!bridge || typeof bridge.installApk !== 'function') {
    await openReleasePage(updates.releaseUrl);
    return;
  }

  if (!updates.downloadedPath && (!updates.url || !updates.sha256)) {
    await checkForUpdates({ silent: true });
    if (!updates.url || !updates.sha256) {
      updateError('Could not fetch the Android update package.');
      return;
    }
  }

  if (!updates.downloadedPath) {
    updates.status = 'downloading';
    updates.progress = null;
    updates.error = '';
    try {
      progressUnlisten?.();
      progressUnlisten = await listen('android-update-progress', (event) => {
        const payload = event.payload || {};
        if (payload.total) {
          updates.progress = Math.min(99, Math.round((payload.downloaded / payload.total) * 100));
        } else {
          updates.progress = null;
        }
      });
      updates.downloadedPath = await invoke('android_update_download', {
        url: updates.url,
        sha256: updates.sha256,
        version: updates.version
      });
      updates.progress = 100;
    } catch (err) {
      updates.status = 'available';
      updates.error = cleanError(err);
      updates.progress = null;
      notify(`Could not download update: ${updates.error}`, 'error');
      return;
    } finally {
      progressUnlisten?.();
      progressUnlisten = null;
    }
  }

  updates.status = 'installing';
  try {
    const result = bridge.installApk(updates.downloadedPath);
    if (result === 'permission') {
      updates.status = 'ready';
      notify('Allow installs from Kino, then confirm the update.', 'info');
    } else if (result === 'started') {
      updates.status = 'ready';
      notify('Confirm the update in the Android installer prompt.', 'info');
    } else if (result === 'missing') {
      updates.downloadedPath = '';
      updates.status = 'available';
      updateError('The downloaded update file is missing. Tap Update to try again.');
    } else {
      throw new Error(result || 'Could not start the Android installer.');
    }
  } catch (err) {
    updates.status = 'available';
    updateError(cleanError(err));
  }
}

function updateError(message) {
  updates.error = message;
  notify(`Could not install update: ${message}`, 'error');
}

export async function restartApp() {
  if (!isTauri) return;
  try {
    await invoke('stop_playback').catch(() => {});
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  } catch (err) {
    notify(`Could not restart Kino: ${cleanError(err)}`, 'error');
  }
}

export function dismissUpdate() {
  updates.dismissedVersion = updates.version;
  try {
    if (updates.version) localStorage.setItem(DISMISS_KEY, updates.version);
  } catch {
    /* ignore storage errors */
  }
}
