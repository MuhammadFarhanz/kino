import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';

// The frontend can also run in a plain browser (`npm run dev`). Guard Tauri
// calls so the UI still works there, just without native playback/cache.
export const isTauri =
  typeof window !== 'undefined' &&
  ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);

export async function invoke(command, args) {
  if (!isTauri) {
    throw new Error('This action is only available in the desktop app.');
  }
  return tauriInvoke(command, args);
}

export async function listen(event, handler) {
  if (!isTauri) return () => {};
  return tauriListen(event, handler);
}
