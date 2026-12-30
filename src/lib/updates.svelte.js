import { invoke, isTauri, isAndroid, isIOS, listen } from './tauri.js';
import { notify } from './state.svelte.js';

const DISMISS_KEY = 'kino.updateDismissedVersion';

function readDismissedVersion() {
  try {
    return localStorage.getItem(DISMISS_KEY) || '';
  } catch {
    return '';
  }
}

export const updates = $state({
  status: 'idle', // idle | checking | available | downloading | installing | ready | up-to-date | unsupported | error
  currentVersion: '',
  version: '',
  notes: '',
  url: '',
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
  return /target|platform|fallback|not supported|unsupported/i.test(message);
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
        updates.sha256 = info.sha256 || '';
        updates.downloadedPath = '';
        updates.status = 'available';
      } else {
        updates.status = 'up-to-date';
        if (!silent) notify('Kino is up to date', 'success');
      }
      return;
    }

    if (isIOS) {
      updates.status = 'unsupported';
      if (!silent) notify('Updates are handled by the App Store.', 'info');
      return;
    }

    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check({ timeout: 30000 });
    if (update) {
      desktopUpdate = update;
      updates.version = update.version;
      updates.notes = update.body || '';
      updates.url = '';
      updates.sha256 = '';
      updates.downloadedPath = '';
      updates.status = 'available';
    } else {
      desktopUpdate = null;
      updates.status = 'up-to-date';
      if (!silent) notify('Kino is up to date', 'success');
    }
  } catch (err) {
    const message = cleanError(err);
    if (isUnsupportedTarget(message)) {
      updates.status = 'unsupported';
      updates.error = '';
      if (!silent) notify('Automatic updates are not available for this install.', 'info');
      return;
    }
    desktopUpdate = null;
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

  if (!desktopUpdate) {
    await checkForUpdates();
    if (!desktopUpdate) return;
  }

  updates.status = 'downloading';
  updates.progress = 0;
  updates.error = '';
  let total = 0;
  let downloaded = 0;

  try {
    await desktopUpdate.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        total = event.data?.contentLength || 0;
        updates.progress = 0;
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
    updates.progress = 100;
    updates.status = 'ready';
    notify('Update installed. Restart Kino to finish.', 'success');
  } catch (err) {
    updates.status = 'available';
    updates.error = cleanError(err);
    updates.progress = null;
    notify(`Could not install update: ${updates.error}`, 'error');
  }
}

async function installAndroidUpdate() {
  const bridge = typeof window !== 'undefined' ? window.KinoAndroid : null;
  if (!bridge || typeof bridge.installApk !== 'function') {
    notify('The Android update installer is unavailable.', 'error');
    return;
  }

  if (!updates.downloadedPath) {
    updates.status = 'downloading';
    updates.progress = 0;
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
