import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';

// The frontend can also run in a plain browser (`npm run dev`). Guard Tauri
// calls so the UI still works there, just without native playback/cache.
export const isTauri =
  typeof window !== 'undefined' &&
  ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);

export const isAndroid =
  typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');

export const isIOS =
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/i.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

export const isMobile = isAndroid || isIOS;

export function hasCoarsePointer() {
  if (typeof window === 'undefined') return false;
  if (isMobile) return true;
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

export function getAndroidBridge() {
  if (typeof window === 'undefined') return null;
  const bridge = window.KinoAndroid;
  return bridge && typeof bridge.setImmersive === 'function' ? bridge : null;
}

// On mobile (Android/iOS) or plain browser preview, use the built-in HTML5 +
// HLS.js touch cinema player instead of desktop libmpv.
export const useWebPlayer = !isTauri || isMobile;

export async function invoke(command, args) {
  if (!isTauri) {
    throw new Error('This action is only available in the app.');
  }
  return tauriInvoke(command, args);
}

export async function listen(event, handler) {
  if (!isTauri) return () => {};
  return tauriListen(event, handler);
}
