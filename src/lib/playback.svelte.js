import { invoke, listen, isTauri, useWebPlayer } from './tauri.js';
import {
  backdropUrl,
  getPlayback,
  getSeriesEpisodes,
  imageUrl,
  reportPlaybackStart,
  reportPlaybackProgress,
  reportPlaybackStopped
} from './api.js';
import {
  ui,
  notify,
  recordProgress,
  savePrefs,
  unhideNextUpSeries,
  resolveSubScale,
  resolveSubPos
} from './state.svelte.js';
import { episodeCode } from './format.js';
import { themeById, paletteString } from './themes.js';
import { searchSubtitles } from './subtitles.js';
import { profileIdOf } from './session.js';
import { localProfileUserData } from './profileData.js';

export const player = $state({
  starting: false,
  embedded: false,
  standalone: false,
  item: null,
  mediaName: '',
  backdrop: null,
  web: null
});

let session = null;
let activePlayback = null;
let transitioningNext = false;
let startSeq = 0;
let closeSeq = 0;
let webPlayerHandlers = null;

export function registerWebPlayerHandlers(handlers) {
  webPlayerHandlers = handlers;
  return () => {
    if (webPlayerHandlers === handlers) {
      webPlayerHandlers = null;
    }
  };
}

export function sendWebPlayerCommand(command) {
  webPlayerHandlers?.onCommand?.(command);
}

export function handleWebPlayerBack() {
  return Boolean(webPlayerHandlers?.onBack?.());
}

export function onWebProgress(posSec, _durSec, isPaused) {
  if (!activePlayback || transitioningNext) return;
  const positionTicks = Math.max(0, Math.floor((posSec ?? 0) * 10_000_000));
  reportPlaybackProgress(session, { ...activePlayback, positionTicks, isPaused });
}

export function onWebNextRequested(posSec = 0, durSec = 0, started = true) {
  const current = activePlayback;
  if (!current || transitioningNext) return;
  transitioningNext = true;
  finalizePlayback(current, posSec, durSec, started);

  const next = current.nextItem;
  if (next) {
    startPlayback(session, next, current.queue, { reuse: true });
  } else {
    transitioningNext = false;
    stopPlayback();
  }
}

export function onWebClosed(posSec = 0, durSec = 0, wantNext = false, started = false) {
  closeSeq++;
  const current = activePlayback;
  activePlayback = null;
  transitioningNext = false;
  player.embedded = false;
  player.standalone = false;
  player.starting = false;
  player.item = null;
  player.backdrop = null;
  player.web = null;
  if (!current) return;

  const { completed } = finalizePlayback(current, posSec, durSec, started);
  const next = current.nextItem;
  if (started && next && (wantNext || (completed && ui.prefs.autoplayNext))) {
    startPlayback(session, next, current.queue);
  } else if (started && completed) {
    notify(`Finished “${current.title}”`, 'success');
  }
}

function segmentParam(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return null;
  return segments
    .map(
      (seg) =>
        `${seg.Type}:${(seg.StartTicks / 10_000_000).toFixed(2)}:${(seg.EndTicks / 10_000_000).toFixed(2)}`
    )
    .join(';');
}

function playbackSubtitle(item) {
  if (!item) return '';
  if (item.Type === 'Episode') {
    const code = episodeCode(item);
    return item.SeriesName ? `${item.SeriesName} · ${code}` : code;
  }
  if (item.SeriesName) return item.SeriesName;
  return item.ProductionYear ? String(item.ProductionYear) : '';
}

function nextEpisodeMeta(nextItem) {
  if (!nextItem) return { title: null, subtitle: null };
  const title = nextItem.Name || 'Next Episode';
  const subtitle =
    nextItem.Type === 'Episode' ? episodeCode(nextItem) : playbackSubtitle(nextItem) || null;
  return { title, subtitle };
}

export function resolveNextInList(list, item) {
  let queue = Array.isArray(list) && list.length > 0 ? list : [item];
  const targetId = String(item?.Id ?? '');
  let index = queue.findIndex((entry) => String(entry?.Id ?? '') === targetId);
  if (index < 0) {
    queue = [item, ...queue];
    index = 0;
  }
  return { queue, nextItem: queue[index + 1] ?? null };
}

function finalizePlayback(current, posSec, durSec, started) {
  if (!current || !started) return { completed: false };
  const positionTicks = Math.max(0, Math.floor((posSec ?? 0) * 10_000_000));
  const completed = durSec > 0 && posSec / durSec >= 0.9;
  recordProgress(current.itemId, {
    positionTicks,
    completed,
    wasPlayed: current.wasPlayed,
    refresh: false
  });
  Promise.resolve(
    reportPlaybackStopped(session, { ...current, positionTicks, completed })
  ).finally(() => {
    ui.refresh++;
  });
  return { completed };
}

async function pushNextMetadata(nextItem) {
  const meta = nextEpisodeMeta(nextItem);
  if (useWebPlayer) {
    if (player.web) {
      player.web = {
        ...player.web,
        hasNext: Boolean(nextItem),
        nextTitle: meta.title,
        nextSubtitle: meta.subtitle
      };
    }
    return;
  }
  try {
    await Promise.all([
      invoke('player_set_user_data', { key: 'next-title', value: meta.title ?? '' }),
      invoke('player_set_user_data', { key: 'next-subtitle', value: meta.subtitle ?? '' }),
      invoke('player_set_user_data', { key: 'has-next', value: nextItem ? '1' : '0' })
    ]);
  } catch {
    /* player closed before queue finished resolving */
  }
}

// Register the native player listeners. Returns a cleanup function.
export async function initPlayback(nextSession) {
  session = nextSession;
  if (!isTauri || useWebPlayer) return () => {
    session = null;
  };

  const offStarted = await listen('player-started', (event) => {
    player.starting = false;
    player.embedded = true;
    player.standalone = event.payload === false;
  });

  const offProgress = await listen('player-progress', (event) => {
    if (!activePlayback || transitioningNext || !Array.isArray(event.payload)) return;
    const [posSec, , isPaused] = event.payload;
    const positionTicks = Math.max(0, Math.floor((posSec ?? 0) * 10_000_000));
    reportPlaybackProgress(session, { ...activePlayback, positionTicks, isPaused });
  });

  // Seamless in-place next-episode transition: keep mpv alive and hot-swap `loadfile`.
  const offNextRequested = await listen('player-next-requested', (event) => {
    const current = activePlayback;
    if (!current || transitioningNext) return;
    transitioningNext = true;
    const [posSec = 0, durSec = 0, started = true] = Array.isArray(event.payload)
      ? event.payload
      : [];
    finalizePlayback(current, posSec, durSec, started);

    const next = current.nextItem;
    if (next) {
      startPlayback(session, next, current.queue, { reuse: true });
    } else {
      transitioningNext = false;
      stopPlayback();
    }
  });

  const offClosed = await listen('player-closed', (event) => {
    closeSeq++;
    const current = activePlayback;
    activePlayback = null;
    transitioningNext = false;
    player.embedded = false;
    player.standalone = false;
    player.starting = false;
    player.item = null;
    player.mediaName = '';
    player.backdrop = null;
    if (!current) return;

    const [posSec = 0, durSec = 0, wantNext = false, started = false] = Array.isArray(
      event.payload
    )
      ? event.payload
      : [];
    const { completed } = finalizePlayback(current, posSec, durSec, started);

    const next = current.nextItem;
    if (started && next && (wantNext || (completed && ui.prefs.autoplayNext))) {
      startPlayback(session, next, current.queue);
    } else if (started && completed) {
      notify(`Finished “${current.title}”`, 'success');
    }
  });

  // The player's subtitle menu asks the app to search the user's plugins.
  const offSubtitleSearch = await listen('subtitle-search', async (event) => {
    const token = typeof event.payload === 'string' ? event.payload : '';
    const item = player.item;
    let payload;
    try {
      if (!item) throw new Error('Nothing is playing.');
      const plugins = Array.isArray(ui.prefs.subtitlePlugins) ? ui.prefs.subtitlePlugins : [];
      const found = await searchSubtitles(session, item, plugins, {
        mediaName: player.mediaName || ''
      });
      if (found.results.length === 0) {
        throw new Error(found.errors?.[0] ?? 'No subtitles found.');
      }
      payload = { token, status: 'done', results: found.results };
    } catch (err) {
      payload = { token, status: 'error', results: [], message: String(err?.message ?? err) };
    }
    try {
      await invoke('player_set_user_data', {
        key: 'sub-results',
        value: JSON.stringify(payload)
      });
    } catch {
      /* the player closed while the search was running */
    }
  });

  // Keep preference in sync when user switches between Svelte HUD and Lua HUD inside the player.
  const offHudMode = await listen('player-hud-mode', (event) => {
    const mode = event.payload === 'lua' ? 'lua' : 'svelte';
    if (ui.prefs.hudMode !== mode) {
      ui.prefs.hudMode = mode;
      savePrefs();
    }
  });

  return () => {
    offStarted?.();
    offProgress?.();
    offNextRequested?.();
    offClosed?.();
    offSubtitleSearch?.();
    offHudMode?.();
    session = null;
  };
}

export async function startPlayback(s, rawItem, queue = null, { reuse = false } = {}) {
  if (!s || !rawItem) return;
  if (player.starting && !reuse) return;

  const my = ++startSeq;
  const item = rawItem;
  unhideNextUpSeries(profileIdOf(s), item.SeriesId || item.Id);
  player.backdrop = backdropUrl(s, item, 1400);
  if (!reuse) {
    player.starting = true;
  }
  player.item = item;

  try {
    let resolvedQueue = Array.isArray(queue) && queue.length > 0 ? queue : null;
    let episodesPromise = null;

    // Kick off full series episode fetch in parallel whenever we don't have a
    // queue yet, or when the current item sits at the end of a partial (single-season)
    // queue so season boundaries still have a Next Episode.
    const needsSeriesQueue =
      item.Type === 'Episode' &&
      Boolean(item.SeriesId) &&
      (!resolvedQueue || !resolveNextInList(resolvedQueue, item).nextItem);
    if (needsSeriesQueue) {
      episodesPromise = getSeriesEpisodes(s, item.SeriesId)
        .then((episodes) => {
          if (Array.isArray(episodes) && episodes.length > 0) {
            resolvedQueue = episodes;
            return episodes;
          }
          return null;
        })
        .catch(() => null);
    }

    const playback = await getPlayback(s, item);
    if (my !== startSeq) return;

    const { queue: list, nextItem } = resolveNextInList(resolvedQueue, item);
    const nextMeta = nextEpisodeMeta(nextItem);
    const rawMediaPath = String(playback.source?.Path || playback.source?.Name || item.Path || '');
    const mediaName = rawMediaPath.split(/[\\/]/).pop() || '';
    player.mediaName = mediaName;
    const savedDelayValue = Number(ui.prefs.subtitleDelays?.[item.Id] ?? 0);
    const subtitleDelay = Number.isFinite(savedDelayValue) ? savedDelayValue : 0;

    const localUserData = s.isLocalProfile ? localProfileUserData(profileIdOf(s), item.Id) : null;
    const savedTicks = s.isLocalProfile
      ? (localUserData?.PlaybackPositionTicks ?? 0)
      : (item.UserData?.PlaybackPositionTicks ?? 0);
    let startSeconds = savedTicks ? savedTicks / 10_000_000 : 0;
    if (item.RunTimeTicks && startSeconds * 10_000_000 > item.RunTimeTicks * 0.97) {
      startSeconds = 0;
    }
    const playbackMode = playback.method === 'ServerTranscode' ? 'Server Transcode' : 'Direct Play';

    const palette = paletteString(themeById(ui.prefs.theme));
    const theme = ui.prefs.theme ?? 'mono';
    const hudMode = ui.prefs.hudMode === 'lua' ? 'lua' : 'svelte';
    const closeMark = closeSeq;
    const poster = imageUrl(s, item, 256, 384) ?? '';

    if (useWebPlayer) {
      player.web = {
        url: playback.url,
        title: item.Name ?? 'Kino',
        subtitle: playbackSubtitle(item) || null,
        backdrop: player.backdrop || null,
        posterUrl: poster,
        playbackMode,
        hasNext: Boolean(nextItem),
        nextTitle: nextMeta.title,
        nextSubtitle: nextMeta.subtitle,
        autoplayNext: Boolean(ui.prefs.autoplayNext),
        reduceMotion: Boolean(ui.prefs.reduceMotion),
        startSeconds,
        subtitles: playback.subtitles ?? [],
        segments: playback.segments ?? [],
        subtitleScale: resolveSubScale(ui.prefs.subSize),
        subtitlePosition: resolveSubPos(ui.prefs.subPosition),
        subtitleBackground: ui.prefs.subBackground ?? 'shadow',
        mediaName,
        audioLang: ui.prefs.preferredAudioLang || null,
        subtitleLang: ui.prefs.preferredSubtitleLang || null,
        itemId: item.Id,
        seriesId: item.SeriesId || null,
        item
      };
      player.starting = false;
      player.embedded = true;
      player.standalone = false;
    } else {
      await invoke('play', {
        url: playback.url,
        title: item.Name ?? 'Kino',
        subtitle: playbackSubtitle(item) || null,
        palette,
        theme,
        backdrop: player.backdrop || null,
        playbackMode,
        hasNext: Boolean(nextItem),
        nextTitle: nextMeta.title,
        nextSubtitle: nextMeta.subtitle,
        autoplayNext: Boolean(ui.prefs.autoplayNext),
        reduceMotion: Boolean(ui.prefs.reduceMotion),
        startSeconds,
        subtitles: playback.subtitles,
        segments: segmentParam(playback.segments),
        subtitleScale: resolveSubScale(ui.prefs.subSize),
        subtitlePosition: resolveSubPos(ui.prefs.subPosition),
        subtitleBackground: ui.prefs.subBackground ?? 'shadow',
        subtitleDelay,
        audioLang: ui.prefs.preferredAudioLang || null,
        subtitleLang: ui.prefs.preferredSubtitleLang || null,
        itemId: item.Id,
        seriesId: item.SeriesId || null,
        posterUrl: poster,
        reuse,
        hudMode
      });
    }

    if (my !== startSeq) {
      invoke('stop_playback').catch(() => {});
      return;
    }
    if (!reuse && closeSeq !== closeMark) return;

    transitioningNext = false;
    activePlayback = {
      item,
      itemId: item.Id,
      mediaSourceId: playback.mediaSourceId,
      playSessionId: playback.playSessionId,
      method: playback.method,
      durationTicks: item.RunTimeTicks ?? 0,
      nextItem,
      queue: list,
      title: item.Name ?? '',
      wasPlayed: s.isLocalProfile
        ? Boolean(localUserData?.Played)
        : Boolean(item.UserData?.Played)
    };

    // If the episode queue finishes after playback started, patch the live player.
    if (episodesPromise && !nextItem) {
      episodesPromise.then((episodes) => {
        if (!episodes || my !== startSeq || !activePlayback || activePlayback.itemId !== item.Id) {
          return;
        }
        const resolved = resolveNextInList(episodes, item);
        activePlayback.queue = resolved.queue;
        activePlayback.nextItem = resolved.nextItem;
        if (resolved.nextItem) {
          pushNextMetadata(resolved.nextItem);
        }
      });
    }

    reportPlaybackStart(s, {
      ...activePlayback,
      positionTicks: Math.floor(startSeconds * 10_000_000)
    });
    if (playback.method === 'ServerTranscode') {
      notify('The server is transcoding this file. It does not direct play.', 'info');
    }
  } catch (err) {
    if (my !== startSeq) return;
    transitioningNext = false;
    if (reuse) {
      invoke('stop_playback').catch(() => {});
    }
    activePlayback = null;
    player.starting = false;
    player.embedded = false;
    player.standalone = false;
    player.item = null;
    player.mediaName = '';
    player.backdrop = null;
    player.web = null;
    notify(`Could not play: ${err?.message ?? err}`, 'error');
  }
}

export async function stopPlayback() {
  if (useWebPlayer) {
    transitioningNext = false;
    startSeq++;
    if (webPlayerHandlers?.onStop && player.web) {
      webPlayerHandlers.onStop();
    } else {
      activePlayback = null;
      player.starting = false;
      player.embedded = false;
      player.standalone = false;
      player.item = null;
      player.mediaName = '';
      player.backdrop = null;
      player.web = null;
    }
    return;
  }
  const wasStarting = player.starting;
  transitioningNext = false;
  startSeq++;
  if (wasStarting) {
    activePlayback = null;
    player.starting = false;
    player.embedded = false;
    player.standalone = false;
    player.item = null;
    player.mediaName = '';
    player.backdrop = null;
  }
  try {
    await invoke('stop_playback');
  } catch (err) {
    notify(`Could not stop the player: ${err?.message ?? err}`, 'error');
  }
  if (!activePlayback) {
    player.starting = false;
    player.embedded = false;
    player.standalone = false;
    player.item = null;
    player.mediaName = '';
    player.backdrop = null;
  }
}

export function currentPlaybackExists() {
  return Boolean(activePlayback || player.starting || player.embedded);
}

export function currentSession() {
  return session;
}
