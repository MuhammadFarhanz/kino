import { invoke, useWebPlayer } from './tauri.js';
import { sendWebPlayerCommand } from './playback.svelte.js';

// A live socket to the Jellyfin server. The app keeps one open for the whole
// session: it gets playback progress from other devices, "Continue Watching"
// changes, and remote-control commands aimed at this device (Play, Pause,
// Seek, Next... from the Jellyfin web UI or another client).

let socket = null;
let reconnectTimer = null;
let pingTimer = null;
let closing = false;
let currentSession = null;
let onMessage = () => {};

function socketUrl(session) {
  const ws = session.server.replace(/^http/i, 'ws');
  if (session.type === 'plex') {
    return `${ws}/:/websockets/notifications?X-Plex-Token=${encodeURIComponent(session.token)}`;
  }
  if (session.type === 'emby') {
    const prefix = typeof session.apiPrefix === 'string' ? session.apiPrefix : '/emby';
    return `${ws}${prefix}/embywebsocket?api_key=${encodeURIComponent(session.token)}&deviceId=${encodeURIComponent(session.deviceId)}`;
  }
  return `${ws}/socket?api_key=${encodeURIComponent(session.token)}&deviceId=${encodeURIComponent(session.deviceId)}`;
}

function schedulePing() {
  stopPing();
  // Jellyfin drops idle sockets after ~60s; keep it warm.
  pingTimer = setInterval(() => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ MessageType: 'KeepAlive' }));
    }
  }, 25000);
}

function stopPing() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

function connect() {
  if (!currentSession || closing || currentSession.type === 'm3u') return;
  try {
    socket = new WebSocket(socketUrl(currentSession));
  } catch {
    scheduleReconnect();
    return;
  }

  const isPlex = currentSession.type === 'plex';

  socket.onopen = () => {
    if (!isPlex) {
      schedulePing();
      // Tell the server we want general + user messages.
      socket?.send(
        JSON.stringify({
          MessageType: 'ActivityLogEntry',
          Data: 'User,Playstate,Session'
        })
      );
    }
  };

  socket.onmessage = (event) => {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!data) return;
    if (isPlex) {
      const container = data.NotificationContainer;
      if (container && (container.type === 'timeline' || container.type === 'playing')) {
        onMessage('UserDataChanged', container);
      }
      return;
    }
    if (!data.MessageType) return;
    onMessage(data.MessageType, parseData(data.Data));
  };

  socket.onclose = () => {
    stopPing();
    socket = null;
    if (!closing) scheduleReconnect();
  };

  socket.onerror = () => {
    try {
      socket?.close();
    } catch {
      /* ignore */
    }
  };
}

function scheduleReconnect() {
  if (reconnectTimer || closing) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, 4000);
}

function parseData(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

/// Start the socket for a session. The handler receives (messageType, data).
export function startSocket(session, handler) {
  stopSocket();
  currentSession = session;
  onMessage = handler || (() => {});
  closing = false;
  connect();
}

export function stopSocket() {
  closing = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  stopPing();
  if (socket) {
    try {
      socket.close();
    } catch {
      /* ignore */
    }
    socket = null;
  }
  currentSession = null;
}

// Send a remote-control command to the running player. The command is an mpv
// command string (e.g. "cycle pause", "seek 30 relative", "quit").
export async function playerCommand(command) {
  if (!command) return;
  if (useWebPlayer) {
    sendWebPlayerCommand(command);
    return;
  }
  try {
    await invoke('player_command', { command });
  } catch {
    /* player not running */
  }
}

// Map a Jellyfin Playstate command to an mpv command string.
export function playstateToCommand(command, seekTicks) {
  switch (command) {
    case 'Stop':
      return 'quit';
    case 'Pause':
      return 'set pause yes';
    case 'Unpause':
    case 'Play':
      return 'set pause no';
    case 'PlayPause':
      return 'cycle pause';
    case 'NextTrack':
      return 'set user-data/jf/next 1';
    case 'PreviousTrack':
      return null;
    case 'Seek': {
      const secs = (Number(seekTicks) || 0) / 10_000_000;
      return `seek ${secs.toFixed(3)} absolute`;
    }
    default:
      return null;
  }
}
