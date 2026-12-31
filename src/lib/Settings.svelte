<script>
  import { untrack } from 'svelte';
  import {
    ui,
    HOME_SECTION_CATALOG,
    defaultHomeSections,
    normalizeHomeSections,
    resolveSubScale,
    resolveSubPos,
    DEFAULT_SUB_SCALE,
    DEFAULT_SUB_POS,
    savePrefs,
    notify
  } from './state.svelte.js';
  import { cacheClear } from './cache.js';
  import {
    updates,
    checkForUpdates,
    installUpdate,
    restartApp,
    openReleasePage
  } from './updates.svelte.js';
  import { isAndroid, isMobile, useWebPlayer } from './tauri.js';
  import { hostOf } from './format.js';
  import { profileColorFor, profileIdOf, serverTypeLabel } from './session.js';
  import { clearProfileWatchHistory, getProfileStats, recentSearchesKey } from './profileData.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';
  import Switch from './ui/Switch.svelte';
  import Select from './ui/Select.svelte';
  import ArrSettingsSection from './ArrSettingsSection.svelte';
  import { THEMES } from './themes.js';
  import {
    fetchSubtitleManifest,
    SUBTITLE_LANGUAGES,
    normalizeSubtitleFilters,
    hasActiveSubtitleFilters,
    parseKeywordList
  } from './subtitles.js';
  import {
    getIntroSkipperStatus,
    getIntroSkipperScanStatus,
    installIntroSkipper,
    restartJellyfinServer,
    runIntroSkipperScan
  } from './api.js';

  let {
    session,
    profiles = [],
    onlogout,
    onswitchprofile = null,
    onopenprofiles = null,
    onremoveprofile = null
  } = $props();

  let clearing = $state(false);
  let pluginUrl = $state('');
  let addingPlugin = $state(false);
  let showAllSubLangs = $state(false);
  let includeKeywordsText = $state(
    Array.isArray(ui.prefs.subtitleIncludeKeywords) ? ui.prefs.subtitleIncludeKeywords.join(', ') : ''
  );
  let excludeKeywordsText = $state(
    Array.isArray(ui.prefs.subtitleExcludeKeywords) ? ui.prefs.subtitleExcludeKeywords.join(', ') : ''
  );

  const subFilters = $derived(normalizeSubtitleFilters(ui.prefs));
  const subFiltersActive = $derived(hasActiveSubtitleFilters(ui.prefs));
  const displayedSubLangs = $derived(
    showAllSubLangs ? SUBTITLE_LANGUAGES : SUBTITLE_LANGUAGES.slice(0, 14)
  );

  function toggleIncludeLang(code) {
    const cur = new Set(subFilters.includeLangs);
    if (cur.has(code)) cur.delete(code);
    else cur.add(code);
    ui.prefs.subtitleIncludeLangs = [...cur];
    if (cur.has(code)) {
      ui.prefs.subtitleExcludeLangs = subFilters.excludeLangs.filter((c) => c !== code);
    }
    savePrefs();
  }

  function toggleExcludeLang(code) {
    const cur = new Set(subFilters.excludeLangs);
    if (cur.has(code)) cur.delete(code);
    else cur.add(code);
    ui.prefs.subtitleExcludeLangs = [...cur];
    if (cur.has(code)) {
      ui.prefs.subtitleIncludeLangs = subFilters.includeLangs.filter((c) => c !== code);
    }
    savePrefs();
  }

  function commitSubtitleKeywords() {
    ui.prefs.subtitleIncludeKeywords = parseKeywordList(includeKeywordsText);
    ui.prefs.subtitleExcludeKeywords = parseKeywordList(excludeKeywordsText);
    includeKeywordsText = ui.prefs.subtitleIncludeKeywords.join(', ');
    excludeKeywordsText = ui.prefs.subtitleExcludeKeywords.join(', ');
    savePrefs();
  }

  function resetSubtitleFilters() {
    ui.prefs.subtitleIncludeLangs = [];
    ui.prefs.subtitleExcludeLangs = [];
    ui.prefs.subtitleExcludeHearingImpaired = false;
    ui.prefs.subtitleExcludeForced = false;
    ui.prefs.subtitleExcludeCommentary = false;
    ui.prefs.subtitleIncludeKeywords = [];
    ui.prefs.subtitleExcludeKeywords = [];
    includeKeywordsText = '';
    excludeKeywordsText = '';
    savePrefs();
    notify('Subtitle filters reset', 'info');
  }

  const isJellyfin = $derived(!session?.type || session.type === 'jellyfin');
  let introSkipper = $state({ loading: false, installed: false, active: false, restartRequired: false, adminRequired: false, version: '', scanTask: null, error: '' });
  let introSkipperBusy = $state('');

  const isIntroScanning = $derived(
    introSkipperBusy === 'scanning' ||
      introSkipper.scanTask?.state === 'Running' ||
      introSkipper.scanTask?.state === 'Cancelling'
  );
  const introScanProgress = $derived(
    typeof introSkipper.scanTask?.progress === 'number' ? introSkipper.scanTask.progress : null
  );

  function formatScanPct(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '';
    return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`;
  }

  async function refreshIntroSkipper({ silent = false } = {}) {
    if (!session || !isJellyfin) return;
    if (!silent) {
      introSkipper.loading = true;
      introSkipper.error = '';
    }
    try {
      const res = await getIntroSkipperStatus(session);
      introSkipper = {
        loading: false,
        installed: Boolean(res.installed),
        active: Boolean(res.active),
        restartRequired: Boolean(res.restartRequired),
        adminRequired: Boolean(res.adminRequired),
        version: res.version || '',
        scanTask: res.scanTask || null,
        error: ''
      };
    } catch (err) {
      if (!silent) {
        introSkipper = {
          ...introSkipper,
          loading: false,
          error: String(err?.message ?? err)
        };
      }
    }
  }

  let lastIntroSkipperKey = '';
  $effect(() => {
    const key = session && isJellyfin ? `${session.server}|${session.userId}` : '';
    if (!key || key === lastIntroSkipperKey) return;
    lastIntroSkipperKey = key;
    untrack(() => {
      refreshIntroSkipper();
    });
  });

  // Live-poll Jellyfin scheduled task progress while an Intro Skipper scan is active.
  $effect(() => {
    const activeSession = session;
    const taskState = introSkipper.scanTask?.state;
    const shouldPoll =
      Boolean(activeSession) &&
      isJellyfin &&
      introSkipper.active &&
      (taskState === 'Running' || taskState === 'Cancelling');
    if (!shouldPoll) return;

    let cancelled = false;
    let inFlight = false;

    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const task = await getIntroSkipperScanStatus(activeSession);
        if (cancelled) return;
        const wasRunning =
          introSkipper.scanTask?.state === 'Running' ||
          introSkipper.scanTask?.state === 'Cancelling';
        introSkipper.scanTask = task;
        if (wasRunning && task?.state !== 'Running' && task?.state !== 'Cancelling') {
          notify('Intro Skipper scan complete', 'success');
        }
      } catch {
        /* non-fatal during polling */
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(poll, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  });

  async function handleInstallIntroSkipper() {
    if (!session || introSkipperBusy) return;
    introSkipperBusy = 'installing';
    try {
      const res = await installIntroSkipper(session);
      notify(`Installed ${res.name}${res.version ? ` v${res.version}` : ''}. Restart Jellyfin to activate.`, 'success');
      await refreshIntroSkipper();
    } catch (err) {
      notify(`Could not install Intro Skipper: ${err?.message ?? err}`, 'error');
    } finally {
      introSkipperBusy = '';
    }
  }

  async function handleRestartJellyfin() {
    if (!session || introSkipperBusy) return;
    introSkipperBusy = 'restarting';
    try {
      await restartJellyfinServer(session);
      notify('Jellyfin is restarting — checking again in a few seconds…', 'info');
      setTimeout(() => {
        refreshIntroSkipper();
      }, 6000);
    } catch (err) {
      notify(`Could not restart Jellyfin: ${err?.message ?? err}`, 'error');
    } finally {
      introSkipperBusy = '';
    }
  }

  async function handleRunIntroScan() {
    if (!session || introSkipperBusy) return;
    introSkipperBusy = 'scanning';
    try {
      const res = await runIntroSkipperScan(session);
      notify(`Started "${res.name}" on Jellyfin`, 'success');
      introSkipper.scanTask = {
        id: res.id,
        name: res.name,
        state: 'Running',
        progress: 0
      };
    } catch (err) {
      notify(`Could not start segment scan: ${err?.message ?? err}`, 'error');
    } finally {
      introSkipperBusy = '';
    }
  }

  const subtitlePlugins = $derived(
    Array.isArray(ui.prefs.subtitlePlugins) ? ui.prefs.subtitlePlugins : []
  );

  const sectionCatalogById = Object.fromEntries(HOME_SECTION_CATALOG.map((s) => [s.id, s]));
  const homeSections = $derived(normalizeHomeSections(ui.prefs.homeSections));
  const homeRowSections = $derived(homeSections.filter((s) => s.id !== 'hero'));

  function updateHomeSections(next) {
    ui.prefs.homeSections = normalizeHomeSections(next);
    savePrefs();
  }

  function toggleHomeSection(id, enabled) {
    updateHomeSections(
      homeSections.map((s) => (s.id === id ? { ...s, enabled: Boolean(enabled) } : s))
    );
  }

  function moveHomeRowSection(id, delta) {
    const heroEntry = homeSections.find((s) => s.id === 'hero') ?? { id: 'hero', enabled: true };
    const rows = [...homeRowSections];
    const idx = rows.findIndex((s) => s.id === id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= rows.length) return;
    [rows[idx], rows[nextIdx]] = [rows[nextIdx], rows[idx]];
    updateHomeSections([heroEntry, ...rows]);
  }

  function resetHomeSections() {
    updateHomeSections(defaultHomeSections());
    notify('Home layout reset to defaults', 'info');
  }

  async function addPlugin() {
    const input = pluginUrl.trim();
    if (!input || addingPlugin) return;
    addingPlugin = true;
    try {
      const plugin = await fetchSubtitleManifest(input);
      const current = Array.isArray(ui.prefs.subtitlePlugins) ? ui.prefs.subtitlePlugins : [];
      if (current.some((entry) => entry.id === plugin.id || entry.baseUrl === plugin.baseUrl)) {
        notify('That subtitle plugin is already added', 'info');
        return;
      }
      ui.prefs.subtitlePlugins = [...current, { ...plugin, enabled: true }];
      savePrefs();
      pluginUrl = '';
      notify(`Added ${plugin.name}`, 'success');
    } catch (err) {
      notify(`Could not add plugin: ${err?.message ?? err}`, 'error');
    } finally {
      addingPlugin = false;
    }
  }

  function togglePlugin(id, enabled) {
    ui.prefs.subtitlePlugins = subtitlePlugins.map((plugin) =>
      plugin.id === id ? { ...plugin, enabled } : plugin
    );
    savePrefs();
  }

  function removePlugin(id) {
    ui.prefs.subtitlePlugins = subtitlePlugins.filter((plugin) => plugin.id !== id);
    savePrefs();
  }

  function onPrefChange() {
    savePrefs();
  }

  function selectTheme(id) {
    ui.prefs.theme = id;
    savePrefs();
  }

  function selectNavLayout(layout) {
    ui.prefs.navLayout = layout;
    if (layout === 'sidebar') ui.sidebarCollapsed = true;
    ui.sidebarOpen = false;
    savePrefs();
  }

  const NAV_LAYOUTS = [
    {
      id: 'sidebar',
      name: 'Sidebar rail',
      description: 'Icon-only rail on the left with no top bar, expandable anytime.',
      icon: 'panel-left'
    },
    {
      id: 'navbar',
      name: 'Top navbar',
      description: 'Top navigation bar only with no sidebar, for a full-width view.',
      icon: 'panel-top'
    }
  ];

  async function clearCache() {
    clearing = true;
    try {
      await cacheClear();
      notify('Local cache cleared', 'success');
    } catch (err) {
      notify(`Could not clear cache: ${err?.message ?? err}`, 'error');
    } finally {
      clearing = false;
    }
  }

  function clearRecents() {
    try {
      localStorage.removeItem(recentSearchesKey(profileIdOf(session)));
      if (!session?.isLocalProfile) {
        localStorage.removeItem(`jellyfin.recentSearches:${session.userId}`);
      }
      notify('Recent searches cleared', 'success');
    } catch (err) {
      notify(`Could not clear searches: ${err?.message ?? err}`, 'error');
    }
  }

  function clearLocalHistory() {
    if (!session?.isLocalProfile) return;
    clearProfileWatchHistory(profileIdOf(session));
    ui.refresh++;
    notify('Profile watch history cleared', 'success');
  }

  const LANG_OPTIONS = [
    { value: '', label: 'Auto' },
    { value: 'eng', label: 'English' },
    { value: 'jpn', label: 'Japanese' },
    { value: 'kor', label: 'Korean' },
    { value: 'chi', label: 'Chinese' },
    { value: 'spa', label: 'Spanish' },
    { value: 'fra', label: 'French' },
    { value: 'deu', label: 'German' },
    { value: 'ita', label: 'Italian' },
    { value: 'por', label: 'Portuguese' },
    { value: 'rus', label: 'Russian' },
    { value: 'ara', label: 'Arabic' },
    { value: 'hin', label: 'Hindi' },
    { value: 'tha', label: 'Thai' },
    { value: 'vie', label: 'Vietnamese' },
    { value: 'ind', label: 'Indonesian' }
  ];

  const shortcuts = [
    ['/', 'Focus search (Ctrl / ⌘ + K works too)'],
    ['↑ ↓ ← →', 'Move between cards and buttons'],
    ['Enter', 'Open or play the selected item'],
    ['Esc', 'Close details, go back, or leave the player'],
    ['Space / K', 'Play / pause in the player'],
    ['← / →  ·  J / L', 'Skip back or forward 10 seconds'],
    [', / .', 'Step backward / forward one frame'],
    ['0 – 9', 'Jump to 0% – 90% of the timeline'],
    ['↑ / ↓', 'Volume up or down (or move in menus)'],
    ['F', 'Toggle fullscreen'],
    ['P', 'Toggle mini player'],
    ['M', 'Mute'],
    ['S', 'Skip intro / recap (or play Up Next)'],
    ['N', 'Next episode'],
    ['C / A', 'Subtitle / audio track menu'],
    ['B / V', 'Cycle subtitles / audio track'],
    ['Z / X  ·  Shift+Z', 'Subtitle delay −/+ 0.1s · reset'],
    ['[ / ]  ·  ⌫', 'Slower / faster speed · reset to 1x'],
    ['I', 'Stream and engine telemetry']
  ];

  const SETTINGS_TABS = [
    { id: 'playback', label: 'Playback', icon: 'monitor-play', desc: 'Player HUD, autoplay and intro skipping' },
    { id: 'subtitles', label: 'Subtitles', icon: 'captions', desc: 'Text style, languages and subtitle addons' },
    { id: 'appearance', label: 'Appearance', icon: 'palette', desc: 'Theme, navigation layout and home rows' },
    { id: 'downloads', label: 'Downloads', icon: 'download', desc: 'qBittorrent, indexers and quality rules' },
    { id: 'account', label: 'Account', icon: 'user', desc: 'Connected server and saved profiles' },
    { id: 'system', label: 'System', icon: 'database', desc: 'Cache, recent searches and shortcuts' }
  ];

  let activeTab = $state(
    SETTINGS_TABS.some((t) => t.id === ui.route?.tab) ? ui.route.tab : 'playback'
  );

  $effect(() => {
    const routeTab = ui.route?.tab;
    if (routeTab && SETTINGS_TABS.some((t) => t.id === routeTab)) {
      activeTab = routeTab;
    }
  });

  const activeTabMeta = $derived(
    SETTINGS_TABS.find((t) => t.id === activeTab) ?? SETTINGS_TABS[0]
  );

  const row = 'flex items-center justify-between gap-4 px-4 py-3';
  const rowStack = 'flex flex-col items-start gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4';
  const label = 'text-sm font-medium';
  const hint = 'mt-0.5 text-xs leading-relaxed text-muted-foreground';
  const kbd =
    'shrink-0 rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground';
</script>

<div class="w-full px-4 py-5 pb-10 sm:px-6 md:px-7">
  <div class="mb-4 flex items-end justify-between gap-4">
    <div>
      <h2 class="font-display text-3xl leading-none">Settings</h2>
      <p class="mt-1 text-xs text-muted-foreground">{activeTabMeta.desc}</p>
    </div>
  </div>

  <!-- Mobile horizontal category pills -->
  <div
    class="no-scrollbar -mx-4 mb-5 flex gap-1.5 overflow-x-auto px-4 pb-1 md:hidden"
    role="tablist"
    aria-label="Settings categories"
  >
    {#each SETTINGS_TABS as tab (tab.id)}
      {@const active = activeTab === tab.id}
      <button
        type="button"
        role="tab"
        aria-selected={active}
        onclick={() => (activeTab = tab.id)}
        class="inline-flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors {active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border bg-card text-muted-foreground hover:text-foreground'}"
      >
        <Icon name={tab.icon} class="size-3.5" />
        {tab.label}
      </button>
    {/each}
  </div>

  <div class="flex flex-col gap-5 md:flex-row md:items-start">
    <!-- Desktop sticky left category sidebar -->
    <div
      class="sticky top-5 hidden w-44 shrink-0 flex-col gap-1 md:flex"
      role="tablist"
      aria-orientation="vertical"
      aria-label="Settings categories"
    >
      {#each SETTINGS_TABS as tab (tab.id)}
        {@const active = activeTab === tab.id}
        <button
          type="button"
          role="tab"
          aria-selected={active}
          onclick={() => (activeTab = tab.id)}
          class="relative flex h-9 w-full items-center gap-2.5 rounded-md px-3 text-left text-[13px] transition-colors outline-none focus-visible:ring-[2px] focus-visible:ring-ring {active
            ? 'bg-accent font-semibold text-foreground'
            : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'}"
        >
          {#if active}
            <span class="absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-r bg-primary"></span>
          {/if}
          <Icon
            name={tab.icon}
            class="size-4 shrink-0 {active ? 'text-primary' : 'text-muted-foreground'}"
          />
          <span class="truncate">{tab.label}</span>
        </button>
      {/each}

      <p class="mt-6 px-3 text-[10px] leading-relaxed text-muted-foreground/60">
        {useWebPlayer ? 'Kino · Touch Cinema Player' : 'Kino · libmpv · Direct play'}
      </p>
    </div>

    <!-- Right content pane (only active category rendered) -->
    <div class="min-w-0 flex-1 space-y-5">
      {#if activeTab === 'playback'}
        <!-- Playback -->
        <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Playback</h3>
      <div class="divide-y rounded-lg border bg-card">
        {#if !isMobile}
          <div class={row}>
            <div>
              <p class={label}>Player HUD</p>
              <p class={hint}>
                Svelte overlay or native mpv Lua OSD (lowest GPU overhead for 4K remuxes). You can
                also switch live inside the player with <kbd class={kbd}>H</kbd>.
              </p>
            </div>
            <Select
              class="w-40"
              bind:value={ui.prefs.hudMode}
              onValueChange={onPrefChange}
              options={[
                { value: 'svelte', label: 'Svelte HUD' },
                { value: 'lua', label: 'Lua HUD (Native)' }
              ]}
              aria-label="Player HUD"
            />
          </div>
        {/if}

        <div class={row}>
          <div>
            <p class={label}>Autoplay next episode</p>
            <p class={hint}>Start the next episode automatically when the current one finishes.</p>
          </div>
          <Switch
            bind:checked={ui.prefs.autoplayNext}
            onchange={onPrefChange}
            aria-label="Autoplay next episode"
          />
        </div>

        <div class={rowStack}>
          <div>
            <p class={label}>Skip Intro</p>
            <p class={hint}>Show a Skip Intro button, skip automatically, or hide it.</p>
          </div>
          <Select
            class="w-full sm:w-40"
            bind:value={ui.prefs.skipIntroMode}
            onValueChange={onPrefChange}
            options={[
              { value: 'button', label: 'Show button' },
              { value: 'auto', label: 'Auto-skip' },
              { value: 'off', label: 'Off' }
            ]}
            aria-label="Skip Intro"
          />
        </div>

        <div class={rowStack}>
          <div>
            <p class={label}>Skip Recap</p>
            <p class={hint}>Show a Skip Recap button, skip automatically, or hide it.</p>
          </div>
          <Select
            class="w-full sm:w-40"
            bind:value={ui.prefs.skipRecapMode}
            onValueChange={onPrefChange}
            options={[
              { value: 'button', label: 'Show button' },
              { value: 'auto', label: 'Auto-skip' },
              { value: 'off', label: 'Off' }
            ]}
            aria-label="Skip Recap"
          />
        </div>

        {#if isJellyfin}
          <div class="px-4 py-3.5">
            <div class="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
              <div class="min-w-0">
                <p class={label}>Intro Skipper (Jellyfin)</p>
                <p class={hint}>
                  {#if introSkipper.loading}
                    Checking Jellyfin server plugins…
                  {:else if introSkipper.error}
                    Could not check plugins: {introSkipper.error}
                  {:else if introSkipper.adminRequired}
                    Requires a Jellyfin admin account to install or scan segments.
                  {:else if introSkipper.restartRequired}
                    Installed — restart Jellyfin to activate intro &amp; recap detection.
                  {:else if introSkipper.active}
                    Active{introSkipper.version ? ` (v${introSkipper.version})` : ''}.
                    {#if introSkipper.scanTask?.state === 'Cancelling'}
                      Cancelling library scan…
                    {:else if isIntroScanning}
                      Scanning library for intros, recaps, and credits…
                    {:else}
                      Run a scan to detect intros, recaps, and credits across your library.
                    {/if}
                  {:else}
                    Install the Intro Skipper plugin on your Jellyfin server for automatic Skip Intro &amp; Recap.
                  {/if}
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                {#if introSkipper.adminRequired}
                  <Button variant="outline" size="sm" onclick={() => refreshIntroSkipper()} disabled={introSkipper.loading}>
                    Recheck
                  </Button>
                {:else if introSkipper.restartRequired}
                  <Button
                    size="sm"
                    onclick={handleRestartJellyfin}
                    disabled={Boolean(introSkipperBusy)}
                  >
                    {introSkipperBusy === 'restarting' ? 'Restarting…' : 'Restart Jellyfin'}
                  </Button>
                {:else if introSkipper.active}
                  <Button
                    variant="outline"
                    size="sm"
                    onclick={handleRunIntroScan}
                    disabled={isIntroScanning || Boolean(introSkipperBusy)}
                  >
                    {#if isIntroScanning}
                      {introScanProgress != null ? `Scanning ${formatScanPct(introScanProgress)}` : 'Scanning…'}
                    {:else}
                      Scan Library
                    {/if}
                  </Button>
                {:else}
                  <Button
                    size="sm"
                    onclick={handleInstallIntroSkipper}
                    disabled={introSkipper.loading || Boolean(introSkipperBusy)}
                  >
                    {introSkipperBusy === 'installing' ? 'Installing…' : 'Install on Jellyfin'}
                  </Button>
                {/if}
              </div>
            </div>

            {#if introSkipper.active && isIntroScanning}
              <div class="mt-3 space-y-1.5">
                <div class="flex items-center justify-between gap-2 text-xs">
                  <span class="truncate text-muted-foreground">
                    {introSkipper.scanTask?.name || 'Analyze Episodes'}
                  </span>
                  <span class="shrink-0 font-mono text-[11px] font-medium tabular-nums text-foreground">
                    {introScanProgress != null ? formatScanPct(introScanProgress) : 'Starting…'}
                  </span>
                </div>
                <div
                  class="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                  aria-label="Intro Skipper scan progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={introScanProgress ?? undefined}
                >
                  {#if introScanProgress != null}
                    <div
                      class="h-full rounded-full bg-primary transition-[width] duration-500 ease-out"
                      style="width: {introScanProgress}%"
                    ></div>
                  {:else}
                    <div class="h-full w-1/3 animate-pulse rounded-full bg-primary/70"></div>
                  {/if}
                </div>
              </div>
            {/if}
          </div>
        {/if}

        <div class={row}>
          <div>
            <p class={label}>Reduce motion</p>
            <p class={hint}>Turn off the rotating featured banner and interface animations.</p>
          </div>
          <Switch
            bind:checked={ui.prefs.reduceMotion}
            onchange={onPrefChange}
            aria-label="Reduce motion"
          />
        </div>
      </div>
    </section>

      {:else if activeTab === 'subtitles'}
    <!-- Subtitles -->
    {@const curSubScale = resolveSubScale(ui.prefs.subSize)}
    {@const curSubPos = resolveSubPos(ui.prefs.subPosition)}
    {@const previewBg =
      ui.prefs.subBackground === 'box'
        ? 'rgba(0, 0, 0, 0.8)'
        : ui.prefs.subBackground === 'none'
          ? 'transparent'
          : 'rgba(0, 0, 0, 0.42)'}
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Subtitles</h3>
      <div class="divide-y rounded-lg border bg-card">
        <!-- Live Preview -->
        <div class="p-4">
          <div
            class="relative aspect-video max-h-44 w-full overflow-hidden rounded-md border border-border/80 bg-gradient-to-b from-zinc-900 via-zinc-950 to-black"
          >
            <div
              class="pointer-events-none absolute inset-x-4 flex justify-center text-center transition-[bottom] duration-150"
              style="bottom: {Math.max(3, Math.min(50, 100 - curSubPos))}%;"
            >
              <span
                class="rounded-sm px-2 py-0.5 leading-snug font-medium text-white"
                style="font-size: {Math.round(curSubScale * 22)}px; background-color: {previewBg}; text-shadow: {ui.prefs.subBackground === 'none' ? 'none' : '0 1px 3px rgba(0,0,0,0.95)'};"
              >
                The quick brown fox jumps over the lazy dog.
              </span>
            </div>
            <span class="label-silk absolute top-2 left-2.5 text-[10px] text-white/40">
              Preview · {Math.round(curSubScale * 100)}% / {curSubPos}%
            </span>
          </div>
        </div>

        <div class="space-y-3 p-4">
          <div class="flex items-center justify-between gap-2">
            <div>
              <p class={label}>Size</p>
              <p class={hint}>How large subtitle text is drawn in the player.</p>
            </div>
            <span class="font-mono text-xs text-primary">{Math.round(curSubScale * 100)}%</span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <input
              type="range"
              min="30"
              max="200"
              step="5"
              value={Math.round(curSubScale * 100)}
              oninput={(e) => {
                ui.prefs.subSize = Number(e.currentTarget.value) / 100;
                savePrefs();
              }}
              aria-label="Subtitle size"
              class="h-2 min-w-[10rem] flex-1 cursor-pointer accent-primary"
            />
            <div class="flex items-center gap-1">
              {#each [
                { label: '50%', value: 0.5 },
                { label: '60%', value: DEFAULT_SUB_SCALE },
                { label: '80%', value: 0.8 },
                { label: '100%', value: 1.0 }
              ] as preset (preset.value)}
                <button
                  type="button"
                  onclick={() => {
                    ui.prefs.subSize = preset.value;
                    savePrefs();
                  }}
                  class="rounded-sm border px-2 py-1 font-mono text-[11px] transition-colors {Math.abs(curSubScale - preset.value) < 0.01
                    ? 'border-primary bg-primary/15 text-primary'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'}"
                >
                  {preset.label}
                </button>
              {/each}
            </div>
          </div>
        </div>

        <div class="space-y-3 p-4">
          <div class="flex items-center justify-between gap-2">
            <div>
              <p class={label}>Position</p>
              <p class={hint}>Where subtitles sit vertically on the video (lower % moves higher).</p>
            </div>
            <span class="font-mono text-xs text-primary">{curSubPos}%</span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <input
              type="range"
              min="50"
              max="100"
              step="1"
              value={curSubPos}
              oninput={(e) => {
                ui.prefs.subPosition = Number(e.currentTarget.value);
                savePrefs();
              }}
              aria-label="Subtitle position"
              class="h-2 min-w-[10rem] flex-1 cursor-pointer accent-primary"
            />
            <div class="flex items-center gap-1">
              {#each [
                { label: '65%', value: 65 },
                { label: '75%', value: 75 },
                { label: '85%', value: DEFAULT_SUB_POS },
                { label: '95%', value: 95 }
              ] as preset (preset.value)}
                <button
                  type="button"
                  onclick={() => {
                    ui.prefs.subPosition = preset.value;
                    savePrefs();
                  }}
                  class="rounded-sm border px-2 py-1 font-mono text-[11px] transition-colors {curSubPos === preset.value
                    ? 'border-primary bg-primary/15 text-primary'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground'}"
                >
                  {preset.label}
                </button>
              {/each}
            </div>
          </div>
        </div>
        <div class={rowStack}>
          <div>
            <p class={label}>Background</p>
            <p class={hint}>Style behind subtitle text for readability.</p>
          </div>
          <Select
            class="w-full sm:w-36"
            bind:value={ui.prefs.subBackground}
            onValueChange={onPrefChange}
            options={[
              { value: 'shadow', label: 'Shadow' },
              { value: 'box', label: 'Box' },
              { value: 'none', label: 'None' }
            ]}
            aria-label="Subtitle background"
          />
        </div>
        <div class={rowStack}>
          <div>
            <p class={label}>Preferred audio language</p>
            <p class={hint}>Pick matching audio tracks automatically when a file has more than one.</p>
          </div>
          <Select
            class="w-full sm:w-36"
            bind:value={ui.prefs.preferredAudioLang}
            onValueChange={onPrefChange}
            options={LANG_OPTIONS}
            aria-label="Preferred audio language"
          />
        </div>
        <div class={rowStack}>
          <div>
            <p class={label}>Preferred subtitle language</p>
            <p class={hint}>Turn subtitles on automatically when a matching track exists.</p>
          </div>
          <Select
            class="w-full sm:w-36"
            bind:value={ui.prefs.preferredSubtitleLang}
            onValueChange={onPrefChange}
            options={LANG_OPTIONS}
            aria-label="Preferred subtitle language"
          />
        </div>
      </div>
    </section>

    <!-- Subtitle filters (Include / Exclude) -->
    <section>
      <div class="mb-2.5 flex items-center justify-between gap-2">
        <h3 class="label-silk text-muted-foreground">Subtitle filters</h3>
        {#if subFiltersActive}
          <Button variant="ghost" size="sm" class="h-7 text-xs text-muted-foreground" onclick={resetSubtitleFilters}>
            <Icon name="rotate-ccw" class="size-3.5" />
            Reset filters
          </Button>
        {/if}
      </div>
      <div class="divide-y rounded-lg border bg-card">
        <div class="px-4 py-3.5">
          <div class="flex items-center justify-between gap-2">
            <div>
              <p class={label}>Include languages</p>
              <p class={hint}>
                {#if subFilters.includeLangs.length === 0}
                  Showing all languages. Select languages to keep only those in the subtitle list.
                {:else}
                  Only showing {subFilters.includeLangs.length} selected {subFilters.includeLangs.length === 1 ? 'language' : 'languages'}.
                {/if}
              </p>
            </div>
            <button
              type="button"
              onclick={() => (showAllSubLangs = !showAllSubLangs)}
              class="shrink-0 text-xs font-medium text-primary hover:underline"
            >
              {showAllSubLangs ? 'Show less' : `All ${SUBTITLE_LANGUAGES.length}`}
            </button>
          </div>
          <div class="mt-2.5 flex flex-wrap gap-1.5">
            {#each displayedSubLangs as lang (lang.code)}
              {@const included = subFilters.includeLangs.includes(lang.code)}
              <button
                type="button"
                onclick={() => toggleIncludeLang(lang.code)}
                class="rounded-md border px-2.5 py-1 text-xs font-medium transition-colors {included
                  ? 'border-primary bg-primary/15 text-primary'
                  : 'border-border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground'}"
              >
                {included ? '✓ ' : ''}{lang.label}
              </button>
            {/each}
          </div>
        </div>

        <div class="px-4 py-3.5">
          <div>
            <p class={label}>Exclude languages</p>
            <p class={hint}>
              {#if subFilters.excludeLangs.length === 0}
                Hide specific languages from both embedded and plugin subtitle lists.
              {:else}
                Hiding {subFilters.excludeLangs.length} {subFilters.excludeLangs.length === 1 ? 'language' : 'languages'}.
              {/if}
            </p>
          </div>
          <div class="mt-2.5 flex flex-wrap gap-1.5">
            {#each displayedSubLangs as lang (lang.code)}
              {@const excluded = subFilters.excludeLangs.includes(lang.code)}
              <button
                type="button"
                onclick={() => toggleExcludeLang(lang.code)}
                class="rounded-md border px-2.5 py-1 text-xs font-medium transition-colors {excluded
                  ? 'border-destructive/80 bg-destructive/15 text-destructive'
                  : 'border-border bg-background text-muted-foreground hover:border-destructive/40 hover:text-foreground'}"
              >
                {excluded ? '✕ ' : ''}{lang.label}
              </button>
            {/each}
          </div>
        </div>

        <div class={row}>
          <div>
            <p class={label}>Exclude Hearing Impaired (SDH / HI / CC)</p>
            <p class={hint}>Hide tracks tagged SDH, HI, CC, or Hearing Impaired.</p>
          </div>
          <Switch
            bind:checked={ui.prefs.subtitleExcludeHearingImpaired}
            onchange={onPrefChange}
            aria-label="Exclude hearing impaired subtitles"
          />
        </div>

        <div class={row}>
          <div>
            <p class={label}>Exclude Forced &amp; Signs/Songs</p>
            <p class={hint}>Hide forced tracks and signs &amp; songs-only subtitles.</p>
          </div>
          <Switch
            bind:checked={ui.prefs.subtitleExcludeForced}
            onchange={onPrefChange}
            aria-label="Exclude forced subtitles"
          />
        </div>

        <div class={row}>
          <div>
            <p class={label}>Exclude Commentary</p>
            <p class={hint}>Hide director or cast commentary subtitle tracks.</p>
          </div>
          <Switch
            bind:checked={ui.prefs.subtitleExcludeCommentary}
            onchange={onPrefChange}
            aria-label="Exclude commentary subtitles"
          />
        </div>

        <div class="grid gap-3 px-4 py-3.5 sm:grid-cols-2">
          <div>
            <p class={label}>Include keywords</p>
            <p class={hint}>Comma-separated words a subtitle must match (optional).</p>
            <div class="mt-2">
              <Input
                bind:value={includeKeywordsText}
                placeholder="e.g. full, dialogue"
                aria-label="Include subtitle keywords"
                onblur={commitSubtitleKeywords}
                onkeydown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitSubtitleKeywords();
                  }
                }}
              />
            </div>
          </div>
          <div>
            <p class={label}>Exclude keywords</p>
            <p class={hint}>Comma-separated words to hide (e.g. signs, songs, machine).</p>
            <div class="mt-2">
              <Input
                bind:value={excludeKeywordsText}
                placeholder="e.g. signs, songs, sdh"
                aria-label="Exclude subtitle keywords"
                onblur={commitSubtitleKeywords}
                onkeydown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitSubtitleKeywords();
                  }
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Subtitle plugins -->
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Subtitle plugins</h3>
      <div class="divide-y rounded-lg border bg-card">
        <div class="px-4 py-3.5">
          <p class={label}>Add plugin</p>
          <p class={hint}>
            Paste the manifest URL of a Stremio-compatible subtitle addon. Enabled plugin subtitles
            appear directly inside the player’s Subtitles modal automatically.
          </p>
          <div class="mt-3 flex gap-2">
            <Input
              bind:value={pluginUrl}
              placeholder="https://example.com/manifest.json"
              aria-label="Subtitle plugin manifest URL"
              onkeydown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addPlugin();
                }
              }}
            />
            <Button
              variant="outline"
              size="sm"
              onclick={addPlugin}
              disabled={addingPlugin || !pluginUrl.trim()}
            >
              <Icon name="plus" class="size-3.5" />
              {addingPlugin ? 'Adding…' : 'Add'}
            </Button>
          </div>
        </div>
        {#if subtitlePlugins.length === 0}
          <p class="px-4 py-3.5 text-xs text-muted-foreground">No subtitle plugins yet.</p>
        {:else}
          {#each subtitlePlugins as plugin (plugin.id)}
            <div class={row}>
              <div class="min-w-0">
                <p class={label}>{plugin.name}</p>
                <p class={hint}>
                  {plugin.description || hostOf(plugin.baseUrl || plugin.manifestUrl)}
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1.5">
                <Switch
                  checked={plugin.enabled !== false}
                  onchange={(checked) => togglePlugin(plugin.id, checked)}
                  aria-label="Enable {plugin.name}"
                />
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="text-muted-foreground"
                  onclick={() => removePlugin(plugin.id)}
                  title="Remove plugin"
                  aria-label="Remove {plugin.name}"
                >
                  <Icon name="trash" class="size-3.5" />
                </Button>
              </div>
            </div>
          {/each}
        {/if}
      </div>
    </section>

      {:else if activeTab === 'appearance'}
    <!-- Appearance -->
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Appearance</h3>
      <div class="divide-y rounded-lg border bg-card">
        <div class="px-4 py-3.5">
          <p class={label}>Navigation</p>
          <p class={hint}>Choose between a compact icon sidebar or a navbar-focused layout.</p>
          <div class="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Navigation layout">
            {#each NAV_LAYOUTS as option (option.id)}
              {@const active = (ui.prefs.navLayout ?? 'sidebar') === option.id}
              <button
                type="button"
                role="radio"
                aria-checked={active}
                onclick={() => selectNavLayout(option.id)}
                class="flex items-start gap-3 rounded-md border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-[2px] focus-visible:ring-ring {active
                  ? 'border-primary bg-accent text-foreground'
                  : 'border-border bg-secondary text-muted-foreground hover:text-foreground'}"
              >
                <Icon
                  name={option.icon}
                  class="mt-0.5 size-4 shrink-0 {active ? 'text-primary' : 'text-muted-foreground'}"
                />
                <div class="min-w-0 flex-1">
                  <p class="text-xs font-medium text-foreground">{option.name}</p>
                  <p class="mt-0.5 text-[11px] leading-snug text-muted-foreground">{option.description}</p>
                </div>
                {#if active}
                  <Icon name="circle-check" class="mt-0.5 size-3.5 shrink-0 text-primary" />
                {/if}
              </button>
            {/each}
          </div>
        </div>

        <div class="px-4 py-3.5">
          <div class="flex items-center justify-between gap-4">
            <div>
              <p class={label}>Home sections</p>
              <p class={hint}>Choose which rows appear on Home and adjust their order.</p>
            </div>
            <Button variant="ghost" size="sm" class="text-muted-foreground" onclick={resetHomeSections}>
              <Icon name="rotate-ccw" class="size-3.5" />
              Reset
            </Button>
          </div>
          <div class="mt-3 divide-y rounded-md border bg-secondary/35">
            {#each [homeSections.find((s) => s.id === 'hero') ?? { id: 'hero', enabled: true }, ...homeRowSections] as sec, i (sec.id)}
              {@const meta = sectionCatalogById[sec.id]}
              {@const isHero = sec.id === 'hero'}
              {@const rowIdx = i - 1}
              <div class="flex items-center justify-between gap-3 px-3 py-2.5">
                <div class="min-w-0 flex-1">
                  <p class="text-xs font-medium text-foreground">{meta?.label ?? sec.id}</p>
                  {#if meta?.description}
                    <p class="truncate text-[11px] text-muted-foreground">{meta.description}</p>
                  {/if}
                </div>
                <div class="flex shrink-0 items-center gap-1">
                  {#if !isHero}
                    <button
                      type="button"
                      onclick={() => moveHomeRowSection(sec.id, -1)}
                      disabled={rowIdx <= 0}
                      title="Move up"
                      aria-label="Move {meta?.label} up"
                      class="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
                    >
                      <Icon name="chevron-up" class="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onclick={() => moveHomeRowSection(sec.id, 1)}
                      disabled={rowIdx >= homeRowSections.length - 1}
                      title="Move down"
                      aria-label="Move {meta?.label} down"
                      class="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
                    >
                      <Icon name="chevron-down" class="size-3.5" />
                    </button>
                  {/if}
                  <Switch
                    checked={sec.enabled}
                    onchange={(checked) => toggleHomeSection(sec.id, checked)}
                    aria-label="Toggle {meta?.label}"
                  />
                </div>
              </div>
            {/each}
          </div>
        </div>

        <div class="px-4 py-3.5">
          <p class={label}>Theme</p>
          <p class={hint}>Pick a color for the interface and the player bar.</p>
          <div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Theme">
            {#each THEMES as theme (theme.id)}
              {@const active = ui.prefs.theme === theme.id}
              <button
                type="button"
                role="radio"
                aria-checked={active}
                onclick={() => selectTheme(theme.id)}
                class="flex items-center gap-2.5 rounded-md border px-3 py-2 text-left text-xs font-medium transition-colors outline-none focus-visible:ring-[2px] focus-visible:ring-ring {active
                  ? 'border-primary bg-accent text-foreground'
                  : 'border-border bg-secondary text-muted-foreground hover:text-foreground'}"
              >
                <span
                  class="size-4 shrink-0 rounded-sm border border-white/20"
                  style="background: linear-gradient(135deg, #{theme.palette.panel} 48%, {theme.accent} 48%)"
                ></span>
                <span class="min-w-0 flex-1 truncate">{theme.name}</span>
                {#if active}
                  <Icon name="circle-check" class="size-3.5 shrink-0 text-primary" />
                {/if}
              </button>
            {/each}
          </div>
        </div>
      </div>
    </section>

      {:else if activeTab === 'downloads'}
    <ArrSettingsSection />

      {:else if activeTab === 'account'}
    <!-- Account -->
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Account</h3>
      <div class="rounded-lg border bg-card">
        <dl class="divide-y text-[13px]">
          <div class="flex items-center justify-between gap-4 px-4 py-3">
            <dt class="text-muted-foreground">Provider</dt>
            <dd class="font-medium">{serverTypeLabel(session.type)}</dd>
          </div>
          <div class="flex items-center justify-between gap-4 px-4 py-3">
            <dt class="text-muted-foreground">Profile</dt>
            <dd class="font-medium">
              {session.userName}
              {#if session.isLocalProfile}
                <span class="ml-1.5 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  Local
                </span>
              {/if}
            </dd>
          </div>
          <div class="flex items-center justify-between gap-4 px-4 py-3">
            <dt class="text-muted-foreground">Server</dt>
            <dd class="truncate font-medium" title={session.server}>{hostOf(session.server)}</dd>
          </div>
          <div class="flex items-center justify-between gap-4 px-4 py-3">
            <dt class="text-muted-foreground">Device ID</dt>
            <dd class="truncate font-mono text-[11px] text-muted-foreground">{session.deviceId}</dd>
          </div>
        </dl>
        <div class="flex flex-wrap items-center gap-2 border-t px-4 py-3.5">
          {#if onopenprofiles}
            <Button variant="outline" size="sm" onclick={onopenprofiles}>
              <Icon name="user" class="size-3.5" />
              Manage Profiles
            </Button>
          {/if}
          {#if session.isLocalProfile}
            <Button variant="outline" size="sm" onclick={clearLocalHistory}>
              <Icon name="rotate-ccw" class="size-3.5" />
              Clear Watch History
            </Button>
          {/if}
          <Button variant="outline" size="sm" onclick={onlogout}>
            <Icon name="logout" class="size-3.5" />
            Change server
          </Button>
        </div>

        {#if profiles.length > 1}
          <div class="border-t px-4 py-3.5">
            <p class="label-silk mb-2.5 text-muted-foreground">Saved profiles</p>
            <div class="flex flex-col gap-2">
              {#each profiles as prof, idx (profileIdOf(prof))}
                {@const pid = profileIdOf(prof)}
                {@const isCurrent = pid === profileIdOf(session)}
                {@const palette = profileColorFor(prof, idx)}
                {@const stats = prof.isLocalProfile ? getProfileStats(pid) : null}
                <div class="flex items-center justify-between gap-3 rounded-md border bg-background/50 px-3 py-2">
                  <div class="flex min-w-0 items-center gap-2.5">
                    <span class="grid size-7 shrink-0 place-items-center rounded-sm bg-gradient-to-br {palette.bg} text-xs font-semibold text-white">
                      {(prof.userName || 'K').slice(0, 1).toUpperCase()}
                    </span>
                    <div class="min-w-0">
                      <p class="truncate text-xs font-medium">
                        {prof.userName}
                        {#if isCurrent}
                          <span class="ml-1.5 text-[10px] text-primary">(Active)</span>
                        {/if}
                        {#if prof.isLocalProfile}
                          <span class="ml-1 rounded bg-secondary px-1 py-0.5 text-[9px] text-muted-foreground">Local</span>
                        {/if}
                        {#if prof.pin}
                          <span class="ml-1 rounded bg-secondary px-1 py-0.5 text-[9px] text-muted-foreground">PIN</span>
                        {/if}
                      </p>
                      <p class="truncate text-[11px] text-muted-foreground">
                        {serverTypeLabel(prof.type)} · {hostOf(prof.server)}{stats ? ` · ${stats.watchingCount} watching · ${stats.favoriteCount} saved` : ''}
                      </p>
                    </div>
                  </div>
                  <div class="flex shrink-0 items-center gap-1.5">
                    {#if !isCurrent && onswitchprofile}
                      <Button variant="outline" size="sm" onclick={() => onswitchprofile(pid)}>
                        Switch
                      </Button>
                    {/if}
                    {#if onremoveprofile}
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        class="text-muted-foreground hover:text-destructive"
                        onclick={() => onremoveprofile(pid)}
                        aria-label={`Remove ${prof.userName}`}
                        title="Remove profile"
                      >
                        <Icon name="x" class="size-3.5" />
                      </Button>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    </section>

      {:else if activeTab === 'system'}
    <!-- Updates -->
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Updates</h3>
      <div class="divide-y rounded-lg border bg-card">
        <div class={rowStack}>
          <div>
            <p class={label}>
              {updates.currentVersion ? `Kino v${updates.currentVersion}` : 'Kino'}
            </p>
            <p class={hint}>
              {#if updates.status === 'checking'}
                Checking for updates…
              {:else if updates.status === 'available'}
                Version {updates.version} is available.
              {:else if updates.status === 'downloading'}
                Downloading version {updates.version}…
                {updates.progress != null ? `${updates.progress}%` : ''}
              {:else if updates.status === 'installing'}
                Installing version {updates.version}…
              {:else if updates.status === 'ready'}
                {updates.version} is ready.
                {isAndroid ? 'Tap Install to confirm.' : 'Restart Kino to finish.'}
              {:else if updates.status === 'up-to-date'}
                Kino is up to date.
              {:else if updates.status === 'unsupported'}
                Automatic updates aren’t available for this build. Download new releases from GitHub.
              {:else if updates.status === 'error'}
                Could not check: {updates.error}
              {:else}
                Kino checks for updates automatically on startup.
              {/if}
            </p>
            {#if updates.error && updates.status !== 'error'}
              <p class="mt-1 text-xs text-destructive">{updates.error}</p>
            {/if}
          </div>
          <div class="flex shrink-0 flex-wrap items-center gap-2">
            {#if updates.status === 'available'}
              <Button size="sm" onclick={installUpdate}>
                {updates.canAutoInstall ? (updates.error ? 'Retry update' : 'Update now') : 'Download update'}
              </Button>
              {#if updates.canAutoInstall && updates.error}
                <Button size="sm" variant="outline" onclick={() => openReleasePage()}>
                  <Icon name="external-link" class="size-3.5" />
                  GitHub
                </Button>
              {/if}
            {:else if updates.status === 'ready'}
              {#if isAndroid}
                <Button size="sm" onclick={installUpdate}>Install update</Button>
              {:else}
                <Button size="sm" onclick={restartApp}>Restart to update</Button>
              {/if}
            {:else if updates.status === 'checking' || updates.status === 'downloading' || updates.status === 'installing'}
              <Button size="sm" variant="outline" disabled>
                {updates.status === 'checking'
                  ? 'Checking…'
                  : updates.progress != null
                    ? `${updates.progress}%`
                    : 'Working…'}
              </Button>
            {:else if updates.status === 'unsupported'}
              <Button size="sm" variant="outline" onclick={() => openReleasePage()}>
                <Icon name="external-link" class="size-3.5" />
                Open releases
              </Button>
            {:else}
              <Button size="sm" variant="outline" onclick={() => checkForUpdates()}>
                Check for updates
              </Button>
            {/if}
          </div>
        </div>
      </div>
    </section>

    <!-- Cache -->
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Data</h3>
      <div class="divide-y rounded-lg border bg-card">
        <div class={rowStack}>
          <div>
            <p class={label}>Local library cache</p>
            <p class={hint}>
              Listing data is kept on disk for 30 minutes so the app opens instantly. Clearing it
              makes the next load fetch fresh data from the server.
            </p>
          </div>
          <Button variant="outline" size="sm" onclick={clearCache} disabled={clearing}>
            {clearing ? 'Clearing…' : 'Clear cache'}
          </Button>
        </div>
        <div class={rowStack}>
          <div>
            <p class={label}>Recent searches</p>
            <p class={hint}>Forget the search suggestions shown on the search page.</p>
          </div>
          <Button variant="outline" size="sm" onclick={clearRecents}>Clear searches</Button>
        </div>
      </div>
    </section>

    {#if !isMobile}
      <!-- Shortcuts -->
      <section>
        <h3 class="label-silk mb-2.5 text-muted-foreground">Keyboard shortcuts</h3>
        <div class="rounded-lg border bg-card px-4 py-3">
          <div class="grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
            {#each shortcuts as [keys, description] (keys)}
              <div class="flex items-center justify-between gap-3 text-xs">
                <span class="text-muted-foreground">{description}</span>
                <kbd class={kbd}>{keys}</kbd>
              </div>
            {/each}
          </div>
        </div>
      </section>
    {/if}
      {/if}
    </div>
  </div>
</div>
