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
  import { ui, notify, savePrefs, DEFAULT_SUB_SCALE, DEFAULT_SUB_POS } from './state.svelte.js';
  import { isMobile, hasCoarsePointer, getAndroidBridge } from './tauri.js';
  import {
    searchSubtitles,
    filterSubtitles,
    hasActiveSubtitleFilters,
    normalizeSubtitleFilters,
    normalizeSubLang,
    languageLabel
  } from './subtitles.js';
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
  let isLandscape = $state(false);
  let isTabletDevice = $state(false);
  let videoMode = $state('fit');
  let showRemaining = $state(false);
  let errorMsg = $state('');
  let needsTapToPlay = $state(false);
  let controlsLocked = $state(false);
  let reloadNonce = $state(0);

  // Gesture HUD (brightness / volume)
  let brightness = $state(1); // 0.15..1.0 CSS fallback or native 0.02..1.0
  let nativeBrightnessActive = $state(false);
  let gestureHud = $state(null); // { kind: 'brightness' | 'volume', value: number }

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

  // Subtitle plugin search & advanced filter state
  let subSearching = $state(false);
  let subSearchError = $state('');
  let subSearchResults = $state([]);
  let subSearchLoaded = $state(false);
  let subSearchItemId = '';
  let subQuery = $state('');
  let subShowAll = $state(false);
  let showSubFilters = $state(false);

  const hasEnabledSubPlugins = $derived(
    Array.isArray(ui.prefs.subtitlePlugins) &&
      ui.prefs.subtitlePlugins.some((p) => p && p.enabled !== false && p.baseUrl)
  );
  const subFilterPrefs = $derived(normalizeSubtitleFilters(ui.prefs));
  const subFiltersActive = $derived(hasActiveSubtitleFilters(subFilterPrefs));

  const filteredSubTracks = $derived(
    filterSubtitles(subTracks, subFilterPrefs, {
      activeId: activeSubId,
      preferredLang: cfg?.subtitleLang || ui.prefs.preferredSubtitleLang || '',
      showAll: subShowAll,
      query: subQuery
    })
  );

  const filteredPluginSubs = $derived(
    filterSubtitles(subSearchResults, subFilterPrefs, {
      preferredLang: cfg?.subtitleLang || ui.prefs.preferredSubtitleLang || '',
      showAll: subShowAll,
      query: subQuery
    })
  );

  const totalHiddenSubs = $derived(
    filteredSubTracks.hiddenCount + filteredPluginSubs.hiddenCount
  );

  const availableSubLangs = $derived.by(() => {
    const codes = new Set([
      ...subFilterPrefs.includeLangs,
      ...subFilterPrefs.excludeLangs
    ]);
    for (const t of subTracks) {
      const c = normalizeSubLang(t.lang, t.title);
      if (c) codes.add(c);
    }
    for (const r of subSearchResults) {
      const c = normalizeSubLang(r.lang, r.title || r.label || r.meta);
      if (c) codes.add(c);
    }
    return [...codes]
      .map((code) => ({ code, label: languageLabel(code) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  });

  function updateSubFilterPrefs(patch) {
    const next = normalizeSubtitleFilters({ ...subFilterPrefs, ...patch });
    ui.prefs.subtitleIncludeLangs = next.includeLangs;
    ui.prefs.subtitleExcludeLangs = next.excludeLangs;
    ui.prefs.subtitleExcludeHearingImpaired = next.excludeHI;
    ui.prefs.subtitleExcludeForced = next.excludeForced;
    ui.prefs.subtitleExcludeCommentary = next.excludeCommentary;
    ui.prefs.subtitleIncludeKeywords = next.includeKeywords;
    ui.prefs.subtitleExcludeKeywords = next.excludeKeywords;
    savePrefs();
  }

  function cycleLangFilter(code) {
    const inc = new Set(subFilterPrefs.includeLangs);
    const exc = new Set(subFilterPrefs.excludeLangs);
    if (inc.has(code)) {
      inc.delete(code);
      exc.add(code);
    } else if (exc.has(code)) {
      exc.delete(code);
    } else {
      inc.add(code);
    }
    updateSubFilterPrefs({ includeLangs: [...inc], excludeLangs: [...exc] });
  }

  function resetSubFilters() {
    subQuery = '';
    subShowAll = false;
    updateSubFilterPrefs({
      includeLangs: [],
      excludeLangs: [],
      excludeHI: false,
      excludeForced: false,
      excludeCommentary: false,
      includeKeywords: [],
      excludeKeywords: []
    });
  }

  let hideTimer = null;
  let toastTimer = null;
  let seekIndicatorTimer = null;
  let gestureHudTimer = null;
  let lastTapTime = 0;
  let lastTapSide = '';
  let accumulatedSeek = 0;
  let singleTapTimer = null;

  // Pointer & pinch tracking on video surface
  const activePointers = new Map();
  let gestureState = null; // { pointerId, startX, startY, mode: null | 'brightness' | 'volume', startValue, moved }
  let pinchStartDist = 0;
  let pinchTriggered = false;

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

  let subScale = $state(DEFAULT_SUB_SCALE);
  let subPos = $state(DEFAULT_SUB_POS);

  const subScaleCss = $derived(`${Math.round((subScale ?? DEFAULT_SUB_SCALE) * 100)}%`);
  const subBgCss = $derived.by(() => {
    const bg = cfg?.subtitleBackground ?? 'shadow';
    if (bg === 'box') return 'rgba(0, 0, 0, 0.78)';
    if (bg === 'none') return 'transparent';
    return 'rgba(0, 0, 0, 0.45)';
  });
  const subBottomOffset = $derived.by(() => {
    const p = subPos ?? DEFAULT_SUB_POS;
    return `${Math.max(4, Math.min(40, Math.round(100 - p)))}%`;
  });

  const canRotate = $derived(
    Boolean(getAndroidBridge()) || isMobile || hasCoarsePointer()
  );

  function syncViewportMetrics() {
    if (typeof window === 'undefined') return;
    isLandscape = window.innerWidth > window.innerHeight;
    const bridge = getAndroidBridge();
    if (bridge && typeof bridge.isTablet === 'function') {
      try {
        isTabletDevice = Boolean(bridge.isTablet());
      } catch {
        isTabletDevice = Math.min(window.innerWidth, window.innerHeight) >= 600;
      }
      if (isTabletDevice) {
        try {
          fullscreen = Boolean(bridge.isImmersive?.());
        } catch {
          /* ignore */
        }
      } else {
        fullscreen = isLandscape;
      }
    } else {
      isTabletDevice = Math.min(window.innerWidth, window.innerHeight) >= 600;
      fullscreen = Boolean(document.fullscreenElement);
    }
  }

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

  function showGestureHud(kind, value) {
    gestureHud = { kind, value: Math.max(0, Math.min(1, value)) };
    if (gestureHudTimer) clearTimeout(gestureHudTimer);
    gestureHudTimer = setTimeout(() => {
      gestureHud = null;
    }, 900);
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
    const bridge = getAndroidBridge();
    if (bridge) {
      try {
        bridge.setKeepScreenOn?.(true);
      } catch {
        /* ignore */
      }
    }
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
    const bridge = getAndroidBridge();
    if (bridge) {
      try {
        bridge.setKeepScreenOn?.(false);
      } catch {
        /* ignore */
      }
    }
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

  function syncTextTracks() {
    if (!videoEl?.textTracks) return;
    const p = subPos ?? DEFAULT_SUB_POS;
    const linePos = p <= 70 ? -6 : p <= 80 ? -5 : p <= 88 ? -4 : p <= 94 ? -3 : -2;
    for (let i = 0; i < videoEl.textTracks.length; i++) {
      const track = videoEl.textTracks[i];
      track.mode = activeSubBlobUrl ? 'showing' : 'disabled';
      if (activeSubBlobUrl && track.cues) {
        for (let c = 0; c < track.cues.length; c++) {
          try {
            if ('line' in track.cues[c]) {
              track.cues[c].line = linePos;
            }
          } catch {
            /* read-only cue in some engines */
          }
        }
      }
    }
  }

  function adjustSubScale(delta) {
    const next =
      delta === 0
        ? DEFAULT_SUB_SCALE
        : Math.max(0.3, Math.min(2.5, Math.round(((subScale || DEFAULT_SUB_SCALE) + delta) * 20) / 20));
    subScale = next;
    ui.prefs.subSize = next;
    savePrefs();
    showToast(delta === 0 ? 'Subtitle size reset (60%)' : `Subtitle size ${Math.round(next * 100)}%`);
    resetHideTimer();
  }

  function adjustSubPos(delta) {
    const cur = Number.isFinite(subPos) ? subPos : DEFAULT_SUB_POS;
    const next = delta === 0 ? DEFAULT_SUB_POS : Math.max(0, Math.min(100, Math.round(cur + delta)));
    subPos = next;
    ui.prefs.subPosition = next;
    savePrefs();
    syncTextTracks();
    showToast(delta === 0 ? 'Subtitle position reset (85%)' : `Subtitle position ${next}%`);
    resetHideTimer();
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

  function toggleMute() {
    if (!videoEl) return;
    videoEl.muted = !videoEl.muted;
    muted = videoEl.muted;
    showToast(muted ? 'Muted' : 'Unmuted');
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

  function seekBy(deltaSec, { accumulate = false } = {}) {
    if (!videoEl) return;
    const base = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : pos;
    seekAbsolute(base + deltaSec);
    const side = deltaSec < 0 ? 'left' : 'right';
    if (accumulate && seekIndicator && seekIndicator.side === side) {
      accumulatedSeek += deltaSec;
    } else {
      accumulatedSeek = deltaSec;
    }
    seekIndicator = { side, delta: accumulatedSeek };
    if (seekIndicatorTimer) clearTimeout(seekIndicatorTimer);
    seekIndicatorTimer = setTimeout(() => {
      seekIndicator = null;
      accumulatedSeek = 0;
    }, 700);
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
    } else if (videoEl?.audioTracks && id >= 0) {
      for (let i = 0; i < videoEl.audioTracks.length; i++) {
        videoEl.audioTracks[i].enabled = i === id;
      }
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
      syncTextTracks();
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
      requestAnimationFrame(() => syncTextTracks());
      showToast(`Subtitles: ${track.title}`);
    } catch (err) {
      activeSubId = 'off';
      activeSubBlobUrl = '';
      notify(`Could not load subtitle: ${err?.message ?? err}`, 'error');
    }
    menu = null;
    resetHideTimer();
  }

  async function runSubtitlePluginSearch({ force = false } = {}) {
    const s = currentSession();
    const item = cfg?.item;
    if (!s || !item) return;
    const itemId = String(cfg?.itemId ?? item.Id ?? '');
    if (!force && subSearching && subSearchItemId === itemId) return;
    subSearchItemId = itemId;
    subSearching = true;
    subSearchError = '';
    if (force) subSearchResults = [];
    try {
      const plugins = Array.isArray(ui.prefs.subtitlePlugins) ? ui.prefs.subtitlePlugins : [];
      const found = await searchSubtitles(s, item, plugins, {
        mediaName: cfg?.mediaName || ''
      });
      if (subSearchItemId !== itemId) return;
      subSearchResults = found.results ?? [];
      subSearchLoaded = true;
      if (subSearchResults.length === 0) {
        subSearchError = found.errors?.[0] ?? 'No plugin subtitles found.';
      }
    } catch (err) {
      if (subSearchItemId !== itemId) return;
      subSearchError = String(err?.message ?? err);
      subSearchLoaded = true;
    } finally {
      if (subSearchItemId === itemId) {
        subSearching = false;
      }
    }
  }

  async function attachPluginSubtitle(result) {
    const existing = subTracks.find((t) => t.url === result.url);
    if (existing) {
      await selectSubtitle(existing.id);
      return;
    }
    const id = `plugin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const entry = {
      id,
      url: result.url,
      title: result.title || result.label || result.lang || 'Downloaded subtitle',
      lang: result.lang || '',
      isDefault: false,
      blobUrl: ''
    };
    subTracks = [...subTracks, entry];
    await selectSubtitle(id);
  }

  async function toggleOrientation() {
    const bridge = getAndroidBridge();
    const target = isLandscape ? 'portrait' : 'landscape';
    if (bridge) {
      try {
        bridge.setImmersive?.(true);
        bridge.setOrientation?.(target);
        if (!isTabletDevice) fullscreen = target === 'landscape';
        showToast(target === 'landscape' ? 'Landscape' : 'Portrait');
        revealHud();
        return;
      } catch {
        /* fallback below */
      }
    }
    try {
      await screen.orientation?.lock?.(target);
      showToast(target === 'landscape' ? 'Landscape' : 'Portrait');
    } catch {
      showToast('Rotate your device to switch orientation');
    }
    revealHud();
  }

  async function toggleFullscreen() {
    const bridge = getAndroidBridge();
    // Native Tauri Android bridge: WRY's WebChromeClient cancels HTML5 requestFullscreen,
    // so drive Android immersive bars + sensor-landscape directly through MainActivity.
    if (bridge) {
      try {
        if (isTabletDevice) {
          const nextImmersive = !fullscreen;
          bridge.setImmersive?.(nextImmersive);
          fullscreen = nextImmersive;
          showToast(nextImmersive ? 'Fullscreen' : 'Show system bars');
        } else {
          const enterLandscape = !isLandscape;
          if (enterLandscape) {
            bridge.setPlayerFullscreen?.(true, 'landscape');
            fullscreen = true;
            showToast('Landscape fullscreen');
          } else {
            bridge.setImmersive?.(true);
            bridge.setOrientation?.('portrait');
            fullscreen = false;
            showToast('Portrait');
          }
        }
        revealHud();
        return;
      } catch {
        /* fallback to web APIs */
      }
    }

    // Standard web Fullscreen API + iOS Safari native video fullscreen fallback.
    try {
      if (!document.fullscreenElement) {
        if (containerEl?.requestFullscreen) {
          await containerEl.requestFullscreen();
          try {
            await screen.orientation?.lock?.('landscape');
          } catch {
            /* orientation lock may not be allowed */
          }
        } else if (typeof videoEl?.webkitEnterFullscreen === 'function') {
          videoEl.webkitEnterFullscreen();
        } else {
          // If fullscreen API isn't supported (e.g. embedded fullscreen WebView without bridge),
          // cycle Fit <-> Fill so the button still gives an immediate cinema zoom toggle.
          setDisplayMode(videoMode === 'fit' ? 'fill' : 'fit');
          return;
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
      setDisplayMode(videoMode === 'fit' ? 'fill' : 'fit');
      return;
    }
    revealHud();
  }

  function toggleLock() {
    controlsLocked = !controlsLocked;
    menu = null;
    hudVisible = true;
    showToast(controlsLocked ? 'Controls locked' : 'Controls unlocked');
    resetHideTimer();
  }

  function retryPlayback() {
    errorMsg = '';
    buffering = true;
    loadedUrlKey = '';
    reloadNonce += 1;
  }

  function triggerNext() {
    const curPos = videoEl?.currentTime ?? pos;
    const curDur = Number.isFinite(videoEl?.duration) ? videoEl.duration : dur;
    onWebNextRequested(curPos, curDur, startedPlayback);
  }

  function exitNativePlayerMode() {
    const bridge = getAndroidBridge();
    if (bridge) {
      try {
        bridge.setPlayerFullscreen?.(false, 'auto');
        bridge.setBrightness?.(-1);
      } catch {
        /* ignore */
      }
    }
    nativeBrightnessActive = false;
    brightness = 1;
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
    if (!wantNext) {
      exitNativePlayerMode();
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

  // Touch & pointer gesture handling on video surface:
  // - Single tap: toggle HUD
  // - Double tap left/right: seek -10s / +10s (accumulates rapid taps)
  // - Vertical swipe left/right: brightness / volume
  // - Two-finger pinch: Fit <-> Fill zoom
  function pointerDistance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function onSurfacePointerDown(event) {
    if (event.button && event.button !== 0) return;
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (activePointers.size === 2 && !controlsLocked) {
      const pts = [...activePointers.values()];
      pinchStartDist = pointerDistance(pts[0], pts[1]);
      pinchTriggered = false;
      gestureState = null;
      return;
    }

    if (activePointers.size === 1) {
      const rect = containerEl?.getBoundingClientRect();
      const relX = rect && rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
      const bridge = getAndroidBridge();
      let startVal = 0.5;
      if (relX < 0.5) {
        if (bridge && typeof bridge.getBrightness === 'function') {
          try {
            startVal = Number(bridge.getBrightness()) || 0.5;
          } catch {
            startVal = brightness;
          }
        } else {
          startVal = brightness;
        }
      } else if (bridge && typeof bridge.getVolume === 'function') {
        try {
          startVal = Number(bridge.getVolume()) || 0.5;
        } catch {
          startVal = videoEl?.volume ?? 1;
        }
      } else {
        startVal = videoEl?.volume ?? 1;
      }
      gestureState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        side: relX < 0.5 ? 'left' : 'right',
        mode: null,
        startValue: startVal,
        moved: false,
        isTouch: event.pointerType === 'touch'
      };
    }
  }

  function onSurfacePointerMove(event) {
    if (activePointers.has(event.pointerId)) {
      activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }

    if (activePointers.size === 2 && !controlsLocked && pinchStartDist > 0 && !pinchTriggered) {
      const pts = [...activePointers.values()];
      const dist = pointerDistance(pts[0], pts[1]);
      const delta = dist - pinchStartDist;
      if (Math.abs(delta) > 36) {
        pinchTriggered = true;
        if (delta > 0 && videoMode !== 'fill') setDisplayMode('fill');
        else if (delta < 0 && videoMode !== 'fit') setDisplayMode('fit');
      }
      return;
    }

    if (
      !gestureState ||
      gestureState.pointerId !== event.pointerId ||
      controlsLocked ||
      menu ||
      !gestureState.isTouch
    ) {
      return;
    }

    const dx = event.clientX - gestureState.startX;
    const dy = event.clientY - gestureState.startY;
    if (!gestureState.mode) {
      if (Math.abs(dy) > 18 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        gestureState.mode = gestureState.side === 'left' ? 'brightness' : 'volume';
        gestureState.moved = true;
      } else if (Math.abs(dx) > 18) {
        gestureState.moved = true;
      }
    }

    if (gestureState.mode) {
      const rect = containerEl?.getBoundingClientRect();
      const range = Math.max(180, (rect?.height ?? 360) * 0.55);
      const nextVal = Math.max(0, Math.min(1, gestureState.startValue + -dy / range));
      const bridge = getAndroidBridge();

      if (gestureState.mode === 'brightness') {
        const clamped = Math.max(0.05, nextVal);
        brightness = clamped;
        if (bridge && typeof bridge.setBrightness === 'function') {
          try {
            bridge.setBrightness(clamped);
            nativeBrightnessActive = true;
          } catch {
            nativeBrightnessActive = false;
          }
        }
        showGestureHud('brightness', clamped);
      } else if (gestureState.mode === 'volume') {
        if (bridge && typeof bridge.setVolume === 'function') {
          try {
            bridge.setVolume(nextVal);
          } catch {
            if (videoEl) {
              videoEl.volume = nextVal;
              videoEl.muted = nextVal === 0;
              muted = videoEl.muted;
            }
          }
        } else if (videoEl) {
          videoEl.volume = nextVal;
          videoEl.muted = nextVal === 0;
          muted = videoEl.muted;
        }
        showGestureHud('volume', nextVal);
      }
    }
  }

  function onSurfacePointerCancel(event) {
    activePointers.delete(event.pointerId);
    if (gestureState?.pointerId === event.pointerId) {
      gestureState = null;
    }
    if (activePointers.size < 2) {
      pinchStartDist = 0;
      pinchTriggered = false;
    }
  }

  function onSurfacePointerUp(event) {
    if (event.button && event.button !== 0) return;
    const wasGesture = Boolean(gestureState?.moved || pinchTriggered);
    activePointers.delete(event.pointerId);
    if (gestureState?.pointerId === event.pointerId) {
      gestureState = null;
    }
    if (activePointers.size === 0) {
      pinchStartDist = 0;
      pinchTriggered = false;
    }
    if (wasGesture) return;

    if (controlsLocked) {
      hudVisible = !hudVisible;
      if (hudVisible) resetHideTimer();
      return;
    }

    if (menu) {
      menu = null;
      resetHideTimer();
      return;
    }

    const rect = containerEl?.getBoundingClientRect();
    const relX = rect && rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
    const side = relX < 0.35 ? 'left' : relX > 0.65 ? 'right' : 'center';
    const now = Date.now();

    if (side !== 'center' && side === lastTapSide && now - lastTapTime < 320) {
      if (singleTapTimer) {
        clearTimeout(singleTapTimer);
        singleTapTimer = null;
      }
      lastTapTime = now;
      seekBy(side === 'left' ? -10 : 10, { accumulate: true });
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

  // Load media whenever cfg.url / cfg.itemId changes (and reset key cleanly on close)
  let loadedUrlKey = '';
  $effect(() => {
    const current = cfg;
    const video = videoEl;
    const nonce = reloadNonce;
    if (!current) {
      loadedUrlKey = '';
      return;
    }
    if (!video) return;
    const key = `${current.itemId ?? ''}|${current.url ?? ''}|${nonce}`;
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
      controlsLocked = false;
      pos = current.startSeconds ?? 0;
      dur = 0;
      bufferedEnd = 0;
      dismissedNext = false;
      dismissedSkipKeys = new Set();
      autoSkippedKeys = new Set();
      audioTracks = [];
      subScale = cfg.subtitleScale ?? DEFAULT_SUB_SCALE;
      subPos = cfg.subtitlePosition ?? DEFAULT_SUB_POS;
      activeAudioId = -1;
      activeSubId = 'off';
      activeSubBlobUrl = '';
      subSearchResults = [];
      subSearchError = '';
      subSearchLoaded = false;
      subSearchItemId = '';
      subQuery = '';
      subShowAll = false;
      showSubFilters = false;
      menu = null;
      hudVisible = true;

      // Enter Android immersive mode automatically when starting playback.
      const bridge = getAndroidBridge();
      if (bridge) {
        try {
          bridge.setImmersive?.(true);
          bridge.setKeepScreenOn?.(true);
        } catch {
          /* ignore */
        }
      }
      syncViewportMetrics();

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

      // Auto-select preferred or default subtitle (respecting include/exclude filters)
      const eligibleSubs = filterSubtitles(initialSubs, ui.prefs, {
        preferredLang: current.subtitleLang ?? ''
      }).visible;
      const prefSub = normalizeSubLang(current.subtitleLang ?? '');
      let autoSub = null;
      if (prefSub && prefSub !== 'off' && prefSub !== 'none') {
        autoSub = eligibleSubs.find(
          (t) =>
            normalizeSubLang(t.lang, t.title) === prefSub ||
            t.lang.toLowerCase().startsWith(prefSub) ||
            t.title.toLowerCase().includes(prefSub)
        );
      }
      if (!autoSub) {
        autoSub = eligibleSubs.find((t) => t.isDefault) ?? null;
      }
      if (autoSub) {
        selectSubtitle(autoSub.id);
      }

      // Prefetch plugin subtitles in the background so they are ready immediately
      // when the user opens the Subtitles modal.
      if (hasEnabledSubPlugins) {
        runSubtitlePluginSearch({ force: false });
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
    syncViewportMetrics();

    const unregister = registerWebPlayerHandlers({
      onCommand: handleRemoteCommand,
      onStop: () => closePlayer(false),
      onBack: () => {
        if (menu) {
          menu = null;
          resetHideTimer();
          return true;
        }
        closePlayer(false);
        return true;
      }
    });

    const onFsChange = () => {
      syncViewportMetrics();
    };
    const onResize = () => {
      syncViewportMetrics();
    };
    const onKeyDown = (event) => {
      if (!player.web) return;
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.target.blur?.();
          menu = null;
        }
        return;
      }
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
      } else if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        toggleMute();
      } else if (event.key === 'n' || event.key === 'N') {
        if (cfg?.hasNext) {
          event.preventDefault();
          triggerNext();
        }
      }
    };

    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      unregister();
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      window.removeEventListener('keydown', onKeyDown);
      if (hideTimer) clearTimeout(hideTimer);
      if (toastTimer) clearTimeout(toastTimer);
      if (seekIndicatorTimer) clearTimeout(seekIndicatorTimer);
      if (gestureHudTimer) clearTimeout(gestureHudTimer);
      if (singleTapTimer) clearTimeout(singleTapTimer);
      exitNativePlayerMode();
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
    class="kino-web-player fixed inset-0 z-[80] flex h-[100dvh] w-full touch-none items-center justify-center overflow-hidden bg-black text-white select-none"
    style="--kino-sub-scale: {subScaleCss}; --kino-sub-bg: {subBgCss}; --kino-sub-bottom: {subBottomOffset};"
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
      webkit-playsinline="true"
      autoplay
      onpointerdown={onSurfacePointerDown}
      onpointermove={onSurfacePointerMove}
      onpointerup={onSurfacePointerUp}
      onpointercancel={onSurfacePointerCancel}
      onloadedmetadata={() => {
        if (!videoEl) return;
        dur = Number.isFinite(videoEl.duration) ? videoEl.duration : 0;
        ready = true;
        // Detect native HTML5 audioTracks when not using HLS.js
        if (!hls && videoEl.audioTracks && videoEl.audioTracks.length > 1) {
          const list = [];
          let enabledIdx = 0;
          for (let i = 0; i < videoEl.audioTracks.length; i++) {
            const t = videoEl.audioTracks[i];
            if (t.enabled) enabledIdx = i;
            list.push({
              id: i,
              name: t.label || t.language || `Audio ${i + 1}`,
              lang: t.language || ''
            });
          }
          audioTracks = list;
          activeAudioId = enabledIdx;
        }
        syncTextTracks();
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
        {#key activeSubBlobUrl}
          <track kind="subtitles" src={activeSubBlobUrl} default onload={syncTextTracks} />
        {/key}
      {/if}
    </video>

    <!-- Software brightness dim overlay (fallback when native Android brightness isn't used) -->
    {#if !nativeBrightnessActive && brightness < 0.99}
      <div
        class="pointer-events-none absolute inset-0 z-[5] bg-black"
        style="opacity: {Math.max(0, Math.min(0.82, 1 - brightness))};"
      ></div>
    {/if}

    <!-- Brightness / Volume vertical swipe HUD -->
    {#if gestureHud}
      <div
        class="pointer-events-none absolute top-1/2 left-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 items-center gap-3 rounded-full border border-white/15 bg-black/80 px-4 py-2.5 backdrop-blur-md"
      >
        <Icon
          name={gestureHud.kind === 'brightness'
            ? 'sun'
            : gestureHud.value === 0
              ? 'volume-x'
              : 'volume'}
          class="size-4 shrink-0 text-white"
        />
        <div class="h-1.5 w-24 overflow-hidden rounded-full bg-white/25">
          <div
            class="h-full rounded-full bg-primary"
            style="width: {Math.round(gestureHud.value * 100)}%"
          ></div>
        </div>
        <span class="w-8 text-right font-mono text-xs font-medium tabular-nums text-white/90">
          {Math.round(gestureHud.value * 100)}%
        </span>
      </div>
    {/if}

    <!-- Double-tap seek indicator -->
    {#if seekIndicator}
      <div
        class="pointer-events-none absolute top-1/2 z-20 -translate-y-1/2 rounded-full bg-black/70 px-4 py-2.5 font-mono text-sm font-semibold text-white backdrop-blur-md {seekIndicator.side ===
        'left'
          ? 'left-8 sm:left-14'
          : 'right-8 sm:right-14'}"
      >
        {seekIndicator.delta > 0 ? `+${seekIndicator.delta}s` : `${seekIndicator.delta}s`}
      </div>
    {/if}

    <!-- Toast pill -->
    {#if toastText}
      <div
        class="pointer-events-none absolute top-[max(4rem,calc(env(safe-area-inset-top)+3rem))] left-1/2 z-30 -translate-x-1/2 rounded-full border border-white/15 bg-black/80 px-3.5 py-1.5 text-xs font-medium text-white backdrop-blur-md"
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
        <div class="mt-5 flex items-center gap-2.5">
          <button
            type="button"
            onclick={retryPlayback}
            class="rounded-md bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground active:opacity-90"
          >
            Retry
          </button>
          <button
            type="button"
            onclick={() => closePlayer(false)}
            class="rounded-md border border-white/20 bg-white/10 px-4 py-2 text-xs font-medium text-white active:bg-white/20"
          >
            Back to library
          </button>
        </div>
      </div>
    {/if}

    <!-- Locked Controls Pill -->
    {#if controlsLocked && !errorMsg}
      <div
        class="pointer-events-none absolute inset-0 z-20 flex items-start justify-end p-4 pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] transition-opacity duration-200 {hudVisible
          ? 'opacity-100'
          : 'opacity-0'}"
      >
        <button
          type="button"
          onclick={(e) => {
            e.stopPropagation();
            toggleLock();
          }}
          aria-label="Unlock controls"
          class="flex items-center gap-2 rounded-full border border-white/25 bg-black/80 px-4 py-2.5 text-xs font-semibold text-white shadow-xl backdrop-blur-md active:scale-95 {hudVisible
            ? 'pointer-events-auto'
            : 'pointer-events-none'}"
        >
          <Icon name="unlock" class="size-4 text-primary" />
          <span>Unlock</span>
        </button>
      </div>
    {/if}

    <!-- Skip Intro / Recap / Credits floating pill -->
    {#if activeSkip && !errorMsg && !controlsLocked}
      <div
        class="absolute right-[max(1rem,env(safe-area-inset-right))] z-20 flex items-center gap-1.5 transition-all {hudVisible
          ? 'bottom-[max(7rem,calc(env(safe-area-inset-bottom)+6.25rem))]'
          : 'bottom-[max(1.25rem,env(safe-area-inset-bottom))]'}"
      >
        <button
          type="button"
          onclick={(e) => {
            e.stopPropagation();
            seekAbsolute(activeSkip.target + 0.05);
            showToast(`Skipped ${activeSkip.segmentKind}`);
          }}
          class="flex items-center gap-2 rounded-md border border-white/25 bg-black/85 px-4 py-2.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md active:scale-95"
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
          class="grid size-9 place-items-center rounded-md border border-white/15 bg-black/75 text-white/75 backdrop-blur-md"
        >
          <Icon name="x" class="size-3.5" />
        </button>
      </div>
    {:else if showNextCard && !errorMsg && !controlsLocked}
      <div
        class="absolute right-[max(1rem,env(safe-area-inset-right))] z-20 flex items-center gap-2 rounded-lg border border-white/20 bg-black/85 p-2.5 shadow-xl backdrop-blur-md transition-all {hudVisible
          ? 'bottom-[max(7rem,calc(env(safe-area-inset-bottom)+6.25rem))]'
          : 'bottom-[max(1.25rem,env(safe-area-inset-bottom))]'}"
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
            <span class="block max-w-[11rem] truncate text-xs font-semibold text-white">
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
          class="grid size-8 shrink-0 place-items-center rounded-md text-white/65 hover:bg-white/10"
        >
          <Icon name="x" class="size-3.5" />
        </button>
      </div>
    {/if}

    <!-- HUD Controls Overlay -->
    {#if !controlsLocked}
      <div
        class="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between transition-opacity duration-200 {hudVisible
          ? 'opacity-100'
          : 'opacity-0'}"
      >
        <!-- Top Bar -->
        <div
          class="kino-hud-top flex items-center justify-between gap-2 bg-gradient-to-b from-black/85 via-black/45 to-transparent pt-[max(0.75rem,env(safe-area-inset-top))] pr-[max(0.75rem,env(safe-area-inset-right))] pb-6 pl-[max(0.75rem,env(safe-area-inset-left))] sm:px-5 sm:pb-8 {hudVisible
            ? 'pointer-events-auto'
            : 'pointer-events-none'}"
        >
          <div class="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onclick={(e) => {
                e.stopPropagation();
                closePlayer(false);
              }}
              aria-label="Close player"
              class="grid size-10 shrink-0 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 active:bg-white/25"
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

          <div class="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {#if cfg.playbackMode}
              <span
                class="hidden rounded-sm border border-white/15 bg-black/50 px-2 py-0.5 font-mono text-[10px] tracking-wider text-white/75 uppercase md:inline-block"
              >
                {cfg.playbackMode}
              </span>
            {/if}

            <!-- Screen Lock (essential for phones/tablets) -->
            <button
              type="button"
              onclick={(e) => {
                e.stopPropagation();
                toggleLock();
              }}
              aria-label="Lock controls"
              title="Lock controls"
              class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 active:bg-white/25"
            >
              <Icon name="lock" class="size-4" />
            </button>

            <!-- Rotate button on mobile / tablet -->
            {#if canRotate}
              <button
                type="button"
                onclick={(e) => {
                  e.stopPropagation();
                  toggleOrientation();
                }}
                aria-label="Rotate screen"
                title={isLandscape ? 'Switch to portrait' : 'Switch to landscape'}
                class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 active:bg-white/25"
              >
                <Icon name="rotate" class="size-4" />
              </button>
            {/if}

            <!-- Fullscreen / Immersive toggle -->
            <button
              type="button"
              onclick={(e) => {
                e.stopPropagation();
                toggleFullscreen();
              }}
              aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              title={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 active:bg-white/25"
            >
              <Icon name={fullscreen ? 'minimize' : 'maximize'} class="size-4" />
            </button>
          </div>
        </div>

        <!-- Center Transport Controls -->
        <div
          class="kino-hud-center flex items-center justify-center gap-7 sm:gap-10 {hudVisible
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
            class="grid size-12 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-transform hover:bg-black/70 active:scale-95 sm:size-13"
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
            class="grid size-15 place-items-center rounded-full bg-white/95 text-black shadow-xl transition-transform active:scale-95 sm:size-16"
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
            class="grid size-12 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm transition-transform hover:bg-black/70 active:scale-95 sm:size-13"
          >
            <span class="font-mono text-xs font-semibold">+10</span>
          </button>
        </div>

        <!-- Bottom Scrubber & Action Bar -->
        <div
          class="kino-hud-bottom bg-gradient-to-t from-black/90 via-black/55 to-transparent pt-5 pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] sm:px-5 sm:pt-6 {hudVisible
            ? 'pointer-events-auto'
            : 'pointer-events-none'}"
        >
          <!-- Seek Bar -->
          <div
            bind:this={seekBarEl}
            class="relative flex h-10 cursor-pointer touch-none items-center"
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
              class="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md transition-transform {scrubbing
                ? 'scale-125'
                : ''}"
              style="left: {progressPct}%"
            ></div>
          </div>

          <!-- Time & Controls Row (never overflows 360px portrait) -->
          <div class="mt-0.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onclick={(e) => {
                e.stopPropagation();
                showRemaining = !showRemaining;
                resetHideTimer();
              }}
              class="shrink-0 py-1 font-mono text-[11px] text-white/85 tabular-nums sm:text-xs"
            >
              {formatTime(effectivePos)}
              <span class="text-white/45">/</span>
              {showRemaining && dur > 0 ? `-${formatTime(Math.max(0, dur - effectivePos))}` : formatTime(dur)}
            </button>

            <div class="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto sm:gap-1.5">
              <!-- Mute (tablets & desktop web) -->
              <button
                type="button"
                onclick={(e) => {
                  e.stopPropagation();
                  toggleMute();
                }}
                aria-label={muted ? 'Unmute' : 'Mute'}
                class="hidden h-9 shrink-0 items-center justify-center rounded-md bg-white/10 px-2.5 text-white/90 hover:bg-white/20 sm:inline-flex"
              >
                <Icon name={muted ? 'volume-x' : 'volume'} class="size-4" />
              </button>

              <!-- Subtitles -->
              <button
                type="button"
                onclick={(e) => {
                  e.stopPropagation();
                  const opening = menu !== 'sub';
                  menu = opening ? 'sub' : null;
                  if (opening && hasEnabledSubPlugins && !subSearchLoaded && !subSearching) {
                    runSubtitlePluginSearch({ force: false });
                  }
                }}
                aria-label="Subtitles"
                class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors {activeSubId !==
                'off'
                  ? 'bg-primary/25 text-primary'
                  : 'bg-white/10 text-white/90 hover:bg-white/20'}"
              >
                <Icon name="captions" class="size-4" />
                <span class="hidden sm:inline">Subtitles</span>
              </button>

              <!-- Audio tracks -->
              {#if audioTracks.length > 1}
                <button
                  type="button"
                  onclick={(e) => {
                    e.stopPropagation();
                    menu = menu === 'audio' ? null : 'audio';
                  }}
                  aria-label="Audio tracks"
                  class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-white/10 px-2.5 text-xs font-medium text-white/90 hover:bg-white/20"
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
                class="inline-flex h-9 shrink-0 items-center rounded-md bg-white/10 px-2.5 font-mono text-xs font-medium text-white/90 hover:bg-white/20"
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
                class="inline-flex h-9 shrink-0 items-center rounded-md bg-white/10 px-2.5 text-xs font-medium text-white/90 hover:bg-white/20"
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
                  class="inline-flex h-9 shrink-0 items-center gap-1 rounded-md bg-white/15 px-2.5 text-xs font-medium text-white hover:bg-white/25"
                >
                  <Icon name="skip-forward" class="size-4" />
                  <span class="hidden sm:inline">Next</span>
                </button>
              {/if}
            </div>
          </div>
        </div>
      </div>
    {/if}

    <!-- Bottom-Sheet / Popover Menus -->
    {#if menu && !controlsLocked}
      <button
        type="button"
        aria-label="Close menu"
        class="fixed inset-0 z-25 bg-black/45"
        onclick={(e) => {
          e.stopPropagation();
          menu = null;
          resetHideTimer();
        }}
      ></button>
      <div
        class="absolute inset-x-3 bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 mx-auto max-h-[65dvh] w-auto max-w-sm overflow-y-auto rounded-xl border border-white/15 bg-zinc-950/95 p-2 shadow-2xl backdrop-blur-lg sm:inset-x-auto sm:right-[max(1.25rem,env(safe-area-inset-right))] sm:bottom-20 sm:mx-0 sm:w-80"
        role="menu"
      >
        {#if menu === 'sub'}
          <div class="flex items-center justify-between gap-2 px-2.5 py-2">
            <div class="flex items-center gap-2">
              <span class="label-silk text-white/60">Subtitles</span>
              {#if totalHiddenSubs > 0}
                <button
                  type="button"
                  onclick={() => (subShowAll = !subShowAll)}
                  class="rounded-sm border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-white/75 hover:border-primary/60 hover:text-white"
                >
                  {subShowAll ? 'Filtered' : `+${totalHiddenSubs} hidden`}
                </button>
              {/if}
            </div>
            <button
              type="button"
              onclick={() => (showSubFilters = !showSubFilters)}
              aria-label="Subtitle filters"
              class="relative inline-flex items-center gap-1 rounded-sm px-2 py-1 text-[11px] font-medium transition-colors {showSubFilters || subFiltersActive
                ? 'bg-primary/20 text-primary'
                : 'bg-white/10 text-white/80 hover:bg-white/15'}"
            >
              <Icon name="sliders" class="size-3.5" />
              <span>Filter</span>
              {#if subFiltersActive}
                <span class="size-1.5 rounded-full bg-primary"></span>
              {/if}
            </button>
          </div>

          {#if showSubFilters}
            <div class="mb-2 space-y-2 rounded-lg border border-white/10 bg-white/5 p-2.5 text-[11px]">
              <div class="flex items-center gap-1.5">
                <div class="relative flex-1">
                  <Icon
                    name="search"
                    class="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-white/45"
                  />
                  <input
                    type="text"
                    bind:value={subQuery}
                    placeholder="Filter by language or title…"
                    class="h-8 w-full rounded-md border border-white/15 bg-black/50 pr-2 pl-7 text-xs text-white placeholder:text-white/40 focus:border-primary focus:outline-none"
                  />
                </div>
                {#if subFiltersActive || subQuery}
                  <button
                    type="button"
                    onclick={resetSubFilters}
                    class="h-8 rounded-md border border-white/15 bg-white/5 px-2 font-mono text-[10px] text-white/75 hover:text-white"
                  >
                    Reset
                  </button>
                {/if}
              </div>

              <div class="flex flex-wrap gap-1">
                <button
                  type="button"
                  onclick={() => updateSubFilterPrefs({ excludeHI: !subFilterPrefs.excludeHI })}
                  class="rounded-sm border px-2 py-1 font-mono text-[10px] transition-colors {subFilterPrefs.excludeHI
                    ? 'border-destructive/80 bg-destructive/20 text-destructive'
                    : 'border-white/15 bg-black/30 text-white/75'}"
                >
                  {subFilterPrefs.excludeHI ? '✕ ' : ''}No SDH/HI
                </button>
                <button
                  type="button"
                  onclick={() => updateSubFilterPrefs({ excludeForced: !subFilterPrefs.excludeForced })}
                  class="rounded-sm border px-2 py-1 font-mono text-[10px] transition-colors {subFilterPrefs.excludeForced
                    ? 'border-destructive/80 bg-destructive/20 text-destructive'
                    : 'border-white/15 bg-black/30 text-white/75'}"
                >
                  {subFilterPrefs.excludeForced ? '✕ ' : ''}No Forced
                </button>
                <button
                  type="button"
                  onclick={() => updateSubFilterPrefs({ excludeCommentary: !subFilterPrefs.excludeCommentary })}
                  class="rounded-sm border px-2 py-1 font-mono text-[10px] transition-colors {subFilterPrefs.excludeCommentary
                    ? 'border-destructive/80 bg-destructive/20 text-destructive'
                    : 'border-white/15 bg-black/30 text-white/75'}"
                >
                  {subFilterPrefs.excludeCommentary ? '✕ ' : ''}No Commentary
                </button>
              </div>

              {#if availableSubLangs.length > 0}
                <div>
                  <p class="mb-1 text-[10px] text-white/55">
                    Languages (tap: Include ✓ · Exclude ✕)
                  </p>
                  <div class="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                    {#each availableSubLangs as lang (lang.code)}
                      {@const isInc = subFilterPrefs.includeLangs.includes(lang.code)}
                      {@const isExc = subFilterPrefs.excludeLangs.includes(lang.code)}
                      <button
                        type="button"
                        onclick={() => cycleLangFilter(lang.code)}
                        class="rounded-sm border px-2 py-1 text-[10px] font-medium transition-colors {isInc
                          ? 'border-primary bg-primary/20 text-primary'
                          : isExc
                            ? 'border-destructive/80 bg-destructive/20 text-destructive'
                            : 'border-white/15 bg-black/30 text-white/75'}"
                      >
                        {isInc ? '✓ ' : isExc ? '✕ ' : ''}{lang.label}
                      </button>
                    {/each}
                  </div>
                </div>
              {/if}
            </div>
          {/if}

          <button
            type="button"
            onclick={() => selectSubtitle('off')}
            class="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs {activeSubId ===
            'off'
              ? 'bg-white/15 font-semibold text-primary'
              : 'text-white/85 hover:bg-white/10'}"
          >
            <span>Off</span>
            {#if activeSubId === 'off'}
              <Icon name="check" class="size-4 text-primary" />
            {/if}
          </button>
          {#each filteredSubTracks.visible as track (track.id)}
            <button
              type="button"
              onclick={() => selectSubtitle(track.id)}
              class="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-xs {activeSubId ===
              track.id
                ? 'bg-white/15 font-semibold text-primary'
                : 'text-white/85 hover:bg-white/10'}"
            >
              <span class="truncate">{track.title}</span>
              {#if activeSubId === track.id}
                <Icon name="check" class="size-4 shrink-0 text-primary" />
              {/if}
            </button>
          {/each}
          {#if subTracks.length === 0}
            <p class="px-3 py-2 text-xs text-white/50">No embedded/server subtitle tracks.</p>
          {:else if filteredSubTracks.visible.length === 0}
            <p class="px-3 py-2 text-xs text-white/50">
              All {subTracks.length} video tracks hidden by filters.
            </p>
          {/if}

          <!-- Plugin subtitles directly available inside the Subtitles modal -->
          <div class="mt-2 border-t border-white/10 pt-2">
            <div class="flex items-center justify-between px-2.5 pb-1">
              <span class="label-silk flex items-center gap-1.5 text-[10px] text-white/60">
                <Icon name="plug" class="size-3 text-primary" />
                Plugin Subtitles
                {#if filteredPluginSubs.visible.length > 0}
                  <span class="text-white/80">({filteredPluginSubs.visible.length})</span>
                {/if}
              </span>
              {#if hasEnabledSubPlugins}
                <button
                  type="button"
                  onclick={() => runSubtitlePluginSearch({ force: true })}
                  disabled={subSearching}
                  aria-label="Refresh plugin subtitles"
                  class="grid size-7 place-items-center rounded-sm text-white/70 hover:bg-white/10 hover:text-white disabled:opacity-40"
                >
                  <Icon name="refresh" class="size-3.5 {subSearching ? 'animate-spin' : ''}" />
                </button>
              {/if}
            </div>

            {#if !hasEnabledSubPlugins}
              <p class="px-3 py-2 text-xs text-white/50">
                Add subtitle plugins in Settings → Subtitles.
              </p>
            {:else if subSearching}
              <div class="flex items-center gap-2 px-3 py-3 text-xs text-white/70">
                <span class="size-3.5 animate-spin rounded-full border-2 border-white/25 border-t-primary"></span>
                <span>Searching plugins…</span>
              </div>
            {:else if filteredPluginSubs.visible.length > 0}
              {#each filteredPluginSubs.visible as res, idx (res.url || idx)}
                {@const matchedTrack = subTracks.find((t) => t.url === res.url)}
                {@const isSelected = Boolean(matchedTrack && activeSubId === matchedTrack.id)}
                <button
                  type="button"
                  onclick={() => attachPluginSubtitle(res)}
                  class="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-xs {isSelected
                    ? 'bg-white/15 font-semibold text-primary'
                    : 'text-white/90 hover:bg-white/10'}"
                >
                  <div class="min-w-0 flex-1">
                    {#if idx === 0 && (res.matchScore || 0) >= 20}
                      <span class="mb-0.5 inline-block rounded-sm bg-primary/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-primary">
                        Best match
                      </span>
                    {/if}
                    <div class="whitespace-normal break-words font-medium leading-snug">{res.title || res.label || res.lang || 'Subtitle'}</div>
                    {#if res.meta || res.provider || res.lang}
                      <div class="mt-0.5 whitespace-normal break-words text-[10px] leading-snug text-white/55">
                        {res.meta || [res.lang, res.provider].filter(Boolean).join(' · ')}
                      </div>
                    {/if}
                  </div>
                  {#if isSelected}
                    <Icon name="check" class="size-4 shrink-0 text-primary" />
                  {:else}
                    <span class="label-silk shrink-0 text-[9px] text-primary">USE</span>
                  {/if}
                </button>
              {/each}
            {:else if subSearchResults.length > 0}
              <p class="px-3 py-2 text-xs text-white/55">
                All {subSearchResults.length} plugin subtitles hidden by filters.
              </p>
            {:else if subSearchError}
              <p class="px-3 py-2 text-xs text-white/60">{subSearchError}</p>
            {:else}
              <p class="px-3 py-2 text-xs text-white/55">No plugin subtitles found.</p>
            {/if}
          </div>

          <div class="mt-2 space-y-1.5 border-t border-white/10 px-2.5 pt-2.5 pb-1 font-mono text-[11px]">
            <div class="flex items-center justify-between">
              <span class="text-white/65">Size</span>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  onclick={() => adjustSubScale(-0.1)}
                  aria-label="Smaller subtitles"
                  class="min-h-8 min-w-8 rounded-sm border border-white/15 bg-white/5 px-2 py-0.5 hover:border-primary/60"
                >
                  −
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubScale(0)}
                  title="Reset size"
                  class="min-h-8 w-14 rounded-sm border border-white/15 bg-white/5 py-0.5 text-center hover:border-primary/60"
                >
                  {Math.round((subScale || DEFAULT_SUB_SCALE) * 100)}%
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubScale(0.1)}
                  aria-label="Larger subtitles"
                  class="min-h-8 min-w-8 rounded-sm border border-white/15 bg-white/5 px-2 py-0.5 hover:border-primary/60"
                >
                  +
                </button>
              </div>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-white/65">Position</span>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  onclick={() => adjustSubPos(-5)}
                  aria-label="Move subtitles up"
                  class="min-h-8 min-w-8 rounded-sm border border-white/15 bg-white/5 px-2 py-0.5 hover:border-primary/60"
                >
                  ↑
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubPos(0)}
                  title="Reset position"
                  class="min-h-8 w-14 rounded-sm border border-white/15 bg-white/5 py-0.5 text-center hover:border-primary/60"
                >
                  {Math.round(subPos ?? DEFAULT_SUB_POS)}%
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubPos(5)}
                  aria-label="Move subtitles down"
                  class="min-h-8 min-w-8 rounded-sm border border-white/15 bg-white/5 px-2 py-0.5 hover:border-primary/60"
                >
                  ↓
                </button>
              </div>
            </div>
          </div>
        {:else if menu === 'audio'}
          <div class="label-silk px-2.5 py-2 text-white/60">Audio Track</div>
          {#each audioTracks as track (track.id)}
            <button
              type="button"
              onclick={() => selectAudioTrack(track.id)}
              class="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs {activeAudioId ===
              track.id
                ? 'bg-white/15 font-semibold text-primary'
                : 'text-white/85 hover:bg-white/10'}"
            >
              <span class="truncate">{track.name}</span>
              {#if activeAudioId === track.id}
                <Icon name="check" class="size-4 text-primary" />
              {/if}
            </button>
          {/each}
        {:else if menu === 'speed'}
          <div class="label-silk px-2.5 py-2 text-white/60">Playback Speed</div>
          {#each SPEEDS as s (s)}
            <button
              type="button"
              onclick={() => setSpeed(s)}
              class="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-2 text-left font-mono text-xs {speed ===
              s
                ? 'bg-white/15 font-semibold text-primary'
                : 'text-white/85 hover:bg-white/10'}"
            >
              <span>{s}×</span>
              {#if speed === s}
                <Icon name="check" class="size-4 text-primary" />
              {/if}
            </button>
          {/each}
        {:else if menu === 'display'}
          <div class="label-silk px-2.5 py-2 text-white/60">Video Aspect</div>
          {#each VIDEO_MODES as mode (mode.id)}
            <button
              type="button"
              onclick={() => setDisplayMode(mode.id)}
              class="flex min-h-11 w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs {videoMode ===
              mode.id
                ? 'bg-white/15 font-semibold text-primary'
                : 'text-white/85 hover:bg-white/10'}"
            >
              <span>{mode.label}</span>
              {#if videoMode === mode.id}
                <Icon name="check" class="size-4 text-primary" />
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
    font-size: var(--kino-sub-scale, 60%);
    line-height: 1.35;
    background-color: var(--kino-sub-bg, rgba(0, 0, 0, 0.45));
    color: #ffffff;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
    white-space: normal;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  .kino-web-player video::-webkit-media-text-track-container {
    transform: translateY(calc(-1 * var(--kino-sub-bottom, 15%)));
    max-width: 92%;
    margin-inline: auto;
    white-space: normal;
  }
  .kino-web-player video::-webkit-media-text-track-display {
    max-width: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: 1.35;
  }
  @media (max-height: 430px) {
    .kino-hud-top {
      padding-bottom: 0.75rem;
    }
    .kino-hud-bottom {
      padding-top: 0.75rem;
    }
  }
</style>
