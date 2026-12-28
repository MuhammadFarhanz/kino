<script>
  import { importFromProwlarr, testIndexer } from './arr/indexers.js';
  import { defaultConfiguredIndexers } from './arr/indexerCatalog.js';
  import { arr, autoDetectSavePaths, saveArrConfig, testQbt } from './arr/store.svelte.js';
  import { isTauri } from './tauri.js';
  import { notify } from './state.svelte.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';
  import Switch from './ui/Switch.svelte';
  import Select from './ui/Select.svelte';
  import Badge from './ui/Badge.svelte';
  import AddIndexerModal from './AddIndexerModal.svelte';

  let subTab = $state('qbt'); // 'qbt' | 'indexers' | 'quality'
  let testing = $state(false);
  let detectingPaths = $state(false);
  let showPassword = $state(false);
  let testStatus = $state('');
  let testError = $state('');

  // Indexer manager state
  let modalOpen = $state(false);
  let editingIndexer = $state(null);
  let indexerHealth = $state({});
  let testingAllIndexers = $state(false);

  // Optional one-click Prowlarr import
  let prowlarrImportOpen = $state(false);
  let prowlarrUrl = $state('');
  let prowlarrKey = $state('');
  let importingProwlarr = $state(false);

  const row = 'flex items-center justify-between gap-4 px-4 py-3';
  const label = 'text-sm font-medium';
  const hint = 'mt-0.5 text-xs text-muted-foreground';

  const qualityOptions = [
    { value: '2160p', label: '4K (2160p)' },
    { value: '1080p', label: 'Full HD (1080p)' },
    { value: '720p', label: 'HD (720p)' },
    { value: 'any', label: 'Any quality' }
  ];

  const configuredIndexers = $derived(
    Array.isArray(arr.config.indexers) ? arr.config.indexers : defaultConfiguredIndexers()
  );

  function updateField(key, value) {
    saveArrConfig({ [key]: value });
  }

  async function handleAutoDetectPaths() {
    if (detectingPaths) return;
    detectingPaths = true;
    try {
      const detected = await autoDetectSavePaths(null, { force: true });
      if (detected.moviePath || detected.tvPath) {
        notify('Auto-detected library paths from your media server', 'success');
      } else {
        notify('Could not detect paths (requires Jellyfin/Emby/Plex admin account)', 'error');
      }
    } finally {
      detectingPaths = false;
    }
  }

  async function handleTestQbt() {
    if (testing) return;
    testing = true;
    testStatus = '';
    testError = '';
    try {
      const info = await testQbt();
      testStatus = `Connected to qBittorrent ${info.version}${
        info.defaultSavePath ? ` · Default path: ${info.defaultSavePath}` : ''
      }`;
      notify(`Connected to qBittorrent ${info.version}`, 'success');
    } catch (err) {
      testError = String(err?.message ?? err);
      notify(`qBittorrent connection failed: ${testError}`, 'error');
    } finally {
      testing = false;
    }
  }

  async function runIndexerTest(idx) {
    indexerHealth = { ...indexerHealth, [idx.id]: { testing: true } };
    const result = await testIndexer(idx);
    indexerHealth = { ...indexerHealth, [idx.id]: { testing: false, ...result } };
    return result;
  }

  async function testAllEnabledIndexers() {
    if (testingAllIndexers) return;
    testingAllIndexers = true;
    try {
      const enabled = configuredIndexers.filter((idx) => idx.enabled);
      await Promise.all(enabled.map((idx) => runIndexerTest(idx)));
      notify('Indexer health check complete', 'info');
    } finally {
      testingAllIndexers = false;
    }
  }

  function openAddModal() {
    editingIndexer = null;
    modalOpen = true;
  }

  function openEditModal(idx) {
    editingIndexer = idx;
    modalOpen = true;
  }

  function saveIndexer(entry) {
    const exists = configuredIndexers.some((i) => i.id === entry.id);
    const next = exists
      ? configuredIndexers.map((i) => (i.id === entry.id ? entry : i))
      : [...configuredIndexers, entry];
    saveArrConfig({ indexers: next });
    notify(exists ? `Updated "${entry.name}"` : `Added "${entry.name}"`, 'success');
  }

  function saveManyIndexers(entries) {
    const byUrl = new Set(configuredIndexers.map((i) => i.url));
    const fresh = entries.filter((e) => e?.url && !byUrl.has(e.url));
    if (fresh.length === 0) {
      notify('All indexers from that preset are already added', 'info');
      return;
    }
    saveArrConfig({ indexers: [...configuredIndexers, ...fresh] });
    notify(`Added ${fresh.length} indexer${fresh.length === 1 ? '' : 's'}`, 'success');
  }

  function toggleIndexer(id, enabled) {
    saveArrConfig({
      indexers: configuredIndexers.map((idx) => (idx.id === id ? { ...idx, enabled } : idx))
    });
  }

  function removeIndexer(id) {
    saveArrConfig({
      indexers: configuredIndexers.filter((idx) => idx.id !== id)
    });
  }

  async function handleProwlarrImport() {
    if (importingProwlarr) return;
    importingProwlarr = true;
    try {
      const imported = await importFromProwlarr(prowlarrUrl, prowlarrKey);
      if (imported.length === 0) {
        notify('No enabled torrent indexers found in Prowlarr', 'info');
        return;
      }
      const existingIds = new Set(configuredIndexers.map((i) => i.id));
      const merged = [
        ...configuredIndexers,
        ...imported.filter((i) => !existingIds.has(i.id))
      ];
      saveArrConfig({ indexers: merged });
      prowlarrImportOpen = false;
      notify(`Imported ${imported.length} indexers from Prowlarr`, 'success');
    } catch (err) {
      notify(`Prowlarr import failed: ${err?.message ?? err}`, 'error');
    } finally {
      importingProwlarr = false;
    }
  }
</script>

<section class="space-y-4">
  <div class="inline-flex rounded-lg border border-border bg-card p-1" role="tablist">
    {#each [
      ['qbt', 'qBittorrent'],
      ['indexers', `Indexers (${configuredIndexers.filter((i) => i.enabled).length})`],
      ['quality', 'Quality & Metadata']
    ] as [id, title] (id)}
      <button
        type="button"
        role="tab"
        aria-selected={subTab === id}
        onclick={() => (subTab = id)}
        class="rounded-md px-3 py-1.5 text-xs font-semibold transition-colors {subTab === id
          ? 'bg-primary text-primary-foreground'
          : 'text-muted-foreground hover:text-foreground'}"
      >
        {title}
      </button>
    {/each}
  </div>

  {#if subTab === 'qbt'}
    <div class="divide-y rounded-lg border bg-card">
      <form
        onsubmit={(e) => {
          e.preventDefault();
          handleTestQbt();
        }}
        class="space-y-3 px-4 py-3.5"
      >
        <div class="flex items-start justify-between gap-3">
          <div>
            <div class="flex items-center gap-2">
              <p class={label}>qBittorrent WebUI</p>
              <Badge
                variant={arr.qbtConnected ? 'default' : 'secondary'}
                class="px-1.5 py-0 text-[10px] {arr.qbtConnected
                  ? 'border border-success/25 bg-success/10 text-success'
                  : ''}"
              >
                {arr.qbtConnected
                  ? `Connected${arr.qbtVersion ? ` · ${arr.qbtVersion}` : ''}`
                  : 'Not connected'}
              </Badge>
            </div>
            <p class={hint}>
              In qBittorrent, enable Tools → Options → Web UI. Leave username &amp; password blank
              only if "Bypass authentication for clients on localhost" is enabled.
            </p>
          </div>
          <Button type="submit" size="sm" variant="default" disabled={testing}>
            {#if testing}
              <Icon name="loader" class="size-3.5 animate-spin" />
            {/if}
            {testing ? 'Connecting…' : arr.qbtConnected ? 'Reconnect' : 'Connect'}
          </Button>
        </div>

        {#if !isTauri}
          <div class="rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-[11px] text-warning">
            Running in browser preview — browsers block qBittorrent cookies/CORS. Launch Kino with
            <code class="rounded bg-black/30 px-1">npm run tauri dev</code> or the desktop/Android app to connect directly.
          </div>
        {/if}

        <div class="grid gap-2.5 sm:grid-cols-3">
          <div class="sm:col-span-3">
            <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="qbt-url">
              WebUI URL
            </label>
            <Input
              id="qbt-url"
              value={arr.config.url}
              oninput={(e) => updateField('url', e.currentTarget.value)}
              placeholder="http://localhost:8080 or http://192.168.1.10:8080"
              class="h-8 text-xs"
            />
          </div>
          <div>
            <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="qbt-user">
              Username
            </label>
            <Input
              id="qbt-user"
              value={arr.config.username}
              oninput={(e) => updateField('username', e.currentTarget.value)}
              placeholder="admin"
              autocomplete="username"
              class="h-8 text-xs"
            />
          </div>
          <div class="sm:col-span-2">
            <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="qbt-pass">
              Password
            </label>
            <div class="relative">
              <Input
                id="qbt-pass"
                type={showPassword ? 'text' : 'password'}
                value={arr.config.password}
                oninput={(e) => updateField('password', e.currentTarget.value)}
                placeholder="••••••••"
                autocomplete="current-password"
                class="h-8 pr-8 text-xs"
              />
              <button
                type="button"
                onclick={() => (showPassword = !showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                class="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <Icon name={showPassword ? 'eye-off' : 'eye'} class="size-3.5" />
              </button>
            </div>
          </div>
        </div>

        <label class="flex items-center gap-2 pt-0.5 text-xs text-muted-foreground">
          <Switch
            checked={Boolean(arr.config.insecureTls)}
            onchange={(v) => updateField('insecureTls', v)}
            aria-label="Ignore self-signed SSL certificates"
          />
          Ignore self-signed SSL certificates (for local HTTPS)
        </label>

        {#if testStatus}
          <div class="flex items-center gap-2 rounded-md border border-success/25 bg-success/10 px-3 py-2 text-xs text-success">
            <Icon name="circle-check" class="size-4 shrink-0" />
            <span>{testStatus}</span>
          </div>
        {:else if testError}
          <div class="flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <Icon name="circle-x" class="size-4 shrink-0" />
            <span>{testError}</span>
          </div>
        {/if}
      </form>

      <div class="space-y-3 px-4 py-3.5">
        <div class="flex items-start justify-between gap-3">
          <div>
            <p class={label}>Categories & Save Paths</p>
            <p class={hint}>Auto-detected from your media server when left blank; override anytime.</p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={detectingPaths}
            onclick={handleAutoDetectPaths}
          >
            {#if detectingPaths}
              <Icon name="loader" class="size-3.5 animate-spin" />
            {/if}
            {detectingPaths ? 'Detecting…' : 'Auto-detect'}
          </Button>
        </div>
        <div class="grid gap-2.5 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="qbt-mcat">
              Movie category
            </label>
            <Input
              id="qbt-mcat"
              value={arr.config.movieCategory}
              oninput={(e) => updateField('movieCategory', e.currentTarget.value)}
              placeholder="movies"
              class="h-8 text-xs"
            />
          </div>
          <div>
            <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="qbt-tcat">
              TV category
            </label>
            <Input
              id="qbt-tcat"
              value={arr.config.tvCategory}
              oninput={(e) => updateField('tvCategory', e.currentTarget.value)}
              placeholder="tv"
              class="h-8 text-xs"
            />
          </div>
          <div>
            <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="qbt-mpath">
              Movie save path (optional)
            </label>
            <Input
              id="qbt-mpath"
              value={arr.config.movieSavePath}
              oninput={(e) => updateField('movieSavePath', e.currentTarget.value)}
              placeholder="Use qBittorrent default"
              class="h-8 text-xs"
            />
          </div>
          <div>
            <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="qbt-tpath">
              TV save path (optional)
            </label>
            <Input
              id="qbt-tpath"
              value={arr.config.tvSavePath}
              oninput={(e) => updateField('tvSavePath', e.currentTarget.value)}
              placeholder="Use qBittorrent default"
              class="h-8 text-xs"
            />
          </div>
        </div>
      </div>
    </div>

  {:else if subTab === 'indexers'}
    <div class="space-y-4">
      <div class="rounded-lg border bg-card">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <div>
            <p class={label}>Your Indexers</p>
            <p class={hint}>
              Add indexers from a remote directory URL, connect Torznab / UNIT3D / RSS feeds, or sync Prowlarr.
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="default" onclick={openAddModal}>
              Add Indexer
            </Button>
            <Button size="sm" variant="outline" disabled={testingAllIndexers} onclick={testAllEnabledIndexers}>
              {#if testingAllIndexers}
                <Icon name="loader" class="size-3.5 animate-spin" />
              {/if}
              {testingAllIndexers ? 'Testing…' : 'Test All'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onclick={() => (prowlarrImportOpen = !prowlarrImportOpen)}
            >
              Sync Prowlarr
            </Button>
          </div>
        </div>

        {#if prowlarrImportOpen}
          <div class="border-b bg-secondary/30 px-4 py-3">
            <p class="mb-2 text-xs font-medium">One-click import from an existing Prowlarr server</p>
            <div class="grid gap-2 sm:grid-cols-6">
              <Input
                bind:value={prowlarrUrl}
                placeholder="http://localhost:9696"
                class="h-8 text-xs sm:col-span-3"
              />
              <Input
                bind:value={prowlarrKey}
                type="password"
                placeholder="Prowlarr API Key"
                class="h-8 text-xs sm:col-span-2"
              />
              <Button size="sm" disabled={importingProwlarr} onclick={handleProwlarrImport} class="sm:col-span-1">
                {importingProwlarr ? 'Importing…' : 'Import'}
              </Button>
            </div>
          </div>
        {/if}

        {#if configuredIndexers.length === 0}
          <div class="space-y-3 px-4 py-8 text-center">
            <div>
              <p class="text-xs font-semibold text-foreground">No indexers configured yet</p>
              <p class="mx-auto mt-1 max-w-md text-[11px] text-muted-foreground">
                Kino ships with no built-in trackers. Connect your own <strong>Prowlarr</strong> server
                for one-click sync, or add a Torznab / UNIT3D / RSS feed or external JSON preset URL.
              </p>
            </div>
            <div class="flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" variant="default" onclick={() => (prowlarrImportOpen = true)}>
                Sync Prowlarr
              </Button>
              <Button size="sm" variant="outline" onclick={openAddModal}>
                Add Indexer / Preset URL
              </Button>
            </div>
          </div>
        {:else}
          <div class="divide-y">
            {#each configuredIndexers as idx (idx.id)}
              {@const health = indexerHealth[idx.id]}
              <div class="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <p class="text-xs font-semibold text-foreground">{idx.name}</p>
                    <Badge variant="secondary" class="px-1.5 py-0 text-[9px] uppercase">
                      {idx.protocol || 'torznab'}
                    </Badge>
                    {#each idx.categories ?? [] as cat (cat)}
                      <Badge variant="outline" class="px-1.5 py-0 text-[9px]">{cat}</Badge>
                    {/each}
                    {#if health && !health.testing}
                      {#if health.ok}
                        <span class="text-[10px] font-medium text-success">
                          OK · {health.count} hits · {health.latencyMs}ms
                        </span>
                      {:else}
                        <span class="text-[10px] font-medium text-destructive" title={health.error}>
                          Failed ({health.error.slice(0, 42)})
                        </span>
                      {/if}
                    {/if}
                  </div>
                  <p class="mt-0.5 truncate text-[11px] text-muted-foreground">{idx.url}</p>
                </div>
                <div class="flex shrink-0 items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    class="h-7 px-2 text-[11px]"
                    disabled={health?.testing}
                    onclick={() => runIndexerTest(idx)}
                  >
                    {health?.testing ? 'Testing…' : 'Test'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    class="h-7 px-2 text-[11px]"
                    onclick={() => openEditModal(idx)}
                  >
                    Edit
                  </Button>
                  <Switch
                    checked={idx.enabled}
                    onchange={(v) => toggleIndexer(idx.id, v)}
                    aria-label="Enable {idx.name}"
                  />
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    class="text-muted-foreground hover:text-destructive"
                    onclick={() => removeIndexer(idx.id)}
                    title="Remove indexer"
                  >
                    <Icon name="trash" class="size-3.5" />
                  </Button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>

  {:else}
    <div class="divide-y rounded-lg border bg-card">
      <div class={row}>
        <div>
          <p class={label}>Preferred quality</p>
          <p class={hint}>Used by Auto-Grab and to rank releases at the top of Interactive Search.</p>
        </div>
        <Select
          value={arr.config.preferredQuality}
          options={qualityOptions}
          aria-label="Preferred quality"
          onValueChange={(v) => updateField('preferredQuality', v)}
          class="w-36"
        />
      </div>

      <div class={row}>
        <div>
          <p class={label}>Prefer HEVC / x265</p>
          <p class={hint}>Boost smaller HEVC/AV1 encodes when ranking releases.</p>
        </div>
        <Switch
          checked={arr.config.preferHevc}
          onchange={(v) => updateField('preferHevc', v)}
          aria-label="Prefer HEVC"
        />
      </div>

      <div class={row}>
        <div>
          <p class={label}>Auto-scan library on completion</p>
          <p class={hint}>
            Trigger a Jellyfin, Emby, or Plex library scan when a Kino download finishes.
          </p>
        </div>
        <Switch
          checked={arr.config.autoRefreshLibrary}
          onchange={(v) => updateField('autoRefreshLibrary', v)}
          aria-label="Auto-scan library on completion"
        />
      </div>

      <div class="space-y-2 px-4 py-3.5">
        <div>
          <p class={label}>TMDB API key (optional)</p>
          <p class={hint}>
            Discovery works out of the box with Cinemeta, TVMaze &amp; Jikan. Add a free TMDB API key
            or Read Access Token for TMDB trending &amp; search.
          </p>
        </div>
        <Input
          type="password"
          value={arr.config.tmdbApiKey}
          oninput={(e) => updateField('tmdbApiKey', e.currentTarget.value)}
          placeholder="Optional TMDB v3 API key or v4 Bearer token"
          autocomplete="off"
          class="h-8 text-xs"
        />
      </div>
    </div>
  {/if}
</section>

<AddIndexerModal
  open={modalOpen}
  editing={editingIndexer}
  onsave={saveIndexer}
  onsaveall={saveManyIndexers}
  ondelete={removeIndexer}
  onclose={() => (modalOpen = false)}
/>
