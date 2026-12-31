<script>
  import { onMount } from 'svelte';
  import { invoke, listen } from './tauri.js';
  import { ui, savePrefs } from './state.svelte.js';
  import {
    filterSubtitles,
    hasActiveSubtitleFilters,
    normalizeSubtitleFilters,
    normalizeSubLang,
    languageLabel
  } from './subtitles.js';
  import Icon from './Icon.svelte';

  let { inline = false } = $props();

  const SPEEDS = [0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
  const VIDEO_MODES = [
    { id: 'fit', label: 'Fit', panscan: '0', keepaspect: 'yes', aspect: '-1', zoom: '0' },
    { id: 'fill', label: 'Fill', panscan: '1', keepaspect: 'yes', aspect: '-1', zoom: '0' },
    { id: 'stretch', label: 'Stretch', panscan: '0', keepaspect: 'no', aspect: '-1', zoom: '0' }
  ];
  const HIDE_DELAY_MS = 3000;
  const TOAST_MS = 1600;

  let active = $state(false);
  let meta = $state({
    itemId: '',
    title: '',
    subtitle: '',
    playbackMode: 'Direct Play',
    hasNext: false,
    nextTitle: '',
    nextSubtitle: '',
    segments: [],
    theme: 'mono',
    reduceMotion: false,
    backdrop: ''
  });

  let ps = $state({
    pos: 0,
    dur: 0,
    paused: false,
    buffering: false,
    volume: 100,
    muted: false,
    speed: 1.0,
    sid: 'no',
    aid: '',
    subDelay: 0,
    subScale: 0.6,
    subPos: 85,
    cacheDur: 0,
    fullscreen: false,
    mini: false,
    ready: false,
    loadingNext: false,
    videoWidth: 0,
    videoHeight: 0,
    isHdr: false,
    hwdecCurrent: ''
  });

  let tracks = $state([]);
  let telemetry = $state(null);

  // UI interaction state
  let hudVisible = $state(true);
  let menu = $state(null); // 'sub' | 'subadd' | 'audio' | 'speed' | 'display' | null
  let videoMode = $state('fit');
  let showInfo = $state(false);
  let showRemaining = $state(false);
  let dismissedNext = $state(false);
  let pendingNextTitle = $state('');
  let pendingNextSubtitle = $state('');
  let toastText = $state('');

  // Scrubbing & hover state
  let scrubbing = $state(false);
  let scrubFrac = $state(0);
  let hoverSeekFrac = $state(null);
  let seekBarEl = $state(null);
  let lastDragSeekAt = 0;

  // Subtitle plugin search & advanced filter state
  let subToken = '';
  let subLoading = $state(false);
  let subData = $state(null);
  let subSearchItemKey = '';
  let addedPluginUrls = $state(new Set());
  let subQuery = $state('');
  let subShowAll = $state(false);
  let showSubFilters = $state(false);
  let hasEnabledSubPlugins = $state(false);
  let preferredSubLang = $state('');
  let subFilterPrefs = $state(normalizeSubtitleFilters(ui.prefs));

  let hideTimer = null;
  let toastTimer = null;
  let clickTimer = null;
  let lastPointerX = null;
  let lastPointerY = null;

  const subTracks = $derived(tracks.filter((t) => t.kind === 'sub'));
  const audioTracks = $derived(tracks.filter((t) => t.kind === 'audio'));
  const currentItemKey = $derived(`${meta.itemId}|${meta.title}|${meta.subtitle}`);

  const filteredSubTracks = $derived(
    filterSubtitles(subTracks, subFilterPrefs, {
      activeId: ps.sid,
      preferredLang: preferredSubLang,
      showAll: subShowAll,
      query: subQuery
    })
  );

  const rawPluginSubs = $derived(
    Array.isArray(subData?.results) ? subData.results : []
  );

  const filteredPluginSubs = $derived(
    filterSubtitles(rawPluginSubs, subFilterPrefs, {
      preferredLang: preferredSubLang,
      showAll: subShowAll,
      query: subQuery
    })
  );

  const totalHiddenSubs = $derived(
    filteredSubTracks.hiddenCount + filteredPluginSubs.hiddenCount
  );

  const subFiltersActive = $derived(hasActiveSubtitleFilters(subFilterPrefs));

  // Languages present across embedded tracks + plugin results for quick 1-click include/exclude.
  const availableSubLangs = $derived.by(() => {
    const codes = new Set([
      ...subFilterPrefs.includeLangs,
      ...subFilterPrefs.excludeLangs
    ]);
    for (const t of subTracks) {
      const c = normalizeSubLang(t.lang, t.title);
      if (c) codes.add(c);
    }
    for (const r of rawPluginSubs) {
      const c = normalizeSubLang(r.lang, r.title || r.label || r.meta);
      if (c) codes.add(c);
    }
    return [...codes]
      .map((code) => ({ code, label: languageLabel(code) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  });

  const effectivePos = $derived(
    scrubbing && ps.dur > 0 ? scrubFrac * ps.dur : ps.pos
  );
  const progressPct = $derived(
    ps.dur > 0 ? Math.max(0, Math.min(100, (effectivePos / ps.dur) * 100)) : 0
  );
  const bufferedPct = $derived(
    ps.dur > 0
      ? Math.max(progressPct, Math.min(100, ((ps.pos + Math.max(0, ps.cacheDur)) / ps.dur) * 100))
      : 0
  );

  let skipIntroMode = $state('button');
  let skipRecapMode = $state('button');
  let autoSkippedKeys = new Set();
  let dismissedSkipKeys = $state(new Set());

  function syncSkipPrefs() {
    try {
      const raw = localStorage.getItem('jellyfin.prefs');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed?.skipIntroMode) skipIntroMode = parsed.skipIntroMode;
      if (parsed?.skipRecapMode) skipRecapMode = parsed.skipRecapMode;
      preferredSubLang = parsed?.preferredSubtitleLang || '';
      subFilterPrefs = normalizeSubtitleFilters(parsed || {});
      hasEnabledSubPlugins = Array.isArray(parsed?.subtitlePlugins)
        ? parsed.subtitlePlugins.some((p) => p && p.enabled !== false && p.baseUrl)
        : false;
    } catch {
      /* ignore */
    }
  }

  function updateSubFilterPrefs(patch) {
    const next = normalizeSubtitleFilters({ ...subFilterPrefs, ...patch });
    subFilterPrefs = next;
    ui.prefs.subtitleIncludeLangs = next.includeLangs;
    ui.prefs.subtitleExcludeLangs = next.excludeLangs;
    ui.prefs.subtitleExcludeHearingImpaired = next.excludeHI;
    ui.prefs.subtitleExcludeForced = next.excludeForced;
    ui.prefs.subtitleExcludeCommentary = next.excludeCommentary;
    ui.prefs.subtitleIncludeKeywords = next.includeKeywords;
    ui.prefs.subtitleExcludeKeywords = next.excludeKeywords;
    savePrefs();
  }

  // Click cycles language state: neutral -> include -> exclude -> neutral.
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

  function skipSegmentKey(kind, start) {
    return `${meta.title}:${kind}:${Math.round(start)}`;
  }

  function dismissSkipKey(key) {
    const next = new Set(dismissedSkipKeys);
    next.add(key);
    dismissedSkipKeys = next;
  }

  const activeSkip = $derived.by(() => {
    const pos = ps.pos;
    for (const seg of meta.segments || []) {
      if (!(pos >= seg.start - 0.5 && pos < seg.end - 0.5)) continue;
      const kind = String(seg.kind || '').toLowerCase();
      if (kind === 'recap') {
        if (skipRecapMode === 'off') continue;
        const key = skipSegmentKey('recap', seg.start);
        if (dismissedSkipKeys.has(key)) continue;
        return {
          kind: 'skip',
          segmentKind: 'recap',
          key,
          label: 'Skip Recap',
          start: seg.start,
          target: seg.end
        };
      }
      if (kind === 'intro' || kind === 'opening') {
        if (skipIntroMode === 'off') continue;
        const key = skipSegmentKey('intro', seg.start);
        if (dismissedSkipKeys.has(key)) continue;
        return {
          kind: 'skip',
          segmentKind: 'intro',
          key,
          label: 'Skip Intro',
          start: seg.start,
          target: seg.end
        };
      }
      if (kind === 'commercial') {
        if (skipIntroMode === 'off') continue;
        const key = skipSegmentKey('commercial', seg.start);
        if (dismissedSkipKeys.has(key)) continue;
        return {
          kind: 'skip',
          segmentKind: 'commercial',
          key,
          label: 'Skip Ad',
          start: seg.start,
          target: seg.end
        };
      }
      if (kind === 'preview') {
        if (skipIntroMode === 'off') continue;
        const key = skipSegmentKey('preview', seg.start);
        if (dismissedSkipKeys.has(key)) continue;
        return {
          kind: 'skip',
          segmentKind: 'preview',
          key,
          label: 'Skip Preview',
          start: seg.start,
          target: seg.end
        };
      }
      if (
        (kind === 'outro' || kind === 'credits' || kind === 'ending') &&
        !meta.hasNext &&
        ps.dur > 0 &&
        seg.end < ps.dur - 5
      ) {
        if (skipIntroMode === 'off') continue;
        const key = skipSegmentKey('outro', seg.start);
        if (dismissedSkipKeys.has(key)) continue;
        return {
          kind: 'skip',
          segmentKind: 'outro',
          key,
          label: 'Skip Credits',
          start: seg.start,
          target: seg.end
        };
      }
    }
    return null;
  });

  // Automatically skip intro / recap when Auto-skip is enabled in Settings.
  $effect(() => {
    if (!active || !ps.ready || ps.paused || ps.loadingNext || !activeSkip) {
      return;
    }
    const mode =
      activeSkip.segmentKind === 'recap'
        ? skipRecapMode
        : activeSkip.segmentKind === 'intro'
          ? skipIntroMode
          : 'button';
    if (mode !== 'auto') return;
    if (autoSkippedKeys.has(activeSkip.key)) return;
    autoSkippedKeys.add(activeSkip.key);
    const target = ps.dur > 0 ? Math.min(ps.dur, activeSkip.target + 0.05) : activeSkip.target;
    ps.pos = target;
    seekAbsolute(target, true);
    showToast(activeSkip.segmentKind === 'recap' ? 'Skipped Recap' : 'Skipped Intro');
  });

  const overlayAction = $derived.by(() => {
    if (!ps.ready || ps.loadingNext) return null;
    if (activeSkip) return activeSkip;
    if (meta.hasNext && !dismissedNext && ps.dur > 0 && ps.pos > 5) {
      for (const seg of meta.segments || []) {
        const k = String(seg.kind || '').toLowerCase();
        if (
          (k === 'outro' || k === 'credits' || k === 'ending') &&
          ps.pos >= seg.start - 5
        ) {
          return {
            kind: 'next',
            label: 'Play Next',
            title: meta.nextTitle || 'Next Episode',
            subtitle: meta.nextSubtitle || ''
          };
        }
      }
      if (ps.dur - ps.pos <= 65) {
        return {
          kind: 'next',
          label: 'Play Next',
          title: meta.nextTitle || 'Next Episode',
          subtitle: meta.nextSubtitle || ''
        };
      }
    }
    return null;
  });

  const hoveredSegment = $derived.by(() => {
    if (hoverSeekFrac === null || !ps.dur) return null;
    const t = hoverSeekFrac * ps.dur;
    for (const seg of meta.segments || []) {
      if (t >= seg.start && t <= seg.end) {
        const k = String(seg.kind || '').toLowerCase();
        if (k === 'intro' || k === 'opening') return 'Intro';
        if (k === 'recap') return 'Recap';
        if (k === 'commercial') return 'Ad';
        if (k === 'preview') return 'Preview';
        if (k === 'outro' || k === 'credits' || k === 'ending') return 'Credits';
      }
    }
    return null;
  });

  const showControlsNow = $derived(
    ps.ready && !ps.loadingNext && (hudVisible || ps.paused || Boolean(menu) || showInfo || scrubbing)
  );

  const hideCursor = $derived(
    ps.ready && !ps.loadingNext && !showControlsNow && !overlayAction
  );

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function speedLabel(sp) {
    const r = Math.round((sp || 1) * 100) / 100;
    return `${r}x`;
  }

  function formatTrackParts(track) {
    const title = (track.title || '').trim();
    const lang = (track.lang || '').trim().toUpperCase();
    const label = title || lang || `Track ${track.id}`;
    const metaParts = [];
    if (title && lang && !title.toUpperCase().includes(lang)) metaParts.push(lang);
    if (track.codec) metaParts.push(track.codec.toUpperCase());
    if (track.channels && track.kind === 'audio') {
      metaParts.push(track.channels === 6 ? '5.1' : track.channels === 8 ? '7.1' : `${track.channels}ch`);
    }
    if (track.forced) metaParts.push('FORCED');
    if (track.external) metaParts.push('EXT');
    return { label, meta: metaParts.join(' · ') };
  }

  function currentTrackLabel(kind) {
    const list = kind === 'sub' ? subTracks : audioTracks;
    const currentId = kind === 'sub' ? ps.sid : ps.aid;
    if (kind === 'sub' && (!currentId || currentId === 'no' || currentId === 'false')) {
      return 'Off';
    }
    const found = list.find((t) => String(t.id) === String(currentId));
    if (!found) return kind === 'sub' ? 'Off' : 'Default';
    const { label, meta: m } = formatTrackParts(found);
    return m ? `${label} · ${m}` : label;
  }

  function showToast(msg) {
    toastText = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastText = '';
      toastTimer = null;
    }, TOAST_MS);
  }

  function clearHideTimer() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function scheduleHide() {
    clearHideTimer();
    if (ps.paused || menu || showInfo || scrubbing) return;
    hideTimer = setTimeout(() => {
      hudVisible = false;
      hideTimer = null;
    }, HIDE_DELAY_MS);
  }

  function revealHud() {
    hudVisible = true;
    scheduleHide();
  }

  function onHudPointerMove(event) {
    const x = Math.round(event.clientX);
    const y = Math.round(event.clientY);
    if (x === lastPointerX && y === lastPointerY) return;
    lastPointerX = x;
    lastPointerY = y;
    revealHud();
  }

  // IPC commands
  async function sendCmd(command) {
    try {
      await invoke('player_command', { command });
    } catch {
      /* ignore if player closing */
    }
  }

  async function setProp(name, value) {
    try {
      await invoke('player_set_property', { name, value: String(value) });
    } catch (err) {
      console.warn(`[kino-hud] setProp(${name}, ${value}) failed:`, err);
    }
  }

  function togglePause() {
    sendCmd('cycle pause');
    revealHud();
  }

  function seekRelative(delta) {
    sendCmd(`seek ${delta} relative`);
    showToast(`${delta > 0 ? '+' : ''}${delta}s`);
    revealHud();
  }

  function seekAbsolute(target, exact = true) {
    const clamped = Math.max(0, Math.min(ps.dur || target, target));
    sendCmd(`seek ${clamped.toFixed(3)} ${exact ? 'absolute+exact' : 'absolute+keyframes'}`);
  }

  function adjustVolume(delta) {
    const next = Math.max(0, Math.min(150, Math.round((ps.volume || 0) + delta)));
    ps.volume = next;
    if (ps.muted && next > 0) {
      ps.muted = false;
      setProp('mute', 'no');
    }
    setProp('volume', next);
    showToast(`Volume ${next}%`);
    revealHud();
  }

  function setVolumeExact(val) {
    const next = Math.max(0, Math.min(150, Math.round(val)));
    ps.volume = next;
    if (ps.muted && next > 0) {
      ps.muted = false;
      setProp('mute', 'no');
    }
    setProp('volume', next);
  }

  function toggleMute() {
    sendCmd('cycle mute');
    showToast(ps.muted ? `Volume ${Math.round(ps.volume)}%` : 'Muted');
    revealHud();
  }

  function setSpeed(sp) {
    ps.speed = sp;
    setProp('speed', sp);
    showToast(`Speed ${speedLabel(sp)}`);
    revealHud();
  }

  function cycleSpeed(dir) {
    let idx = SPEEDS.findIndex((s) => Math.abs(s - ps.speed) < 0.01);
    if (idx < 0) idx = 2;
    const nextIdx = Math.max(0, Math.min(SPEEDS.length - 1, idx + dir));
    setSpeed(SPEEDS[nextIdx]);
  }

  function selectSub(id) {
    const val = String(id);
    ps.sid = val;
    setProp('sid', val);
    menu = null;
    const label = val === 'no' ? 'Subtitles Off' : `Subtitles: ${currentTrackLabel('sub')}`;
    showToast(label);
    scheduleHide();
  }

  function cycleSubtitles() {
    if (subTracks.length === 0) {
      showToast('No subtitle tracks');
      return;
    }
    const order = ['no', ...subTracks.map((t) => String(t.id))];
    const cur = order.indexOf(String(ps.sid || 'no'));
    const next = order[(cur + 1) % order.length];
    selectSub(next);
  }

  function selectAudio(id) {
    const val = String(id);
    ps.aid = val;
    setProp('aid', val);
    menu = null;
    showToast(`Audio: ${currentTrackLabel('audio')}`);
    scheduleHide();
  }

  function cycleAudio() {
    if (audioTracks.length === 0) return;
    const order = audioTracks.map((t) => String(t.id));
    const cur = order.indexOf(String(ps.aid));
    const next = order[(cur + 1) % order.length];
    selectAudio(next);
  }

  function adjustSubDelay(delta) {
    const next = delta === 0 ? 0 : Math.round(((ps.subDelay || 0) + delta) * 10) / 10;
    ps.subDelay = next;
    setProp('sub-delay', next.toFixed(1));
    if (meta.itemId) {
      const delays = { ...(ui.prefs.subtitleDelays || {}) };
      if (Math.abs(next) < 0.001) delete delays[meta.itemId];
      else delays[meta.itemId] = next;
      ui.prefs.subtitleDelays = delays;
      savePrefs();
    }
    showToast(`Subtitle delay ${next >= 0 ? '+' : ''}${next.toFixed(1)}s`);
  }

  function adjustSubScale(delta) {
    const next =
      delta === 0
        ? 0.6
        : Math.max(0.3, Math.min(2.5, Math.round(((ps.subScale || 0.6) + delta) * 20) / 20));
    ps.subScale = next;
    ui.prefs.subSize = next;
    savePrefs();
    setProp('sub-scale', next.toFixed(2));
    showToast(delta === 0 ? 'Subtitle size reset (60%)' : `Subtitle size ${Math.round(next * 100)}%`);
  }

  function adjustSubPos(delta) {
    const cur = Number.isFinite(ps.subPos) ? ps.subPos : 85;
    const next = delta === 0 ? 85 : Math.max(0, Math.min(100, Math.round(cur + delta)));
    ps.subPos = next;
    ui.prefs.subPosition = next;
    savePrefs();
    setProp('sub-pos', String(next));
    showToast(delta === 0 ? 'Subtitle position reset (85%)' : `Subtitle position ${next}%`);
  }

  async function startSubSearch({ force = false } = {}) {
    const key = currentItemKey;
    if (!force && subLoading && subSearchItemKey === key) return;
    subSearchItemKey = key;
    subToken = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    subLoading = true;
    if (force) subData = null;
    try {
      await invoke('player_request_sub_search', { token: subToken });
    } catch (err) {
      subLoading = false;
      subData = { status: 'error', results: [], message: String(err?.message ?? err) };
    }
  }

  // Automatically prefetch plugin subtitles once playback is ready so they are
  // already available the moment the user opens the Subtitles modal.
  $effect(() => {
    if (!active || !ps.ready || ps.loadingNext || !hasEnabledSubPlugins) return;
    const key = currentItemKey;
    if (!key || subSearchItemKey === key) return;
    startSubSearch({ force: false });
  });

  async function pickExternalSubtitle(result) {
    if (!result?.url) return;
    try {
      await invoke('player_add_subtitle', {
        url: result.url,
        title: result.title || result.label || 'External',
        lang: result.lang || ''
      });
      const nextAdded = new Set(addedPluginUrls);
      nextAdded.add(result.url);
      addedPluginUrls = nextAdded;
      menu = null;
      showToast(`Added: ${result.label || 'Subtitle'}`);
      scheduleHide();
    } catch (err) {
      showToast(`Subtitle failed: ${err}`);
    }
  }

  async function toggleFullscreen() {
    try {
      await invoke('player_toggle_fullscreen');
    } catch {
      /* ignore */
    }
    revealHud();
  }

  async function setVideoMode(modeId) {
    const m = VIDEO_MODES.find((entry) => entry.id === modeId) ?? VIDEO_MODES[0];
    videoMode = m.id;
    await setProp('video-aspect-override', m.aspect);
    await setProp('keepaspect', m.keepaspect);
    await setProp('panscan', m.panscan);
    await setProp('video-zoom', m.zoom);
    showToast(`Video: ${m.label}`);
    menu = null;
    revealHud();
  }

  function cycleVideoMode() {
    const idx = VIDEO_MODES.findIndex((m) => m.id === videoMode);
    const next = VIDEO_MODES[(idx + 1) % VIDEO_MODES.length];
    setVideoMode(next.id);
  }

  async function requestNext() {
    if (!meta.hasNext || ps.loadingNext) return;
    dismissedNext = true;
    menu = null;
    pendingNextTitle = meta.nextTitle || '';
    pendingNextSubtitle = meta.nextSubtitle || '';
    try {
      const started = await invoke('player_request_next');
      if (started === false) {
        dismissedNext = false;
        pendingNextTitle = '';
        pendingNextSubtitle = '';
      }
    } catch {
      dismissedNext = false;
      pendingNextTitle = '';
      pendingNextSubtitle = '';
    }
  }

  async function stopPlayback() {
    try {
      await invoke('stop_playback');
    } catch {
      /* ignore */
    }
  }

  async function switchToLuaHud() {
    menu = null;
    showInfo = false;
    try {
      await invoke('player_set_hud_mode', { mode: 'lua' });
    } catch {
      /* ignore */
    }
  }

  function triggerOverlayAction() {
    const act = overlayAction;
    if (!act) return;
    if (act.kind === 'skip') {
      const target = ps.dur > 0 ? Math.min(ps.dur, act.target + 0.05) : act.target;
      ps.pos = target;
      seekAbsolute(target, true);
      showToast(act.label);
    } else if (act.kind === 'next') {
      requestNext();
    }
  }

  function toggleMenu(kind) {
    menu = menu === kind ? null : kind;
    if (menu === 'sub' && hasEnabledSubPlugins && !subLoading && (!subData || subSearchItemKey !== currentItemKey)) {
      startSubSearch({ force: false });
    }
    revealHud();
  }

  // Seek bar pointer capture
  function fracFromPointer(event) {
    if (!seekBarEl) return 0;
    const rect = seekBarEl.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  }

  function onSeekPointerDown(event) {
    if (event.button !== 0 || !ps.dur) return;
    event.stopPropagation();
    seekBarEl?.setPointerCapture(event.pointerId);
    scrubbing = true;
    scrubFrac = fracFromPointer(event);
    hoverSeekFrac = scrubFrac;
    clearHideTimer();
    seekAbsolute(scrubFrac * ps.dur, false);
    lastDragSeekAt = performance.now();
  }

  function onSeekPointerMove(event) {
    const f = fracFromPointer(event);
    hoverSeekFrac = f;
    if (!scrubbing || !ps.dur) return;
    scrubFrac = f;
    const now = performance.now();
    if (now - lastDragSeekAt >= 50) {
      lastDragSeekAt = now;
      seekAbsolute(scrubFrac * ps.dur, false);
    }
  }

  function onSeekPointerUp(event) {
    if (!scrubbing) return;
    event.stopPropagation();
    scrubFrac = fracFromPointer(event);
    scrubbing = false;
    if (ps.dur > 0) {
      ps.pos = scrubFrac * ps.dur;
      seekAbsolute(scrubFrac * ps.dur, true);
    }
    scheduleHide();
  }

  function onVideoSurfaceClick(event) {
    if (event.button !== 0) return;
    if (menu) {
      menu = null;
      scheduleHide();
      return;
    }
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
      toggleFullscreen();
      return;
    }
    clickTimer = setTimeout(() => {
      clickTimer = null;
      togglePause();
    }, 210);
  }

  function onVideoContextMenu(event) {
    event.preventDefault();
    if (menu) {
      menu = null;
      scheduleHide();
    } else if (hudVisible) {
      clearHideTimer();
      hudVisible = false;
    } else {
      revealHud();
    }
  }

  function onVideoAuxClick(event) {
    if (event.button === 1) {
      event.preventDefault();
      togglePause();
    }
  }

  function onKeyDown(event) {
    if (!active) return;
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.target.blur?.();
        menu = null;
        scheduleHide();
      }
      return;
    }
    const key = event.key;

    if (!ps.ready || ps.loadingNext) {
      if (key === 'Escape') {
        event.preventDefault();
        stopPlayback();
      }
      return;
    }

    switch (key) {
      case ' ':
      case 'k':
      case 'K':
        event.preventDefault();
        togglePause();
        break;
      case 'Enter':
        if (!menu) {
          event.preventDefault();
          togglePause();
        }
        break;
      case 'ArrowLeft':
      case 'j':
      case 'J':
        event.preventDefault();
        seekRelative(-10);
        break;
      case 'ArrowRight':
      case 'l':
      case 'L':
        event.preventDefault();
        seekRelative(10);
        break;
      case '.':
        event.preventDefault();
        sendCmd('frame-step');
        showToast('Next frame');
        break;
      case ',':
        event.preventDefault();
        sendCmd('frame-back-step');
        showToast('Previous frame');
        break;
      case 'ArrowUp':
        event.preventDefault();
        adjustVolume(5);
        break;
      case 'ArrowDown':
        event.preventDefault();
        adjustVolume(-5);
        break;
      case 'f':
      case 'F':
        event.preventDefault();
        toggleFullscreen();
        break;
      case 'p':
      case 'P':
        event.preventDefault();
        cycleVideoMode();
        break;
      case 'm':
      case 'M':
        event.preventDefault();
        toggleMute();
        break;
      case 'n':
      case 'N':
        event.preventDefault();
        requestNext();
        break;
      case 's':
      case 'S':
        event.preventDefault();
        triggerOverlayAction();
        break;
      case 'i':
      case 'I':
        event.preventDefault();
        showInfo = !showInfo;
        revealHud();
        break;
      case 'h':
      case 'H':
        event.preventDefault();
        switchToLuaHud();
        break;
      case 'c':
      case 'C':
        event.preventDefault();
        toggleMenu('sub');
        break;
      case 'b':
      case 'B':
        event.preventDefault();
        cycleSubtitles();
        break;
      case 'a':
      case 'A':
        event.preventDefault();
        toggleMenu('audio');
        break;
      case 'v':
      case 'V':
        event.preventDefault();
        cycleAudio();
        break;
      case 'z':
        event.preventDefault();
        adjustSubDelay(-0.1);
        break;
      case 'x':
        event.preventDefault();
        adjustSubDelay(0.1);
        break;
      case 'Z':
        event.preventDefault();
        adjustSubDelay(0);
        break;
      case 'r':
        event.preventDefault();
        adjustSubPos(-5);
        break;
      case 'R':
        event.preventDefault();
        adjustSubPos(5);
        break;
      case '[':
        event.preventDefault();
        cycleSpeed(-1);
        break;
      case ']':
        event.preventDefault();
        cycleSpeed(1);
        break;
      case 'Backspace':
        event.preventDefault();
        setSpeed(1.0);
        break;
      case 'Escape':
        event.preventDefault();
        if (menu) {
          menu = null;
          scheduleHide();
        } else if (showInfo) {
          showInfo = false;
          revealHud();
        } else if (hudVisible && !ps.paused) {
          clearHideTimer();
          hudVisible = false;
        } else {
          stopPlayback();
        }
        break;
      default:
        if (key >= '0' && key <= '9' && ps.dur > 0) {
          event.preventDefault();
          const digit = Number(key);
          const target = ps.dur * (digit / 10);
          seekAbsolute(target, true);
          showToast(`Jump to ${digit * 10}% (${fmtTime(target)})`);
          revealHud();
        }
        break;
    }
  }

  // Keep theme, reduce-motion & transparency synced on the document root.
  $effect(() => {
    if (!inline || active) {
      document.documentElement.dataset.theme = meta.theme || 'mono';
      document.documentElement.classList.toggle('reduce-motion', Boolean(meta.reduceMotion));
    }
    if (inline) {
      document.documentElement.classList.toggle('hud-transparent', active);
      document.body.classList.toggle('hud-transparent', active);
    }
  });

  // Tell Rust whether HUD controls/cursor are currently visible so idle playback
  // drops to 1 Hz and hides the GDK cursor immediately (even without mouse movement).
  $effect(() => {
    if (inline && !active) return;
    const visible = Boolean(!active || !ps.ready || ps.loadingNext || !hideCursor);
    invoke('player_hud_visibility', { visible }).catch(() => {});
  });

  // Poll live telemetry at 1Hz ONLY while the Info overlay is open.
  $effect(() => {
    if (!showInfo || !active) {
      telemetry = null;
      return;
    }
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await invoke('player_get_telemetry');
        if (!cancelled) telemetry = res;
      } catch {
        /* ignore */
      }
    };
    poll();
    const id = setInterval(poll, 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  });

  function applySnapshot(snap) {
    if (!snap) return;
    syncSkipPrefs();
    active = Boolean(snap.active);
    if (snap.meta) meta = { ...meta, ...snap.meta };
    if (snap.state) ps = { ...ps, ...snap.state };
    if (Array.isArray(snap.tracks)) tracks = snap.tracks;
    if (active) revealHud();
  }

  onMount(() => {
    syncSkipPrefs();
    const onStorage = (e) => {
      if (!e.key || e.key === 'jellyfin.prefs') syncSkipPrefs();
    };
    const onPrefsUpdated = () => syncSkipPrefs();
    window.addEventListener('storage', onStorage);
    window.addEventListener('kino:prefs-updated', onPrefsUpdated);

    if (!inline) {
      document.documentElement.classList.add('hud-transparent');
      document.body.classList.add('hud-transparent');
    }

    let unsubs = [
      () => window.removeEventListener('storage', onStorage),
      () => window.removeEventListener('kino:prefs-updated', onPrefsUpdated)
    ];
    (async () => {
      try {
        const snap = await invoke('player_get_snapshot');
        applySnapshot(snap);
      } catch {
        /* ignore */
      }

      unsubs.push(
        await listen('hud-active', (e) => {
          active = Boolean(e.payload);
          menu = null;
          videoMode = 'fit';
          showInfo = false;
          dismissedNext = false;
          pendingNextTitle = '';
          pendingNextSubtitle = '';
          toastText = '';
          subLoading = false;
          subData = null;
          subSearchItemKey = '';
          addedPluginUrls = new Set();
          subQuery = '';
          subShowAll = false;
          showSubFilters = false;
          if (active) {
            syncSkipPrefs();
            autoSkippedKeys = new Set();
            dismissedSkipKeys = new Set();
            revealHud();
          } else {
            clearHideTimer();
          }
        })
      );

      unsubs.push(
        await listen('hud-meta', (e) => {
          if (e.payload) {
            const titleChanged = e.payload.title !== meta.title;
            meta = { ...meta, ...e.payload };
            if (titleChanged) {
              dismissedNext = false;
              pendingNextTitle = '';
              pendingNextSubtitle = '';
              autoSkippedKeys = new Set();
              dismissedSkipKeys = new Set();
              subLoading = false;
              subData = null;
              subSearchItemKey = '';
              addedPluginUrls = new Set();
              subQuery = '';
              subShowAll = false;
              menu = null;
            }
          }
        })
      );

      unsubs.push(
        await listen('hud-state', (e) => {
          if (!e.payload) return;
          const wasReady = ps.ready;
          const wasPaused = ps.paused;
          ps = { ...ps, ...e.payload };
          if (!wasReady && ps.ready) {
            revealHud();
          } else if (ps.paused && !wasPaused) {
            clearHideTimer();
            hudVisible = true;
          } else if (!ps.paused && wasPaused) {
            scheduleHide();
          }
        })
      );

      unsubs.push(
        await listen('hud-tracks', (e) => {
          if (Array.isArray(e.payload)) tracks = e.payload;
        })
      );

      unsubs.push(
        await listen('hud-sub-results', (e) => {
          let data = e.payload;
          if (typeof data === 'string') {
            try {
              data = JSON.parse(data);
            } catch {
              return;
            }
          }
          if (!data || (data.token && String(data.token) !== String(subToken))) return;
          subLoading = false;
          subData = data;
        })
      );
    })();

    return () => {
      clearHideTimer();
      if (toastTimer) clearTimeout(toastTimer);
      if (clickTimer) clearTimeout(clickTimer);
      for (const off of unsubs) off?.();
      if (inline) {
        document.documentElement.classList.remove('hud-transparent');
        document.body.classList.remove('hud-transparent');
      }
    };
  });
</script>

<svelte:window onkeydown={onKeyDown} />

{#if !inline || active}
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="fixed inset-0 z-[80] select-none overflow-hidden bg-transparent text-foreground"
  class:cursor-none={hideCursor}
  onpointermove={onHudPointerMove}
  oncontextmenu={onVideoContextMenu}
>
  {#if !active}
    <!-- Hidden when idle -->
  {:else if !ps.ready || ps.loadingNext}
    <!-- Cinema Loading Overlay (covers libmpv black surface while buffering/switching) -->
    <div
      class="animate-fade-in fixed inset-0 z-40 flex items-center justify-center overflow-hidden bg-background"
      role="status"
      aria-live="polite"
    >
      {#if meta.backdrop}
        <img
          src={meta.backdrop}
          alt=""
          class="pointer-events-none absolute inset-0 size-full scale-105 object-cover opacity-15 blur-xl"
        />
        <div class="pointer-events-none absolute inset-0 bg-background/70"></div>
      {/if}

      <div
        class="relative flex w-full max-w-lg flex-col items-center border-y border-border/80 px-8 py-11 text-center"
      >
        <div class="relative size-9">
          <div class="absolute inset-0 rounded-full border-[2.5px] border-foreground/12"></div>
          <div
            class="absolute inset-0 animate-spin rounded-full border-[2.5px] border-transparent border-t-primary"
          ></div>
        </div>

        <p class="label-silk mt-6 text-primary/90">
          {ps.loadingNext ? 'Loading next episode' : 'Starting playback'}
          {#if ps.loadingNext ? pendingNextSubtitle || meta.subtitle : meta.subtitle}
            &nbsp;·&nbsp;{ps.loadingNext ? pendingNextSubtitle || meta.subtitle : meta.subtitle}
          {/if}
        </p>
        <h2 class="display-title mt-3 text-4xl text-foreground sm:text-5xl">
          {(ps.loadingNext ? pendingNextTitle || meta.title : meta.title) || 'Kino'}
        </h2>

        <div class="mt-7 h-[2.5px] w-48 overflow-hidden rounded-full bg-foreground/10">
          <div class="player-scan-bar h-full w-1/3 rounded-full bg-primary"></div>
        </div>

        <button
          type="button"
          onclick={stopPlayback}
          class="mt-6 inline-flex items-center gap-2 rounded-md border border-border bg-card/70 px-3 py-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
        >
          <kbd class="rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-foreground">
            ESC
          </kbd>
          <span>Cancel playback</span>
        </button>
      </div>
    </div>
  {:else}
    <!-- Clickable transparent video surface -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div
      class="absolute inset-0 z-0"
      onclick={onVideoSurfaceClick}
      onauxclick={onVideoAuxClick}
    ></div>

    <!-- Buffering spinner -->
    {#if ps.buffering}
      <div class="pointer-events-none fixed inset-0 z-20 flex items-center justify-center">
        <div
          class="flex items-center gap-2.5 rounded-lg border border-border/80 bg-background/85 px-4 py-2.5"
        >
          <div
            class="size-4 animate-spin rounded-full border-2 border-foreground/20 border-t-primary"
          ></div>
          <span class="label-silk text-foreground/90">Buffering</span>
        </div>
      </div>
    {/if}

    <!-- OSD Toast Pill -->
    {#if toastText}
      <div
        class="pointer-events-none fixed top-20 left-1/2 z-30 -translate-x-1/2 rounded-md border border-border/90 bg-background/90 px-3.5 py-1.5 font-mono text-xs font-semibold tracking-wide text-foreground"
      >
        {toastText}
      </div>
    {/if}

    <!-- Top Bar (unmounted when hidden so WebKitGTK composites nothing idle) -->
    {#if showControlsNow}
    <header
      class="fixed inset-x-0 top-0 z-20 flex items-center justify-between gap-4 px-4 pt-4 sm:px-7 sm:pt-5"
    >
      <div class="flex min-w-0 items-center gap-3 rounded-lg border border-border/75 bg-background/82 px-3 py-2">
        <button
          type="button"
          onclick={stopPlayback}
          title="Back (Esc)"
          class="grid size-7 shrink-0 place-items-center rounded-md text-foreground/80 transition-colors hover:bg-accent/70 hover:text-foreground"
        >
          <Icon name="arrow-left" class="size-4" />
        </button>

        <div class="min-w-0 pr-1">
          <h1 class="truncate font-sans text-sm font-medium tracking-tight text-foreground">
            {meta.title || 'Now Playing'}
          </h1>
          {#if meta.subtitle}
            <p class="truncate font-mono text-[11px] text-muted-foreground">{meta.subtitle}</p>
          {/if}
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-1.5 rounded-lg border border-border/75 bg-background/82 p-1">
        <button
          type="button"
          onclick={cycleVideoMode}
          title="Scaling: Fit / Fill / Stretch (P)"
          class="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 font-mono text-[11px] font-semibold transition-colors {videoMode !== 'fit'
            ? 'bg-primary/15 text-primary'
            : 'text-foreground/80 hover:bg-accent/70 hover:text-foreground'}"
        >
          <span>{VIDEO_MODES.find((m) => m.id === videoMode)?.label || 'Fit'}</span>
        </button>
        <button
          type="button"
          onclick={() => {
            showInfo = !showInfo;
            revealHud();
          }}
          title="Stream Info (I)"
          class="grid size-7 place-items-center rounded-md transition-colors {showInfo
            ? 'bg-primary/15 text-primary'
            : 'text-foreground/80 hover:bg-accent/70 hover:text-foreground'}"
        >
          <Icon name="info" class="size-3.5" />
        </button>
      </div>
    </header>
    {/if}

    <!-- Stream Telemetry / Info Overlay -->
    {#if showInfo}
      <aside
        class="fixed top-16 right-5 z-30 w-80 rounded-lg border border-border/90 bg-background/92 p-4 sm:right-7 sm:top-[4.5rem]"
      >
        <div class="mb-3 flex items-center justify-between border-b border-border/70 pb-2">
          <span class="label-silk text-primary">Stream Telemetry</span>
          <button
            type="button"
            onclick={() => (showInfo = false)}
            class="grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label="Close telemetry"
          >
            <Icon name="x" class="size-3.5" />
          </button>
        </div>

        <div class="space-y-3 font-mono text-[11px]">
          <div>
            <p class="label-silk mb-1.5 text-[9px] text-muted-foreground">Stream</p>
            <dl class="space-y-1">
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Mode</dt>
                <dd class="truncate text-right text-foreground">
                  {telemetry?.mode || meta.playbackMode || 'Direct Play'}
                </dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Video</dt>
                <dd class="truncate text-right text-foreground">
                  {#if telemetry?.videoWidth}
                    {telemetry.videoWidth}×{telemetry.videoHeight}
                    {telemetry.videoCodec ? ` · ${telemetry.videoCodec.toUpperCase()}` : ''}
                    {telemetry.isHdr ? ' · HDR' : ''}
                  {:else}
                    —
                  {/if}
                </dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Decoder</dt>
                <dd class="truncate text-right text-foreground">
                  {telemetry?.hwdecCurrent && telemetry.hwdecCurrent !== 'no'
                    ? `HW · ${telemetry.hwdecCurrent}`
                    : 'Software'}
                </dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Frame Rate</dt>
                <dd class="text-right text-foreground">
                  {telemetry?.fps > 0 ? `${telemetry.fps.toFixed(2)} fps` : '—'}
                </dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Audio</dt>
                <dd class="truncate text-right text-foreground">
                  {#if telemetry?.audioCodec}
                    {telemetry.audioCodec.toUpperCase()}
                    {telemetry.audioChannels ? ` · ${telemetry.audioChannels}` : ''}
                    {telemetry.audioSampleRate ? ` · ${Math.round(telemetry.audioSampleRate / 1000)} kHz` : ''}
                  {:else}
                    {currentTrackLabel('audio')}
                  {/if}
                </dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Subtitles</dt>
                <dd class="truncate text-right text-foreground">{currentTrackLabel('sub')}</dd>
              </div>
            </dl>
          </div>

          <div class="border-t border-border/70 pt-2.5">
            <p class="label-silk mb-1.5 text-[9px] text-muted-foreground">Engine</p>
            <dl class="space-y-1">
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Buffer</dt>
                <dd class="text-right text-foreground">
                  {(telemetry?.cacheDur ?? ps.cacheDur ?? 0).toFixed(1)}s cached
                </dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Dropped</dt>
                <dd class="text-right text-foreground">{telemetry?.droppedFrames ?? 0} frames</dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">A/V Sync</dt>
                <dd class="text-right text-foreground">
                  {((telemetry?.avsync ?? 0) * 1000 >= 0 ? '+' : '')}{((telemetry?.avsync ?? 0) * 1000).toFixed(1)} ms
                </dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Speed</dt>
                <dd class="text-right text-foreground">{speedLabel(ps.speed)}</dd>
              </div>
              <div class="flex justify-between gap-2">
                <dt class="text-muted-foreground">Sub Delay</dt>
                <dd class="text-right text-foreground">
                  {ps.subDelay >= 0 ? '+' : ''}{(ps.subDelay || 0).toFixed(1)}s
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </aside>
    {/if}

    <!-- Contextual Skip Intro / Recap / Up Next Floating Card (visible even when HUD is hidden) -->
    {#if overlayAction && !menu}
      <div
        class="fixed right-5 z-20 transition-all duration-200 sm:right-7"
        style="bottom: {showControlsNow ? '7.5rem' : '2rem'};"
      >
        {#if overlayAction.kind === 'skip'}
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              onclick={triggerOverlayAction}
              class="flex items-center gap-2 rounded-md border border-primary/70 bg-background/90 px-4 py-2.5 font-mono text-xs font-semibold tracking-wider text-foreground uppercase transition-colors hover:bg-primary hover:text-primary-foreground"
            >
              <Icon name="skip-forward" class="size-3.5" />
              <span>{overlayAction.label}</span>
              <kbd class="ml-1 rounded-sm bg-foreground/15 px-1.5 py-0.5 text-[10px]">S</kbd>
            </button>
            <button
              type="button"
              onclick={() => dismissSkipKey(overlayAction.key)}
              class="grid size-9 place-items-center rounded-md border border-border/80 bg-background/85 text-muted-foreground transition-colors hover:text-foreground"
              aria-label="Dismiss {overlayAction.label}"
              title="Dismiss"
            >
              <Icon name="x" class="size-3.5" />
            </button>
          </div>
        {:else}
          <div
            class="flex w-72 items-center gap-3 rounded-lg border border-border/90 bg-background/92 p-3.5"
          >
            <div class="min-w-0 flex-1">
              <p class="label-silk text-primary">Up Next</p>
              <p class="mt-1 truncate text-sm font-semibold text-foreground">
                {overlayAction.title}
              </p>
              {#if overlayAction.subtitle}
                <p class="truncate font-mono text-[11px] text-muted-foreground">
                  {overlayAction.subtitle}
                </p>
              {/if}
              <div class="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onclick={requestNext}
                  class="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 font-mono text-[11px] font-semibold text-primary-foreground transition-opacity hover:opacity-90"
                >
                  <Icon name="play" class="size-3" />
                  <span>Play Next</span>
                </button>
                <button
                  type="button"
                  onclick={() => (dismissedNext = true)}
                  class="rounded-md border border-border px-2 py-1.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        {/if}
      </div>
    {/if}

    <!-- Popover Menus (Subtitles / Audio / Speed) -->
    {#if menu}
      <div
        class="fixed right-5 bottom-[7.25rem] z-30 flex max-h-[min(32rem,calc(100vh-11rem))] w-[min(22rem,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-lg border border-border/85 bg-background/95 shadow-2xl sm:right-7"
      >
        <div class="flex items-center justify-between border-b border-border/80 px-3.5 py-2.5">
          <div class="flex items-center gap-2">
            <span class="label-silk text-primary">
              {menu === 'sub'
                ? 'Subtitles'
                : menu === 'audio'
                  ? 'Audio Tracks'
                  : 'Playback Speed'}
            </span>
            {#if menu === 'sub' && totalHiddenSubs > 0}
              <button
                type="button"
                onclick={() => (subShowAll = !subShowAll)}
                class="rounded-sm border border-border/80 bg-card px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:border-primary/60 hover:text-foreground"
              >
                {subShowAll ? 'Filtered' : `+${totalHiddenSubs} hidden`}
              </button>
            {/if}
          </div>
          <div class="flex items-center gap-1">
            {#if menu === 'sub'}
              <button
                type="button"
                onclick={() => (showSubFilters = !showSubFilters)}
                title="Include / Exclude subtitle filters"
                aria-label="Subtitle filters"
                class="relative grid size-6 place-items-center rounded-sm transition-colors {showSubFilters || subFiltersActive
                  ? 'bg-primary/15 text-primary'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
              >
                <Icon name="sliders" class="size-3.5" />
                {#if subFiltersActive}
                  <span class="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary"></span>
                {/if}
              </button>
            {/if}
            <button
              type="button"
              onclick={() => (menu = null)}
              class="grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label="Close menu"
            >
              <Icon name="x" class="size-3.5" />
            </button>
          </div>
        </div>

        {#if menu === 'sub' && showSubFilters}
          <div class="space-y-2 border-b border-border/80 bg-card/70 px-3 py-2.5 text-[11px]">
            <div class="flex items-center gap-1.5">
              <div class="relative flex-1">
                <Icon
                  name="search"
                  class="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground"
                />
                <input
                  type="text"
                  bind:value={subQuery}
                  placeholder="Filter by language or title…"
                  class="h-7 w-full rounded-md border border-border bg-background pr-2 pl-6.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                />
              </div>
              {#if subFiltersActive || subQuery}
                <button
                  type="button"
                  onclick={resetSubFilters}
                  title="Reset subtitle filters"
                  class="rounded-md border border-border bg-background px-2 py-1 font-mono text-[10px] text-muted-foreground hover:border-primary/60 hover:text-foreground"
                >
                  Reset
                </button>
              {/if}
            </div>

            <div class="flex flex-wrap gap-1">
              <button
                type="button"
                onclick={() => updateSubFilterPrefs({ excludeHI: !subFilterPrefs.excludeHI })}
                class="rounded-sm border px-2 py-0.5 font-mono text-[10px] transition-colors {subFilterPrefs.excludeHI
                  ? 'border-destructive/70 bg-destructive/15 text-destructive'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'}"
              >
                {subFilterPrefs.excludeHI ? '✕ ' : ''}No SDH/HI
              </button>
              <button
                type="button"
                onclick={() => updateSubFilterPrefs({ excludeForced: !subFilterPrefs.excludeForced })}
                class="rounded-sm border px-2 py-0.5 font-mono text-[10px] transition-colors {subFilterPrefs.excludeForced
                  ? 'border-destructive/70 bg-destructive/15 text-destructive'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'}"
              >
                {subFilterPrefs.excludeForced ? '✕ ' : ''}No Forced
              </button>
              <button
                type="button"
                onclick={() => updateSubFilterPrefs({ excludeCommentary: !subFilterPrefs.excludeCommentary })}
                class="rounded-sm border px-2 py-0.5 font-mono text-[10px] transition-colors {subFilterPrefs.excludeCommentary
                  ? 'border-destructive/70 bg-destructive/15 text-destructive'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'}"
              >
                {subFilterPrefs.excludeCommentary ? '✕ ' : ''}No Commentary
              </button>
            </div>

            {#if availableSubLangs.length > 0}
              <div>
                <p class="mb-1 text-[10px] text-muted-foreground">
                  Languages (click: Include ✓ · Exclude ✕)
                </p>
                <div class="flex max-h-20 flex-wrap gap-1 overflow-y-auto">
                  {#each availableSubLangs as lang (lang.code)}
                    {@const isInc = subFilterPrefs.includeLangs.includes(lang.code)}
                    {@const isExc = subFilterPrefs.excludeLangs.includes(lang.code)}
                    <button
                      type="button"
                      onclick={() => cycleLangFilter(lang.code)}
                      class="rounded-sm border px-1.5 py-0.5 text-[10px] font-medium transition-colors {isInc
                        ? 'border-primary bg-primary/15 text-primary'
                        : isExc
                          ? 'border-destructive/70 bg-destructive/15 text-destructive'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground'}"
                    >
                      {isInc ? '✓ ' : isExc ? '✕ ' : ''}{lang.label}
                    </button>
                  {/each}
                </div>
              </div>
            {/if}
          </div>
        {/if}

        <div class="flex-1 overflow-y-auto p-1.5">
          {#if menu === 'sub'}
            <button
              type="button"
              onclick={() => selectSub('no')}
              class="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors {ps.sid === 'no' || !ps.sid
                ? 'bg-primary/15 text-primary'
                : 'text-foreground hover:bg-accent/70'}"
            >
              <span class="font-medium">Off</span>
              {#if ps.sid === 'no' || !ps.sid}
                <Icon name="check" class="size-3.5 text-primary" />
              {/if}
            </button>
            {#each filteredSubTracks.visible as track (track.id)}
              {@const parts = formatTrackParts(track)}
              {@const isSel = String(track.id) === String(ps.sid)}
              <button
                type="button"
                onclick={() => selectSub(track.id)}
                class="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors {isSel
                  ? 'bg-primary/15 text-primary'
                  : 'text-foreground hover:bg-accent/70'}"
              >
                <div class="min-w-0 flex-1">
                  <div class="truncate font-medium">{parts.label}</div>
                  {#if parts.meta}
                    <div class="truncate font-mono text-[10px] text-muted-foreground">
                      {parts.meta}
                    </div>
                  {/if}
                </div>
                {#if isSel}
                  <Icon name="check" class="size-3.5 shrink-0 text-primary" />
                {/if}
              </button>
            {/each}
            {#if subTracks.length > 0 && filteredSubTracks.visible.length === 0}
              <p class="px-2.5 py-2 text-[11px] text-muted-foreground">
                All {subTracks.length} video tracks hidden by filters.
              </p>
            {/if}

            <!-- Plugin subtitles directly available in the Subtitles modal -->
            <div class="mt-2 border-t border-border/70 pt-2">
              <div class="flex items-center justify-between px-2.5 pb-1">
                <span class="label-silk flex items-center gap-1.5 text-[9px] text-muted-foreground">
                  <Icon name="plug" class="size-3 text-primary/80" />
                  Plugin Subtitles
                  {#if filteredPluginSubs.visible.length > 0}
                    <span class="text-foreground/70">({filteredPluginSubs.visible.length})</span>
                  {/if}
                </span>
                {#if hasEnabledSubPlugins}
                  <button
                    type="button"
                    onclick={() => startSubSearch({ force: true })}
                    disabled={subLoading}
                    title="Refresh plugin subtitles"
                    class="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
                  >
                    <Icon name="refresh" class="size-3 {subLoading ? 'animate-spin' : ''}" />
                  </button>
                {/if}
              </div>

              {#if !hasEnabledSubPlugins}
                <p class="px-2.5 py-2 text-[11px] text-muted-foreground">
                  Add subtitle plugins in Settings → Subtitles.
                </p>
              {:else if subLoading}
                <div class="flex items-center gap-2 px-2.5 py-3 font-mono text-[11px] text-muted-foreground">
                  <div class="size-3 animate-spin rounded-full border-2 border-foreground/20 border-t-primary"></div>
                  <span>Searching plugins…</span>
                </div>
              {:else if filteredPluginSubs.visible.length > 0}
                {#each filteredPluginSubs.visible as res, idx (res.url || idx)}
                  {@const isAdded = addedPluginUrls.has(res.url)}
                  <button
                    type="button"
                    onclick={() => pickExternalSubtitle(res)}
                    class="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors {isAdded
                      ? 'bg-primary/10 text-primary'
                      : 'text-foreground hover:bg-accent/70'}"
                  >
                    <div class="min-w-0 flex-1">
                      {#if idx === 0 && (res.matchScore || 0) >= 20}
                        <span class="mb-0.5 inline-block rounded-sm bg-primary/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-primary">
                          Best match
                        </span>
                      {/if}
                      <div class="whitespace-normal break-words font-medium leading-snug">{res.label || 'Subtitle'}</div>
                      {#if res.meta}
                        <div class="mt-0.5 whitespace-normal break-words font-mono text-[10px] leading-snug text-muted-foreground">{res.meta}</div>
                      {/if}
                    </div>
                    {#if isAdded}
                      <Icon name="check" class="size-3.5 shrink-0 text-primary" />
                    {:else}
                      <span class="label-silk shrink-0 text-[9px] text-primary/80">USE</span>
                    {/if}
                  </button>
                {/each}
              {:else if rawPluginSubs.length > 0}
                <p class="px-2.5 py-2 text-[11px] text-muted-foreground">
                  All {rawPluginSubs.length} plugin subtitles hidden by filters.
                </p>
              {:else}
                <p class="px-2.5 py-2 font-mono text-[11px] text-muted-foreground">
                  {subData?.message || 'No plugin subtitles found.'}
                </p>
              {/if}
            </div>
          {:else if menu === 'audio'}
            {#if audioTracks.length === 0}
              <p class="px-3 py-5 text-center font-mono text-xs text-muted-foreground">
                No audio tracks
              </p>
            {:else}
              {#each audioTracks as track (track.id)}
                {@const parts = formatTrackParts(track)}
                {@const isSel = String(track.id) === String(ps.aid)}
                <button
                  type="button"
                  onclick={() => selectAudio(track.id)}
                  class="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors {isSel
                    ? 'bg-primary/15 text-primary'
                    : 'text-foreground hover:bg-accent/70'}"
                >
                  <div class="min-w-0 flex-1">
                    <div class="truncate font-medium">{parts.label}</div>
                    {#if parts.meta}
                      <div class="truncate font-mono text-[10px] text-muted-foreground">
                        {parts.meta}
                      </div>
                    {/if}
                  </div>
                  {#if isSel}
                    <Icon name="check" class="size-3.5 shrink-0 text-primary" />
                  {/if}
                </button>
              {/each}
            {/if}
          {:else if menu === 'speed'}
            {#each SPEEDS as sp (sp)}
              {@const isSel = Math.abs(ps.speed - sp) < 0.01}
              <button
                type="button"
                onclick={() => {
                  setSpeed(sp);
                  menu = null;
                }}
                class="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left font-mono text-xs transition-colors {isSel
                  ? 'bg-primary/15 text-primary'
                  : 'text-foreground hover:bg-accent/70'}"
              >
                <span>{speedLabel(sp)}{sp === 1.0 ? ' · Normal' : ''}</span>
                {#if isSel}
                  <Icon name="check" class="size-3.5 text-primary" />
                {/if}
              </button>
            {/each}
          {/if}
        </div>

        {#if menu === 'sub'}
          <div class="space-y-1.5 border-t border-border/80 bg-card/60 px-3 py-2.5 font-mono text-[11px]">
            <div class="flex items-center justify-between">
              <span class="text-muted-foreground">Size</span>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  onclick={() => adjustSubScale(-0.1)}
                  class="rounded-sm border border-border bg-background px-2 py-0.5 hover:border-primary/60"
                >
                  −
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubScale(0)}
                  title="Reset size"
                  class="w-12 rounded-sm border border-border bg-background py-0.5 text-center hover:border-primary/60"
                >
                  {Math.round((ps.subScale || 0.6) * 100)}%
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubScale(0.1)}
                  class="rounded-sm border border-border bg-background px-2 py-0.5 hover:border-primary/60"
                >
                  +
                </button>
              </div>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-muted-foreground">Position</span>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  onclick={() => adjustSubPos(-5)}
                  title="Move subtitles up (r)"
                  class="rounded-sm border border-border bg-background px-2 py-0.5 hover:border-primary/60"
                >
                  ↑
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubPos(0)}
                  title="Reset position"
                  class="w-12 rounded-sm border border-border bg-background py-0.5 text-center hover:border-primary/60"
                >
                  {Math.round(ps.subPos ?? 85)}%
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubPos(5)}
                  title="Move subtitles down (Shift+R)"
                  class="rounded-sm border border-border bg-background px-2 py-0.5 hover:border-primary/60"
                >
                  ↓
                </button>
              </div>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-muted-foreground">Delay</span>
              <div class="flex items-center gap-1">
                <button
                  type="button"
                  onclick={() => adjustSubDelay(-0.1)}
                  class="rounded-sm border border-border bg-background px-2 py-0.5 hover:border-primary/60"
                >
                  −
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubDelay(0)}
                  title="Reset delay (Shift+Z)"
                  class="w-12 rounded-sm border border-border bg-background py-0.5 text-center hover:border-primary/60"
                >
                  {ps.subDelay >= 0 ? '+' : ''}{(ps.subDelay || 0).toFixed(1)}s
                </button>
                <button
                  type="button"
                  onclick={() => adjustSubDelay(0.1)}
                  class="rounded-sm border border-border bg-background px-2 py-0.5 hover:border-primary/60"
                >
                  +
                </button>
              </div>
            </div>
          </div>
        {/if}
      </div>
    {/if}

    <!-- Floating Bottom Cinema Dock (unmounted when hidden) -->
    {#if showControlsNow}
    <footer
      class="fixed inset-x-4 bottom-3 z-20 sm:inset-x-7 sm:bottom-5"
    >
      <div
        class="rounded-lg border border-border/85 bg-background/88 px-3.5 pt-2 pb-3 sm:px-4 sm:pt-2.5 sm:pb-3.5"
      >
        <!-- Seek Bar -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          bind:this={seekBarEl}
          class="group relative flex h-5 cursor-pointer items-center"
          onpointerdown={onSeekPointerDown}
          onpointermove={onSeekPointerMove}
          onpointerup={onSeekPointerUp}
          onpointerleave={() => {
            if (!scrubbing) hoverSeekFrac = null;
          }}
        >
          {#if hoverSeekFrac !== null && ps.dur > 0}
            <div
              class="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-sm border border-border/90 bg-background/95 px-2 py-0.5 font-mono text-[10px] font-semibold whitespace-nowrap text-foreground"
              style="left: {Math.max(4, Math.min(96, hoverSeekFrac * 100))}%;"
            >
              {fmtTime(hoverSeekFrac * ps.dur)}
              {#if hoveredSegment}
                <span class="ml-1 text-primary">· {hoveredSegment}</span>
              {/if}
            </div>
          {/if}

          <div class="relative h-1 w-full overflow-hidden rounded-full bg-foreground/15 transition-all group-hover:h-1.5">
            <!-- Buffered cache -->
            <div
              class="absolute inset-y-0 left-0 bg-foreground/25"
              style="width: {bufferedPct}%;"
            ></div>
            <!-- Segments (intro/recap/outro markers) -->
            {#if ps.dur > 0}
              {#each meta.segments || [] as seg, idx (idx)}
                {@const left = Math.max(0, Math.min(100, (seg.start / ps.dur) * 100))}
                {@const width = Math.max(0.5, Math.min(100 - left, ((seg.end - seg.start) / ps.dur) * 100))}
                <div
                  class="absolute inset-y-0 bg-primary/40"
                  style="left: {left}%; width: {width}%;"
                ></div>
              {/each}
            {/if}
            <!-- Played progress -->
            <div
              class="absolute inset-y-0 left-0 bg-primary"
              style="width: {progressPct}%;"
            ></div>
          </div>

          <!-- Seek Thumb -->
          <div
            class="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary transition-transform {scrubbing
              ? 'scale-125'
              : 'scale-0 group-hover:scale-100'}"
            style="left: {progressPct}%;"
          ></div>
        </div>

        <!-- Transport & Controls Row -->
        <div class="mt-1.5 flex items-center justify-between gap-2">
          <!-- Left: Play/Pause, Skip, Next, Volume, Time -->
          <div class="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onclick={togglePause}
              title={ps.paused ? 'Play (Space)' : 'Pause (Space)'}
              class="grid size-9 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Icon name={ps.paused ? 'play' : 'pause'} class="size-4" />
            </button>

            {#if !ps.mini}
              <button
                type="button"
                onclick={() => seekRelative(-10)}
                title="Back 10s (Left)"
                class="grid size-8 shrink-0 place-items-center rounded-md border border-transparent font-mono text-[11px] font-semibold text-muted-foreground transition-colors hover:border-border hover:bg-accent/60 hover:text-foreground"
              >
                -10
              </button>
              <button
                type="button"
                onclick={() => seekRelative(10)}
                title="Forward 10s (Right)"
                class="grid size-8 shrink-0 place-items-center rounded-md border border-transparent font-mono text-[11px] font-semibold text-muted-foreground transition-colors hover:border-border hover:bg-accent/60 hover:text-foreground"
              >
                +10
              </button>
            {/if}

            {#if meta.hasNext}
              <button
                type="button"
                onclick={requestNext}
                title={meta.nextTitle ? `Next: ${meta.nextTitle} (N)` : 'Next Episode (N)'}
                aria-label="Next Episode"
                class="grid size-8 shrink-0 place-items-center rounded-md border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-accent/60 hover:text-foreground"
              >
                <Icon name="skip-forward" class="size-4" />
              </button>
            {/if}

            <!-- Volume -->
            <div
              class="flex items-center gap-1.5"
              onwheel={(e) => {
                e.preventDefault();
                adjustVolume(e.deltaY < 0 ? 5 : -5);
              }}
            >
              <button
                type="button"
                onclick={toggleMute}
                title="Mute (M)"
                class="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
              >
                <Icon name={ps.muted || ps.volume <= 0 ? 'volume-x' : 'volume'} class="size-4" />
              </button>
              {#if !ps.mini}
                <input
                  type="range"
                  min="0"
                  max="150"
                  value={ps.muted ? 0 : Math.round(ps.volume)}
                  oninput={(e) => setVolumeExact(Number(e.currentTarget.value))}
                  aria-label="Volume"
                  class="hidden h-1 w-20 cursor-pointer accent-primary sm:block"
                />
              {/if}
            </div>

            <!-- Timecode -->
            <button
              type="button"
              onclick={() => (showRemaining = !showRemaining)}
              title="Toggle remaining time"
              class="ml-1 truncate rounded-sm px-1.5 py-1 font-mono text-[11px] text-foreground/90 hover:bg-accent/50"
            >
              <span>{showRemaining && ps.dur > 0 ? `-${fmtTime(Math.max(0, ps.dur - effectivePos))}` : fmtTime(effectivePos)}</span>
              {#if ps.dur > 0}
                <span class="text-muted-foreground"> / {fmtTime(ps.dur)}</span>
              {/if}
            </button>
          </div>

          <!-- Right: Speed, Audio, Subtitles, Fullscreen -->
          <div class="flex shrink-0 items-center gap-1">
            {#if !ps.mini}
              <button
                type="button"
                onclick={() => toggleMenu('speed')}
                title="Playback Speed ([ / ])"
                class="h-8 rounded-md border px-2 font-mono text-[11px] font-semibold transition-colors {menu === 'speed' || Math.abs(ps.speed - 1) > 0.01
                  ? 'border-primary/60 bg-primary/15 text-primary'
                  : 'border-transparent text-muted-foreground hover:border-border hover:bg-accent/60 hover:text-foreground'}"
              >
                {speedLabel(ps.speed)}
              </button>

              <button
                type="button"
                onclick={() => toggleMenu('audio')}
                title="Audio Tracks (A)"
                class="grid size-8 place-items-center rounded-md border transition-colors {menu === 'audio'
                  ? 'border-primary/60 bg-primary/15 text-primary'
                  : 'border-transparent text-muted-foreground hover:border-border hover:bg-accent/60 hover:text-foreground'}"
              >
                <Icon name="audio" class="size-4" />
              </button>

              <button
                type="button"
                onclick={() => toggleMenu('sub')}
                title="Subtitles (C)"
                class="grid size-8 place-items-center rounded-md border transition-colors {menu === 'sub' || menu === 'subadd' || (ps.sid && ps.sid !== 'no' && ps.sid !== 'false')
                  ? 'border-primary/60 bg-primary/15 text-primary'
                  : 'border-transparent text-muted-foreground hover:border-border hover:bg-accent/60 hover:text-foreground'}"
              >
                <Icon name="captions" class="size-4" />
              </button>
            {/if}

            <button
              type="button"
              onclick={toggleFullscreen}
              title="Fullscreen (F)"
              class="grid size-8 place-items-center rounded-md border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-accent/60 hover:text-foreground"
            >
              <Icon name={ps.fullscreen ? 'minimize' : 'maximize'} class="size-4" />
            </button>
          </div>
        </div>
      </div>
    </footer>
    {/if}
  {/if}
</div>
{/if}

<style>
  @keyframes player-scan {
    0% {
      transform: translateX(-110%);
    }
    50% {
      transform: translateX(210%);
    }
    100% {
      transform: translateX(-110%);
    }
  }
  .player-scan-bar {
    animation: player-scan 1.9s ease-in-out infinite;
  }
</style>
