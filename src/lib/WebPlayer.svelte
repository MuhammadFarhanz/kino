<script>
  import { onMount, untrack } from 'svelte';
  import Hls from 'hls.js';
  import {
    player,
    currentSession,
    onWebProgress,
    onWebNextRequested,
    onWebClosed,
    registerWebPlayerHandlers
  } from './playback.svelte.js';
  import { ui, notify } from './state.svelte.js';
  import { searchSubtitles } from './subtitles.js';
  import { fetchSubtitleAsVttBlobUrl } from './srt.js';
  import Icon from './Icon.svelte';

  const SPEEDS = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
  const VIDEO_MODES = [
    { id: 'fit', label: 'Fit', objectFit: 'contain' },
    { id: 'fill', label: 'Fill', objectFit: 'cover' },
    { id: 'stretch', label: 'Stretch', objectFit: 'fill' }
  ];
  const HIDE_DELAY_MS = 3500;
  const PROGRESS_INTERVAL_MS = 10_000;

  let containerEl = $state(null);
  let videoEl = $state(null);
  let seekBarEl = $state(null);

  let hls = null;
  let wakeLock = null;
  let startedPlayback = false;
  let lastProgressAt = 0;
  let blobUrls = [];

  // Playback state
  let pos = $state(0);
  let dur = $state(0);
  let paused = $state(false);
  let buffering = $state(true);
  let ready = $state(false);
  let muted = $state(false);
  let speed = $state(1.0);
  let bufferedEnd = $state(0);
  let fullscreen = $state(false);
  let videoMode = $state('fit');
  let showRemaining = $state(false);
  let errorMsg = $state('');
  let needsTapToPlay = $state(false);

  // Tracks
  let subTracks = $state([]); // [{ id, url, title, lang, isDefault, blobUrl }]
  let activeSubId = $state('off');
  let activeSubBlobUrl = $state('');
  let audioTracks = $state([]); // [{ id, name, lang }]
  let activeAudioId = $state(-1);

  // HUD & menus
  let hudVisible = $state(true);
  let menu = $state(null); // 'sub' | 'subadd' | 'audio' | 'speed' | 'display' | null
  let toastText = $state('');
  let seekIndicator = $state(null); // { side: 'left' | 'right', delta: number }
  let dismissedNext = $state(false);
  let dismissedSkipKeys = $state(new Set());
  let autoSkippedKeys = new Set();

  // Scrubbing
  let scrubbing = $state(false);
  let scrubFrac = $state(0);

  // Subtitle plugin search
  let subSearching = $state(false);
  let subSearchError = $state('');
  let subSearchResults = $state([]);

  let hideTimer = null;
  let toastTimer = null;
  let seekIndicatorTimer = null;
  let lastTapTime = 0;
  let lastTapSide = '';
  let singleTapTimer = null;

  const cfg = $derived(player.web);
  const currentFit = $derived(
    VIDEO_MODES.find((m) => m.id === videoMode)?.objectFit ?? 'contain'
  );
  const effectivePos = $derived(scrubbing && dur > 0 ? scrubFrac * dur : pos);
  const progressPct = $derived(
    dur > 0 ? Math.max(0, Math.min(100, (effectivePos / dur) * 100)) : 0
  );
  const bufferedPct = $derived(
    dur > 0 ? Math.max(progressPct, Math.min(100, (bufferedEnd / dur) * 100)) : 0
  );

  const subScaleCss = $derived(`${Math.round((cfg?.subtitleScale ?? 1) * 100)}%`);
  const subBgCss = $derived.by(() => {
    const bg = cfg?.subtitleBackground ?? 'shadow';
    if (bg === 'box') return 'rgba(0, 0, 0, 0.78)';
    if (bg === 'none') return 'transparent';
    return 'rgba(0, 0, 0, 0.45)';
  });

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function showToast(text) {
    toastText = text;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastText = '';
    }, 1500);
  }

  function resetHideTimer() {
    if (hideTimer) clearTimeout(hideTimer);
    if (!paused && !menu && !scrubbing && hudVisible) {
      hideTimer = setTimeout(() => {
        if (!paused && !menu && !scrubbing) {
          hudVisible = false;
        }
      }, HIDE_DELAY_MS);
    }
  }

  function revealHud() {
    hudVisible = true;
    resetHideTimer();
  }

  function clearBlobUrls() {
    for (const u of blobUrls) {
      try {
        URL.revokeObjectURL(u);
      } catch {
        /* ignore */
      }
    }
    blobUrls = [];
  }

  function destroyHls() {
    if (hls) {
      try {
        hls.destroy();
      } catch {
        /* ignore */
      }
      hls = null;
    }
  }

  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => {
          wakeLock = null;
        });
      }
    } catch {
      /* optional on older WebViews */
    }
  }

  async function releaseWakeLock() {
    if (wakeLock) {
      try {
        await wakeLock.release();
      } catch {
        /* ignore */
      }
      wakeLock = null;
    }
  }

  function isHlsUrl(url) {
    if (!url) return false;
    return /\.m3u8(?:[?#]|$)/i.test(url) || /\/hls\//i.test(url) || /master\.m3u8/i.test(url);
  }

  function syncMediaSession() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !cfg) return;
    try {
      const artwork = cfg.posterUrl ? [{ src: cfg.posterUrl }] : [];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: cfg.title || 'Kino',
        artist: cfg.subtitle || 'Kino',
        artwork
      });
      navigator.mediaSession.playbackState = paused ? 'paused' : 'playing';
      navigator.mediaSession.setActionHandler('play', () => videoEl?.play().catch(() => {}));
      navigator.mediaSession.setActionHandler('pause', () => videoEl?.pause());
      navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-10));
      navigator.mediaSession.setActionHandler('seekforward', () => seekBy(10));
      navigator.mediaSession.setActionHandler(
        'nexttrack',
        cfg.hasNext ? () => triggerNext() : null
      );
    } catch {
      /* ignore unsupported MediaSession actions */
    }
  }

  function clearMediaSession() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
    } catch {
      /* ignore */
    }
  }

  function togglePlay() {
    if (!videoEl) return;
    needsTapToPlay = false;
    if (videoEl.paused) {
      videoEl.play().catch(() => {
        needsTapToPlay = true;
      });
    } else {
      videoEl.pause();
    }
    revealHud();
  }

  function seekAbsolute(targetSec) {
    if (!videoEl) return;
    const maxDur = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : dur;
    const clamped = Math.max(0, maxDur > 0 ? Math.min(maxDur, targetSec) : targetSec);
    videoEl.currentTime = clamped;
    pos = clamped;
    onWebProgress(clamped, maxDur, videoEl.paused);
  }

  function seekBy(deltaSec) {
    if (!videoEl) return;
    const base = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : pos;
    seekAbsolute(base + deltaSec);
    seekIndicator = { side: deltaSec < 0 ? 'left' : 'right', delta: deltaSec };
    if (seekIndicatorTimer) clearTimeout(seekIndicatorTimer);
    seekIndicatorTimer = setTimeout(() => {
      seekIndicator = null;
    }, 650);
  }

  function setSpeed(next) {
    speed = next;
    if (videoEl) videoEl.playbackRate = next;
    menu = null;
    showToast(`${next}× speed`);
    resetHideTimer();
  }

  function setDisplayMode(id) {
    videoMode = id;
    menu = null;
    const label = VIDEO_MODES.find((m) => m.id === id)?.label ?? id;
    showToast(`Aspect: ${label}`);
    resetHideTimer();
  }

  function selectAudioTrack(id) {
    if (hls && id >= 0) {
      hls.audioTrack = id;
      activeAudioId = id;
      const track = audioTracks.find((t) => t.id === id);
      showToast(track ? `Audio: ${track.name}` : 'Audio updated');
    }
    menu = null;
    resetHideTimer();
  }

  async function selectSubtitle(id) {
    activeSubId = id;
    if (id === 'off') {
      activeSubBlobUrl = '';
      menu = null;
      showToast('Subtitles off');
      resetHideTimer();
      return;
    }
    const track = subTracks.find((t) => t.id === id);
    if (!track) return;
    try {
      if (!track.blobUrl) {
        const blobUrl = await fetchSubtitleAsVttBlobUrl(track.url);
        blobUrls.push(blobUrl);
        track.blobUrl = blobUrl;
      }
      activeSubBlobUrl = track.blobUrl;
      showToast(`Subtitles: ${track.title}`);
    } catch (err) {
      activeSubId = 'off';
      activeSubBlobUrl = '';
      notify(`Could not load subtitle: ${err?.message ?? err}`, 'error');
    }
    menu = null;
    resetHideTimer();
  }

  async function runSubtitlePluginSearch() {
    const s = currentSession();
    const item = cfg?.item;
    if (!s || !item) return;
    menu = 'subadd';
    subSearching = true;
    subSearchError = '';
    subSearchResults = [];
    try {
      const plugins = Array.isArray(ui.prefs.subtitlePlugins) ? ui.prefs.subtitlePlugins : [];
      const found = await searchSubtitles(s, item, plugins);
      subSearchResults = found.results ?? [];
      if (subSearchResults.length === 0) {
        subSearchError = found.errors?.[0] ?? 'No subtitles found.';
      }
    } catch (err) {
      subSearchError = String(err?.message ?? err);
    } finally {
      subSearching = false;
    }
  }

  async function attachPluginSubtitle(result) {
    const id = `plugin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const entry = {
      id,
      url: result.url,
      title: result.title || result.lang || 'Downloaded subtitle',
      lang: result.lang || '',
      isDefault: false,
      blobUrl: ''
    };
    subTracks = [...subTracks, entry];
    await selectSubtitle(id);
  }

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        if (containerEl?.requestFullscreen) {
          await containerEl.requestFullscreen();
        }
        try {
          await screen.orientation?.lock?.('landscape');
        } catch {
          /* orientation lock may not be allowed */
        }
      } else {
        await document.exitFullscreen();
        try {
          screen.orientation?.unlock?.();
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* fullscreen not supported */
    }
    revealHud();
  }

  function triggerNext() {
    const curPos = videoEl?.currentTime ?? pos;
    const curDur = Number.isFinite(videoEl?.duration) ? videoEl.duration : dur;
    onWebNextRequested(curPos, curDur, startedPlayback);
  }

  function closePlayer(wantNext = false) {
    const curPos = videoEl?.currentTime ?? pos;
    const curDur = Number.isFinite(videoEl?.duration) ? videoEl.duration : dur;
    const wasStarted = startedPlayback;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    try {
      screen.orientation?.unlock?.();
    } catch {
      /* ignore */
    }
    destroyHls();
    clearBlobUrls();
    releaseWakeLock();
    clearMediaSession();
    onWebClosed(curPos, curDur, wantNext, wasStarted);
  }

  // Skip intro / recap / outro segments
  const activeSkip = $derived.by(() => {
    const segs = cfg?.segments ?? [];
    const skipIntroMode = ui.prefs.skipIntroMode ?? 'button';
    const skipRecapMode = ui.prefs.skipRecapMode ?? 'button';
    for (const seg of segs) {
      const start = (seg.StartTicks ?? 0) / 10_000_000;
      const end = (seg.EndTicks ?? 0) / 10_000_000;
      if (!(end > start) || !(pos >= start - 0.5 && pos < end - 0.5)) continue;
      const kind = String(seg.Type ?? '').toLowerCase();
      const key = `${cfg?.itemId ?? ''}:${kind}:${Math.round(start)}`;
      if (dismissedSkipKeys.has(key)) continue;

      if (kind === 'recap') {
        if (skipRecapMode === 'off') continue;
        return { kind: 'skip', segmentKind: 'recap', key, label: 'Skip Recap', target: end };
      }
      if (kind === 'intro' || kind === 'opening') {
        if (skipIntroMode === 'off') continue;
        return { kind: 'skip', segmentKind: 'intro', key, label: 'Skip Intro', target: end };
      }
      if (kind === 'commercial') {
        if (skipIntroMode === 'off') continue;
        return { kind: 'skip', segmentKind: 'commercial', key, label: 'Skip Ad', target: end };
      }
      if (kind === 'preview') {
        if (skipIntroMode === 'off') continue;
        return { kind: 'skip', segmentKind: 'preview', key, label: 'Skip Preview', target: end };
      }
      if ((kind === 'outro' || kind === 'credits' || kind === 'ending') && !cfg?.hasNext && dur > 0 && end < dur - 5) {
        if (skipIntroMode === 'off') continue;
        return { kind: 'skip', segmentKind: 'outro', key, label: 'Skip Credits', target: end };
      }
    }
    return null;
  });

  $effect(() => {
    if (!ready || paused || !activeSkip) return;
    const mode =
      activeSkip.segmentKind === 'recap'
        ? (ui.prefs.skipRecapMode ?? 'button')
        : activeSkip.segmentKind === 'intro'
          ? (ui.prefs.skipIntroMode ?? 'button')
          : 'button';
    if (mode !== 'auto') return;
    if (autoSkippedKeys.has(activeSkip.key)) return;
    autoSkippedKeys.add(activeSkip.key);
    seekAbsolute(activeSkip.target + 0.05);
    showToast(activeSkip.segmentKind === 'recap' ? 'Skipped Recap' : 'Skipped Intro');
  });

  const showNextCard = $derived.by(() => {
    if (!ready || !cfg?.hasNext || dismissedNext || !(dur > 0) || pos <= 5) return false;
    for (const seg of cfg?.segments ?? []) {
      const k = String(seg.Type ?? '').toLowerCase();
      const start = (seg.StartTicks ?? 0) / 10_000_000;
      if ((k === 'outro' || k === 'credits' || k === 'ending') && pos >= start - 5) {
        return true;
      }
    }
    return dur - pos <= 60;
  });

  // Tap & double-tap gesture handling on the video surface
  function onSurfacePointerUp(event) {
    if (event.button && event.button !== 0) return;
    if (menu) {
      menu = null;
      resetHideTimer();
      return;
    }

    const rect = containerEl?.getBoundingClientRect();
    const relX = rect && rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
    const side = relX < 0.35 ? 'left' : relX > 0.65 ? 'right' : 'center';
    const now = Date.now();

    if (side !== 'center' && side === lastTapSide && now - lastTapTime < 300) {
      if (singleTapTimer) {
        clearTimeout(singleTapTimer);
        singleTapTimer = null;
      }
      lastTapTime = 0;
      lastTapSide = '';
      seekBy(side === 'left' ? -10 : 10);
      return;
    }

    lastTapTime = now;
    lastTapSide = side;
    if (singleTapTimer) clearTimeout(singleTapTimer);
    singleTapTimer = setTimeout(() => {
      singleTapTimer = null;
      hudVisible = !hudVisible;
      if (hudVisible) resetHideTimer();
    }, 220);
  }

  // Seek bar pointer scrubbing (touch + mouse)
  function fracFromClientX(clientX) {
    if (!seekBarEl) return 0;
    const rect = seekBarEl.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  function onSeekPointerDown(event) {
    event.stopPropagation();
    seekBarEl?.setPointerCapture?.(event.pointerId);
    scrubbing = true;
    scrubFrac = fracFromClientX(event.clientX);
    if (hideTimer) clearTimeout(hideTimer);
  }

  function onSeekPointerMove(event) {
    if (!scrubbing) return;
    event.stopPropagation();
    scrubFrac = fracFromClientX(event.clientX);
  }

  function onSeekPointerUp(event) {
    if (!scrubbing) return;
    event.stopPropagation();
    const frac = fracFromClientX(event.clientX);
    scrubbing = false;
    if (dur > 0) {
      seekAbsolute(frac * dur);
    }
    resetHideTimer();
  }

  function handleRemoteCommand(command) {
    if (!videoEl || !command) return;
    const cmd = String(command).trim();
    if (cmd === 'set pause yes') videoEl.pause();
    else if (cmd === 'set pause no') videoEl.play().catch(() => {});
    else if (cmd === 'cycle pause') togglePlay();
    else if (cmd === 'stop' || cmd === 'quit') closePlayer(false);
    else if (cmd === 'cycle mute') {
      videoEl.muted = !videoEl.muted;
      muted = videoEl.muted;
    } else if (cmd.startsWith('seek ')) {
      const parts = cmd.split(/\s+/);
      const val = Number(parts[1]);
      if (Number.isFinite(val)) {
        if (parts[2] === 'absolute') seekAbsolute(val);
        else seekBy(val);
      }
    } else if (cmd.startsWith('add volume ')) {
      const delta = Number(cmd.slice('add volume '.length));
      if (Number.isFinite(delta)) {
        videoEl.volume = Math.max(0, Math.min(1, videoEl.volume + delta / 100));
      }
    }
  }

  // Load media whenever cfg.url / cfg.itemId changes
  let loadedUrlKey = '';
  $effect(() => {
    const current = cfg;
    const video = videoEl;
    if (!current || !video) return;
    const key = `${current.itemId ?? ''}|${current.url ?? ''}`;
    if (key === loadedUrlKey) return;
    loadedUrlKey = key;

    untrack(() => {
      destroyHls();
      clearBlobUrls();
      startedPlayback = false;
      ready = false;
      buffering = true;
      errorMsg = '';
      needsTapToPlay = false;
      pos = current.startSeconds ?? 0;
      dur = 0;
      bufferedEnd = 0;
      dismissedNext = false;
      dismissedSkipKeys = new Set();
      autoSkippedKeys = new Set();
      audioTracks = [];
      activeAudioId = -1;
      activeSubId = 'off';
      activeSubBlobUrl = '';
      menu = null;
      hudVisible = true;

      // Build subtitle track list
      const initialSubs = (current.subtitles ?? []).map(([url, title, lang, isDefault], i) => ({
        id: `srv-${i}`,
        url,
        title: title || lang || `Subtitle ${i + 1}`,
        lang: lang || '',
        isDefault: Boolean(isDefault),
        blobUrl: ''
      }));
      subTracks = initialSubs;

      // Auto-select preferred or default subtitle
      const prefSub = String(current.subtitleLang ?? '').trim().toLowerCase();
      let autoSub = null;
      if (prefSub && prefSub !== 'off' && prefSub !== 'none') {
        autoSub = initialSubs.find(
          (t) =>
            t.lang.toLowerCase().startsWith(prefSub) ||
            t.title.toLowerCase().includes(prefSub)
        );
      }
      if (!autoSub) {
        autoSub = initialSubs.find((t) => t.isDefault) ?? null;
      }
      if (autoSub) {
        selectSubtitle(autoSub.id);
      }

      const startSec = Number(current.startSeconds) || 0;
      const url = current.url;

      const startPlay = () => {
        video.playbackRate = speed;
        video.play().catch(() => {
          needsTapToPlay = true;
          paused = true;
          buffering = false;
        });
      };

      if (isHlsUrl(url) && Hls.isSupported()) {
        hls = new Hls({
          startPosition: startSec > 0 ? startSec : -1,
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 30
        });
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          startPlay();
        });
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_, data) => {
          const list = (data?.audioTracks ?? []).map((t, idx) => ({
            id: idx,
            name: t.name || t.lang || `Audio ${idx + 1}`,
            lang: t.lang || ''
          }));
          audioTracks = list;
          activeAudioId = hls?.audioTrack ?? 0;
          const prefAudio = String(current.audioLang ?? '').trim().toLowerCase();
          if (prefAudio && list.length > 1) {
            const match = list.find(
              (t) =>
                t.lang.toLowerCase().startsWith(prefAudio) ||
                t.name.toLowerCase().includes(prefAudio)
            );
            if (match && hls) {
              hls.audioTrack = match.id;
              activeAudioId = match.id;
            }
          }
        });
        hls.on(Hls.Events.ERROR, (_, data) => {
          if (!data?.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls?.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls?.recoverMediaError();
          } else {
            errorMsg = `Stream error (${data.details || 'playback failed'}).`;
            buffering = false;
          }
        });
      } else {
        video.src = url;
        video.load();
        if (startSec > 0) {
          const applyStart = () => {
            if (Number.isFinite(video.duration) && startSec < video.duration - 2) {
              video.currentTime = startSec;
            }
          };
          video.addEventListener('loadedmetadata', applyStart, { once: true });
        }
        startPlay();
      }

      requestWakeLock();
      syncMediaSession();
      resetHideTimer();
    });
  });

  onMount(() => {
    const unregister = registerWebPlayerHandlers({
      onCommand: handleRemoteCommand,
      onStop: () => closePlayer(false)
    });

    const onFsChange = () => {
      fullscreen = Boolean(document.fullscreenElement);
    };
    const onKeyDown = (event) => {
      if (!player.web) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (menu) menu = null;
        else closePlayer(false);
      } else if (event.key === ' ' || event.key === 'k') {
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        seekBy(-10);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        seekBy(10);
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        toggleFullscreen();
      } else if (event.key === 'n' || event.key === 'N') {
        if (cfg?.hasNext) {
          event.preventDefault();
          triggerNext();
        }
      }
    };

    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      unregister();
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
      if (hideTimer) clearTimeout(hideTimer);
      if (toastTimer) clearTimeout(toastTimer);
      if (seekIndicatorTimer) clearTimeout(seekIndicatorTimer);
      if (singleTapTimer) clearTimeout(singleTapTimer);
      destroyHls();
      clearBlobUrls();
      releaseWakeLock();
      clearMediaSession();
    };
  });
</script>

{#if cfg}
  <div
    bind:this={containerEl}
    class="kino-web-player fixed inset-0 z-[80] flex items-center justify-center bg-black text-white select-none"
    style="--kino-sub-scale: {subScaleCss}; --kino-sub-bg: {subBgCss};"
    role="region"
    aria-label="Video player"
  >
    <!-- Video Surface -->
    <!-- svelte-ignore a11y_media_has_caption -->
    <video
      bind:this={videoEl}
      class="size-full bg-black"
      style="object-fit: {currentFit};"
      playsinline
      autoplay
      onpointerup={onSurfacePointerUp}
      onloadedmetadata={() => {
        if (!videoEl) return;
        dur = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
        ready = true;
      }}
      oncanplay={() => {
        buffering = false;
        ready = true;
      }}
      onplaying={() => {
        startedPlayback = true;
        paused = false;
        buffering = false;
        needsTapToPlay = false;
        requestWakeLock();
        syncMediaSession();
        resetHideTimer();
      }}
      onpause={() => {
        paused = true;
        hudVisible = true;
        if (hideTimer) clearTimeout(hideTimer);
        releaseWakeLock();
        syncMediaSession();
        onWebProgress(videoEl?.currentTime ?? pos, dur, true);
      }}
      onwaiting={() => {
        buffering = true;
      }}
      ontimeupdate={() => {
        if (!videoEl) return;
        const cur = videoEl.currentTime || 0;
        pos = cur;
        if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
          dur = videoEl.duration;
        }
        if (videoEl.buffered.length > 0) {
          bufferedEnd = videoEl.buffered.end(videoEl.buffered.length - 1);
        }
        const now = Date.now();
        if (now - lastProgressAt >= PROGRESS_INTERVAL_MS) {
          lastProgressAt = now;
          onWebProgress(cur, dur, videoEl.paused);
        }
      }}
      onended={() => {
        const wantNext = Boolean(cfg.hasNext && cfg.autoplayNext);
        closePlayer(wantNext);
      }}
      onerror={() => {
        if (hls) return;
        errorMsg = 'This video format could not be played on this device.';
        buffering = false;
      }}
    >
      {#if activeSubBlobUrl}
        <track kind="subtitles" src={activeSubBlobUrl} default />
      {/if}
    </video>

    <!-- Double-tap seek indicator -->
    {#if seekIndicator}
      <div
        class="pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full bg-black/70 px-4 py-2.5 font-mono text-sm font-semibold text-white backdrop-blur-md {seekIndicator.side ===
        'left'
          ? 'left-10'
          : 'right-10'}"
      >
        {seekIndicator.delta > 0 ? `+${seekIndicator.delta}s` : `${seekIndicator.delta}s`}
      </div>
    {/if}

    <!-- Toast pill -->
    {#if toastText}
      <div
        class="pointer-events-none absolute top-16 left-1/2 z-30 -translate-x-1/2 rounded-full border border-white/15 bg-black/80 px-3.5 py-1.5 text-xs font-medium text-white backdrop-blur-md"
      >
        {toastText}
      </div>
    {/if}

    <!-- Tap to play fallback (if WebView autoplay policy requires a gesture) -->
    {#if needsTapToPlay && !errorMsg}
      <button
        type="button"
        onclick={togglePlay}
        class="absolute z-30 flex items-center gap-2.5 rounded-full border border-white/25 bg-black/80 px-5 py-3 text-sm font-medium text-white shadow-xl backdrop-blur-md active:scale-95"
      >
        <Icon name="play" class="size-5 fill-current" />
        <span>Tap to play</span>
      </button>
    {/if}

    <!-- Error state -->
    {#if errorMsg}
      <div
        class="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/85 px-6 text-center"
      >
        <Icon name="circle-x" class="size-10 text-destructive" />
        <p class="mt-3 max-w-md text-sm text-white/90">{errorMsg}</p>
        <button
          type="button"
          onclick={() => closePlayer(false)}
          class="mt-5 rounded-md border border-white/20 bg-white/10 px-4 py-2 text-xs font-medium text-white active:bg-white/20"
        >
          Back to library
        </button>
      </div>
    {/if}

    <!-- Skip Intro / Recap / Credits floating pill -->
    {#if activeSkip && !errorMsg}
      <div
        class="absolute right-4 z-20 flex items-center gap-1.5 transition-all {hudVisible
          ? 'bottom-28'
          : 'bottom-6'}"
      >
        <button
          type="button"
          onclick={(e) => {
            e.stopPropagation();
            seekAbsolute(activeSkip.target + 0.05);
            showToast(`Skipped ${activeSkip.segmentKind}`);
          }}
          class="flex items-center gap-2 rounded-md border border-white/25 bg-black/85 px-4 py-2 text-xs font-semibold text-white shadow-lg backdrop-blur-md active:scale-95"
        >
          <span>{activeSkip.label}</span>
          <Icon name="skip-forward" class="size-3.5" />
        </button>
        <button
          type="button"
          onclick={(e) => {
            e.stopPropagation();
            const next = new Set(dismissedSkipKeys);
            next.add(activeSkip.key);
            dismissedSkipKeys = next;
          }}
          aria-label="Dismiss skip"
          class="grid size-8 place-items-center rounded-md border border-white/15 bg-black/75 text-white/75 backdrop-blur-md"
        >
          <Icon name="x" class="size-3.5" />
        </button>
      </div>
    {:else if showNextCard && !errorMsg}
      <div
        class="absolute right-4 z-20 flex items-center gap-2 rounded-lg border border-white/20 bg-black/85 p-2.5 shadow-xl backdrop-blur-md transition-all {hudVisible
          ? 'bottom-28'
          : 'bottom-6'}"
      >
        <button
          type="button"
          onclick={(e) => {
            e.stopPropagation();
            triggerNext();
          }}
          class="flex items-center gap-2.5 text-left active:opacity-80"
        >
          <span class="grid size-9 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground">
            <Icon name="skip-forward" class="size-4" />
          </span>
          <span class="min-w-0 pr-1">
            <span class="block font-mono text-[10px] tracking-wider text-white/60 uppercase">
              Up Next
            </span>
            <span class="block max-w-[12rem] truncate text-xs font-semibold text-white">
              {cfg.nextTitle || 'Next Episode'}
            </span>
            {#if cfg.nextSubtitle}
              <span class="block truncate text-[11px] text-white/65">{cfg.nextSubtitle}</span>
            {/if}
          </span>
        </button>
        <button
          type="button"
          onclick={(e) => {
            e.stopPropagation();
            dismissedNext = true;
          }}
          aria-label="Dismiss next episode"
          class="grid size-7 shrink-0 place-items-center rounded-md text-white/65 hover:bg-white/10"
        >
          <Icon name="x" class="size-3.5" />
        </button>
      </div>
    {/if}

    <!-- HUD Controls Overlay -->
    <div
      class="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between transition-opacity duration-200 {hudVisible
        ? 'opacity-100'
        : 'opacity-0'}"
    >
      <!-- Top Bar -->
      <div
        class="flex items-start justify-between gap-3 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-8 {hudVisible
          ? 'pointer-events-auto'
          : 'pointer-events-none'}"
      >
        <div class="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onclick={() => closePlayer(false)}
            aria-label="Close player"
            class="grid size-10 shrink-0 place-items-center rounded-full bg-white/10 text-white active:bg-white/25"
          >
            <Icon name="arrow-left" class="size-5" />
          </button>
          <div class="min-w-0">
            <h2 class="truncate font-sans text-sm font-semibold tracking-normal text-white normal-case sm:text-base">
              {cfg.title}
            </h2>
            {#if cfg.subtitle}
              <p class="truncate text-xs text-white/70">{cfg.subtitle}</p>
            {/if}
          </div>
        </div>

        <div class="flex shrink-0 items-center gap-2">
          {#if cfg.playbackMode}
            <span
              class="hidden rounded-sm border border-white/15 bg-black/50 px-2 py-0.5 font-mono text-[10px] tracking-wider text-white/75 uppercase sm:inline-block"
            >
              {cfg.playbackMode}
            </span>
          {/if}
          <button
            type="button"
            onclick={toggleFullscreen}
            aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            class="grid size-10 place-items-center rounded-full bg-white/10 text-white active:bg-white/25"
          >
            <Icon name={fullscreen ? 'minimize' : 'maximize'} class="size-4" />
          </button>
        </div>
      </div>

      <!-- Center Transport Controls -->
      <div
        class="flex items-center justify-center gap-8 {hudVisible
          ? 'pointer-events-auto'
          : 'pointer-events-none'}"
      >
        <button
          type="button"
          onclick={(e) => {
            e.stopPropagation();
            seekBy(-10);
            resetHideTimer();
          }}
          aria-label="Rewind 10 seconds"
          class="grid size-12 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm active:scale-95"
        >
          <span class="font-mono text-xs font-semibold">-10</span>
        </button>

        <button
          type="button"
          onclick={(e) => {
            e.stopPropagation();
            togglePlay();
          }}
          aria-label={paused ? 'Play' : 'Pause'}
          class="grid size-16 place-items-center rounded-full bg-white/95 text-black shadow-xl active:scale-95"
        >
          {#if buffering && !paused}
            <span
              class="size-6 animate-spin rounded-full border-2 border-black/20 border-t-black"
            ></span>
          {:else if paused}
            <Icon name="play" class="ml-0.5 size-7 fill-current" />
          {:else}
            <Icon name="pause" class="size-7 fill-current" />
          {/if}
        </button>

        <button
          type="button"
          onclick={(e) => {
            e.stopPropagation();
            seekBy(10);
            resetHideTimer();
          }}
          aria-label="Forward 10 seconds"
          class="grid size-12 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm active:scale-95"
        >
          <span class="font-mono text-xs font-semibold">+10</span>
        </button>
      </div>

      <!-- Bottom Scrubber & Action Bar -->
      <div
        class="bg-gradient-to-t from-black/90 via-black/55 to-transparent px-4 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] {hudVisible
          ? 'pointer-events-auto'
          : 'pointer-events-none'}"
      >
        <!-- Seek Bar -->
        <div
          bind:this={seekBarEl}
          class="relative flex h-9 cursor-pointer touch-none items-center"
          onpointerdown={onSeekPointerDown}
          onpointermove={onSeekPointerMove}
          onpointerup={onSeekPointerUp}
          onpointercancel={onSeekPointerUp}
          role="slider"
          tabindex="0"
          aria-label="Seek timeline"
          aria-valuemin="0"
          aria-valuemax={Math.round(dur)}
          aria-valuenow={Math.round(effectivePos)}
        >
          <div class="relative h-1.5 w-full overflow-hidden rounded-full bg-white/25">
            <div
              class="absolute inset-y-0 left-0 bg-white/35"
              style="width: {bufferedPct}%"
            ></div>
            <div
              class="absolute inset-y-0 left-0 bg-primary"
              style="width: {progressPct}%"
            ></div>
          </div>
          <div
            class="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md"
            style="left: {progressPct}%"
          ></div>
        </div>

        <!-- Time & Controls Row -->
        <div class="mt-1 flex items-center justify-between gap-2">
          <button
            type="button"
            onclick={(e) => {
              e.stopPropagation();
              showRemaining = !showRemaining;
              resetHideTimer();
            }}
            class="font-mono text-xs text-white/85 tabular-nums"
          >
            {formatTime(effectivePos)}
            <span class="text-white/45"> / </span>
            {showRemaining && dur > 0 ? `-${formatTime(Math.max(0, dur - effectivePos))}` : formatTime(dur)}
          </button>

          <div class="flex items-center gap-1.5">
            <!-- Subtitles -->
            <button
              type="button"
              onclick={(e) => {
                e.stopPropagation();
                menu = menu === 'sub' ? null : 'sub';
              }}
              aria-label="Subtitles"
              class="inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors {activeSubId !==
              'off'
                ? 'bg-primary/25 text-primary'
                : 'bg-white/10 text-white/90'}"
            >
              <Icon name="captions" class="size-4" />
              <span class="hidden sm:inline">Subtitles</span>
            </button>

            <!-- Audio tracks (when HLS exposes multiple tracks) -->
            {#if audioTracks.length > 1}
              <button
                type="button"
                onclick={(e) => {
                  e.stopPropagation();
                  menu = menu === 'audio' ? null : 'audio';
                }}
                aria-label="Audio tracks"
                class="inline-flex h-9 items-center gap-1.5 rounded-md bg-white/10 px-2.5 text-xs font-medium text-white/90"
              >
                <Icon name="audio" class="size-4" />
                <span class="hidden sm:inline">Audio</span>
              </button>
            {/if}

            <!-- Speed -->
            <button
              type="button"
              onclick={(e) => {
                e.stopPropagation();
                menu = menu === 'speed' ? null : 'speed';
              }}
              aria-label="Playback speed"
              class="inline-flex h-9 items-center rounded-md bg-white/10 px-2.5 font-mono text-xs font-medium text-white/90"
            >
              {speed}×
            </button>

            <!-- Aspect mode -->
            <button
              type="button"
              onclick={(e) => {
                e.stopPropagation();
                menu = menu === 'display' ? null : 'display';
              }}
              aria-label="Video aspect mode"
              class="inline-flex h-9 items-center rounded-md bg-white/10 px-2.5 text-xs font-medium text-white/90"
            >
              {VIDEO_MODES.find((m) => m.id === videoMode)?.label ?? 'Fit'}
            </button>

            <!-- Next Episode -->
            {#if cfg.hasNext}
              <button
                type="button"
                onclick={(e) => {
                  e.stopPropagation();
                  triggerNext();
                }}
                aria-label="Next episode"
                class="inline-flex h-9 items-center gap-1 rounded-md bg-white/15 px-2.5 text-xs font-medium text-white"
              >
                <Icon name="skip-forward" class="size-4" />
                <span class="hidden sm:inline">Next</span>
              </button>
            {/if}
          </div>
        </div>
      </div>
    </div>

    <!-- Bottom-Sheet / Popover Menus -->
    {#if menu}
      <div
        class="absolute right-4 bottom-20 z-30 max-h-[60vh] w-[min(20rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-white/15 bg-zinc-950/95 p-2 shadow-2xl backdrop-blur-lg"
        role="menu"
      >
        {#if menu === 'sub'}
          <div class="flex items-center justify-between px-2 py-1.5">
            <span class="label-silk text-white/60">Subtitles</span>
            {#if (ui.prefs.subtitlePlugins ?? []).some((p) => p.enabled !== false)}
              <button
                type="button"
                onclick={runSubtitlePluginSearch}
                class="rounded-sm bg-white/10 px-2 py-1 text-[11px] font-medium text-primary"
              >
                Search online
              </button>
            {/if}
          </div>
          <button
            type="button"
            onclick={() => selectSubtitle('off')}
            class="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs {activeSubId ===
            'off'
              ? 'bg-white/15 font-semibold text-primary'
              : 'text-white/85 hover:bg-white/10'}"
          >
            <span>Off</span>
            {#if activeSubId === 'off'}
              <Icon name="check" class="size-3.5 text-primary" />
            {/if}
          </button>
          {#each subTracks as track (track.id)}
            <button
              type="button"
              onclick={() => selectSubtitle(track.id)}
              class="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs {activeSubId ===
              track.id
                ? 'bg-white/15 font-semibold text-primary'
                : 'text-white/85 hover:bg-white/10'}"
            >
              <span class="truncate">{track.title}</span>
              {#if activeSubId === track.id}
                <Icon name="check" class="size-3.5 shrink-0 text-primary" />
              {/if}
            </button>
          {/each}
          {#if subTracks.length === 0}
            <p class="px-2.5 py-2 text-xs text-white/50">No subtitle tracks available.</p>
          {/if}
        {:else if menu === 'subadd'}
          <div class="flex items-center justify-between px-2 py-1.5">
            <span class="label-silk text-white/60">Online Subtitles</span>
            <button
              type="button"
              onclick={() => (menu = 'sub')}
              class="text-xs text-white/70"
            >
              Back
            </button>
          </div>
          {#if subSearching}
            <p class="px-2.5 py-4 text-center text-xs text-white/70">Searching plugins…</p>
          {:else if subSearchError}
            <p class="px-2.5 py-3 text-xs text-destructive">{subSearchError}</p>
          {:else}
            {#each subSearchResults as res, idx (res.url || idx)}
              <button
                type="button"
                onclick={() => attachPluginSubtitle(res)}
                class="flex w-full flex-col rounded-md px-2.5 py-2 text-left text-xs text-white/90 hover:bg-white/10"
              >
                <span class="truncate font-medium">{res.title || res.lang || 'Subtitle'}</span>
                {#if res.source || res.lang}
                  <span class="truncate text-[10px] text-white/55">
                    {[res.lang, res.source].filter(Boolean).join(' · ')}
                  </span>
                {/if}
              </button>
            {/each}
          {/if}
        {:else if menu === 'audio'}
          <div class="label-silk px-2 py-1.5 text-white/60">Audio Track</div>
          {#each audioTracks as track (track.id)}
            <button
              type="button"
              onclick={() => selectAudioTrack(track.id)}
              class="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs {activeAudioId ===
              track.id
                ? 'bg-white/15 font-semibold text-primary'
                : 'text-white/85 hover:bg-white/10'}"
            >
              <span class="truncate">{track.name}</span>
              {#if activeAudioId === track.id}
                <Icon name="check" class="size-3.5 text-primary" />
              {/if}
            </button>
          {/each}
        {:else if menu === 'speed'}
          <div class="label-silk px-2 py-1.5 text-white/60">Playback Speed</div>
          {#each SPEEDS as s (s)}
            <button
              type="button"
              onclick={() => setSpeed(s)}
              class="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left font-mono text-xs {speed ===
              s
                ? 'bg-white/15 font-semibold text-primary'
                : 'text-white/85 hover:bg-white/10'}"
            >
              <span>{s}×</span>
              {#if speed === s}
                <Icon name="check" class="size-3.5 text-primary" />
              {/if}
            </button>
          {/each}
        {:else if menu === 'display'}
          <div class="label-silk px-2 py-1.5 text-white/60">Video Aspect</div>
          {#each VIDEO_MODES as mode (mode.id)}
            <button
              type="button"
              onclick={() => setDisplayMode(mode.id)}
              class="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs {videoMode ===
              mode.id
                ? 'bg-white/15 font-semibold text-primary'
                : 'text-white/85 hover:bg-white/10'}"
            >
              <span>{mode.label}</span>
              {#if videoMode === mode.id}
                <Icon name="check" class="size-3.5 text-primary" />
              {/if}
            </button>
          {/each}
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .kino-web-player video::cue {
    font-size: var(--kino-sub-scale, 100%);
    background-color: var(--kino-sub-bg, rgba(0, 0, 0, 0.45));
    color: #ffffff;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  }
</style>
