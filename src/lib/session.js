import { clearAllProfileStorage } from './profileData.js';

const SESSION_KEY = 'jellyfin.session';
const DEVICE_KEY = 'jellyfin.deviceId';
const PROFILES_KEY = 'kino.profiles';

export const PROFILE_COLORS = [
  { id: 'emerald', bg: 'from-emerald-500 to-teal-700', ring: 'ring-emerald-400' },
  { id: 'red', bg: 'from-red-500 to-rose-700', ring: 'ring-red-400' },
  { id: 'blue', bg: 'from-sky-500 to-blue-700', ring: 'ring-sky-400' },
  { id: 'amber', bg: 'from-amber-400 to-orange-600', ring: 'ring-amber-300' },
  { id: 'purple', bg: 'from-violet-500 to-purple-700', ring: 'ring-violet-400' },
  { id: 'pink', bg: 'from-pink-500 to-fuchsia-700', ring: 'ring-pink-400' }
];

export function profileColorFor(profile, index = 0) {
  const byId = PROFILE_COLORS.find((c) => c.id === profile?.avatarColor);
  if (byId) return byId;
  return PROFILE_COLORS[index % PROFILE_COLORS.length];
}

export function serverKeyOf(session) {
  if (!session) return '';
  return `${session.type || 'jellyfin'}:${session.server}`;
}

export function profileIdOf(session) {
  if (!session) return '';
  const type = session.type || 'jellyfin';
  return session.profileId || `${type}:${session.server}:${session.userId}`;
}

export function getDeviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

export function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

export function loadProfiles() {
  let profiles = [];
  try {
    const raw = localStorage.getItem(PROFILES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) profiles = parsed.filter((p) => p && p.server && p.userId);
  } catch {
    profiles = [];
  }
  // Auto-migrate an existing single session into the profile list.
  const active = loadSession();
  if (active && active.server && active.userId) {
    const activeId = profileIdOf(active);
    if (!profiles.some((p) => profileIdOf(p) === activeId)) {
      profiles = [{ ...active, profileId: activeId, avatarColor: active.avatarColor || 'emerald' }, ...profiles];
      try {
        localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
      } catch {
        /* ignore */
      }
    }
  }
  return profiles;
}

export function loadServerProfiles(session) {
  if (!session) return [];
  const key = serverKeyOf(session);
  return loadProfiles().filter((p) => serverKeyOf(p) === key);
}

export function saveProfiles(profiles) {
  localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
}

export function upsertProfile(session) {
  const id = profileIdOf(session);
  const existing = loadProfiles();
  const prev = existing.find((p) => profileIdOf(p) === id);
  const color =
    session.avatarColor ||
    prev?.avatarColor ||
    PROFILE_COLORS[existing.length % PROFILE_COLORS.length].id;
  const normalized = { ...prev, ...session, profileId: id, avatarColor: color };
  const rest = existing.filter((p) => profileIdOf(p) !== id);
  const next = [normalized, ...rest];
  saveProfiles(next);
  saveSession(normalized);
  return { session: normalized, profiles: next };
}

export function normalizeProfilePin(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length !== 4) throw new Error('Profile PIN must be 4 digits.');
  return digits;
}

export function verifyProfilePin(profile, input) {
  if (!profile?.pin) return true;
  return String(input ?? '').trim() === String(profile.pin);
}

export function createLocalProfile(baseSession, { name, color = 'blue', pin = null }) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) throw new Error('Enter a profile name.');
  const normalizedPin = normalizeProfilePin(pin);
  const id = `local:${serverKeyOf(baseSession)}:${crypto.randomUUID()}`;
  const profile = {
    ...baseSession,
    profileId: id,
    userName: trimmed,
    avatarColor: color,
    avatarUrl: null,
    pin: normalizedPin,
    isLocalProfile: true
  };
  return upsertProfile(profile);
}

export function updateProfile(profileId, patch = {}) {
  const profiles = loadProfiles();
  const idx = profiles.findIndex((p) => profileIdOf(p) === profileId);
  if (idx < 0) return null;

  const current = profiles[idx];
  const next = { ...current };

  if (patch.name !== undefined || patch.userName !== undefined) {
    const trimmed = String(patch.name ?? patch.userName ?? '').trim();
    if (!trimmed) throw new Error('Enter a profile name.');
    next.userName = trimmed;
  }
  if (patch.avatarColor !== undefined || patch.color !== undefined) {
    next.avatarColor = patch.avatarColor ?? patch.color ?? current.avatarColor;
  }
  if (patch.pin !== undefined) {
    next.pin = normalizeProfilePin(patch.pin);
  }

  const updated = [...profiles];
  updated[idx] = next;
  saveProfiles(updated);

  const active = loadSession();
  if (active && profileIdOf(active) === profileId) {
    saveSession(next);
  }
  return { profile: next, profiles: updated };
}

export function switchProfile(profileId) {
  const profiles = loadProfiles();
  const target = profiles.find((p) => profileIdOf(p) === profileId);
  if (!target) return null;
  saveSession(target);
  return target;
}

export function removeProfile(profileId) {
  const profiles = loadProfiles().filter((p) => profileIdOf(p) !== profileId);
  saveProfiles(profiles);
  clearAllProfileStorage(profileId);
  const active = loadSession();
  if (active && profileIdOf(active) === profileId) {
    clearSession();
  }
  return profiles;
}

function isLocalAddress(raw) {
  const authority = raw.split('/')[0];
  let host = authority;
  if (host.startsWith('[')) {
    host = host.slice(1, host.indexOf(']'));
  } else {
    host = host.replace(/:\d+$/, '');
  }
  host = host.toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host === '::1' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home') || host.endsWith('.internal')) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  // Single-label hostnames (e.g. "nas", "jellyfin") are on the local network.
  return !host.includes('.') && !host.includes(':');
}

function defaultScheme(raw) {
  const authority = raw.split('/')[0];
  if (/:8096$/.test(authority) || /:32400$/.test(authority)) return 'http';
  if (/:8920$/.test(authority)) return 'https';
  return isLocalAddress(raw) ? 'http' : 'https';
}

export function serverTypeLabel(type) {
  switch (type) {
    case 'emby':
      return 'Emby';
    case 'plex':
      return 'Plex';
    case 'm3u':
      return 'M3U Playlist';
    default:
      return 'Jellyfin';
  }
}

export function normalizeServerUrl(input, scheme = null) {
  let raw = String(input ?? '').trim();
  // Drop query strings and fragments copied from the browser address bar.
  raw = raw.replace(/[?#].*$/, '');
  raw = raw.replace(/\/+$/, '');
  // People often paste the web UI address (…/web/index.html); the API lives at the root of the install.
  raw = raw.replace(/\/web(?:\/index\.html?)?$/i, '');
  raw = raw.replace(/\/+$/, '');
  if (!raw) throw new Error('Enter the server address.');

  let url;
  if (/^https?:\/\//i.test(raw)) {
    url = raw;
  } else {
    url = `${scheme || defaultScheme(raw)}://${raw}`;
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Enter a valid server address, like http://192.168.1.10:8096.');
  }
  if (!parsed.hostname) {
    throw new Error('Enter a valid server address, like http://192.168.1.10:8096.');
  }
  return url.replace(/\/+$/, '');
}

export function alternateServerUrl(server) {
  if (/^https:\/\//i.test(server)) return server.replace(/^https:/i, 'http:');
  if (/^http:\/\//i.test(server)) return server.replace(/^http:/i, 'https:');
  return server;
}
