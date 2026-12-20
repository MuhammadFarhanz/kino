<script>
  import {
    ui,
    HOME_SECTION_CATALOG,
    defaultHomeSections,
    normalizeHomeSections,
    savePrefs,
    notify
  } from './state.svelte.js';
  import { cacheClear } from './cache.js';
  import { hostOf } from './format.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';
  import Switch from './ui/Switch.svelte';
  import Select from './ui/Select.svelte';
  import { THEMES } from './themes.js';
  import { fetchSubtitleManifest } from './subtitles.js';

  let { session, onlogout } = $props();

  let clearing = $state(false);
  let pluginUrl = $state('');
  let addingPlugin = $state(false);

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
      localStorage.removeItem(`jellyfin.recentSearches:${session.userId}`);
      notify('Recent searches cleared', 'success');
    } catch (err) {
      notify(`Could not clear searches: ${err?.message ?? err}`, 'error');
    }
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

  const row = 'flex items-center justify-between gap-6 px-4 py-3.5';
  const label = 'text-sm font-medium';
  const hint = 'mt-0.5 text-xs leading-relaxed text-muted-foreground';
  const kbd =
    'shrink-0 rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground';
</script>

<div class="mx-auto max-w-2xl px-5 py-6 pb-16 md:px-8">
  <div class="mb-6">
    <h2 class="font-display text-3xl">Settings</h2>
    <p class="mt-0.5 text-xs text-muted-foreground">Playback, cache and account</p>
  </div>

  <div class="space-y-7">
    <!-- Playback -->
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Playback</h3>
      <div class="divide-y rounded-lg border bg-card">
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

    <!-- Subtitles -->
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Subtitles</h3>
      <div class="divide-y rounded-lg border bg-card">
        <div class={row}>
          <div>
            <p class={label}>Size</p>
            <p class={hint}>How large subtitle text is drawn in the player.</p>
          </div>
          <Select
            class="w-36"
            bind:value={ui.prefs.subSize}
            onValueChange={onPrefChange}
            options={[
              { value: 'small', label: 'Small' },
              { value: 'normal', label: 'Normal' },
              { value: 'large', label: 'Large' },
              { value: 'huge', label: 'Huge' }
            ]}
            aria-label="Subtitle size"
          />
        </div>
        <div class={row}>
          <div>
            <p class={label}>Position</p>
            <p class={hint}>Where subtitles sit vertically on the video.</p>
          </div>
          <Select
            class="w-36"
            bind:value={ui.prefs.subPosition}
            onValueChange={onPrefChange}
            options={[
              { value: 'bottom', label: 'Bottom' },
              { value: 'raised', label: 'Raised' },
              { value: 'high', label: 'High' }
            ]}
            aria-label="Subtitle position"
          />
        </div>
        <div class={row}>
          <div>
            <p class={label}>Background</p>
            <p class={hint}>Style behind subtitle text for readability.</p>
          </div>
          <Select
            class="w-36"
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
        <div class={row}>
          <div>
            <p class={label}>Preferred audio language</p>
            <p class={hint}>Pick matching audio tracks automatically when a file has more than one.</p>
          </div>
          <Select
            class="w-36"
            bind:value={ui.prefs.preferredAudioLang}
            onValueChange={onPrefChange}
            options={LANG_OPTIONS}
            aria-label="Preferred audio language"
          />
        </div>
        <div class={row}>
          <div>
            <p class={label}>Preferred subtitle language</p>
            <p class={hint}>Turn subtitles on automatically when a matching track exists.</p>
          </div>
          <Select
            class="w-36"
            bind:value={ui.prefs.preferredSubtitleLang}
            onValueChange={onPrefChange}
            options={LANG_OPTIONS}
            aria-label="Preferred subtitle language"
          />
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
            Paste the manifest URL of a Stremio-compatible subtitle addon. In the player, open
            CC → Add subtitle… to search your enabled plugins.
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
                  class="size-4 shrink-0 rounded-sm border border-black/40"
                  style="background: {theme.accent}"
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

    <!-- Account -->
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Account</h3>
      <div class="rounded-lg border bg-card">
        <dl class="divide-y text-[13px]">
          <div class="flex items-center justify-between gap-4 px-4 py-3">
            <dt class="text-muted-foreground">User</dt>
            <dd class="font-medium">{session.userName}</dd>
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
        <div class="border-t px-4 py-3.5">
          <Button variant="outline" size="sm" onclick={onlogout}>
            <Icon name="logout" class="size-3.5" />
            Sign out
          </Button>
        </div>
      </div>
    </section>

    <!-- Cache -->
    <section>
      <h3 class="label-silk mb-2.5 text-muted-foreground">Data</h3>
      <div class="divide-y rounded-lg border bg-card">
        <div class={row}>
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
        <div class={row}>
          <div>
            <p class={label}>Recent searches</p>
            <p class={hint}>Forget the search suggestions shown on the search page.</p>
          </div>
          <Button variant="outline" size="sm" onclick={clearRecents}>Clear searches</Button>
        </div>
      </div>
    </section>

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

    <p class="px-1 text-center text-[11px] text-muted-foreground/70">
      Kino · libmpv player · Direct play with hardware decoding · ASS subtitles
    </p>
  </div>
</div>
