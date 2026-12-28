<script>
  import { untrack } from 'svelte';
  import { Dialog } from 'bits-ui';
  import { INDEXER_CATALOG, catalogEntryById } from './arr/indexerCatalog.js';
  import {
    fetchCardigannDefinitionFromUrl,
    fetchRemoteDirectory,
    parseCardigannYaml,
    parsePresetJson
  } from './arr/cardigann.js';
  import { testIndexer } from './arr/indexers.js';
  import { arr, saveArrConfig } from './arr/store.svelte.js';
  import { notify } from './state.svelte.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';
  import Badge from './ui/Badge.svelte';
  import Switch from './ui/Switch.svelte';

  let { open = false, editing = null, onsave, onsaveall = null, ondelete = null, onclose } = $props();

  let tab = $state('directory'); // 'directory' | 'direct' | 'paste'
  let directoryInput = $state(arr.config.directoryUrl || '');
  let dirSearch = $state('');
  let dirResult = $state(null);
  let dirLoading = $state(false);
  let dirError = $state('');
  let fetchingDefId = $state('');
  let refreshingDef = $state(false);

  let pasteDraft = $state('');
  let pasteError = $state('');

  let draft = $state(null);
  let testing = $state(false);
  let testResult = $state(null);
  let showCredentials = $state(false);

  const selectedCatalogEntry = $derived(
    draft?.definitionId ? catalogEntryById(draft.definitionId) : null
  );

  const filteredDirEntries = $derived.by(() => {
    const entries = dirResult?.entries ?? [];
    const q = dirSearch.trim().toLowerCase();
    const list = q
      ? entries.filter(
          (e) =>
            String(e.name ?? '').toLowerCase().includes(q) ||
            String(e.id ?? '').toLowerCase().includes(q) ||
            String(e.description ?? '').toLowerCase().includes(q)
        )
      : entries;
    return list.slice(0, 80);
  });

  $effect(() => {
    const isOpen = open;
    const target = editing;
    if (!isOpen) return;
    untrack(() => {
      testResult = null;
      pasteError = '';
      dirError = '';
      directoryInput = arr.config.directoryUrl || directoryInput;
      if (target) {
        draft = {
          ...target,
          categories: Array.isArray(target.categories) ? [...target.categories] : ['Movies', 'TV'],
          apiKey: target.apiKey ?? '',
          cookie: target.cookie ?? '',
          enabled: target.enabled !== false
        };
        showCredentials = Boolean(target.privacy === 'private' || target.apiKey || target.cookie);
      } else {
        draft = null;
        dirSearch = '';
        showCredentials = false;
        if (arr.config.directoryUrl && !dirResult) {
          loadDirectory(false);
        }
      }
    });
  });

  async function loadDirectory(force = false) {
    const url = directoryInput.trim();
    if (!url || dirLoading) return;
    dirLoading = true;
    dirError = '';
    try {
      dirResult = await fetchRemoteDirectory(url, { force });
      if (url !== arr.config.directoryUrl) {
        saveArrConfig({ directoryUrl: url });
      }
      if (dirResult.entries.length === 0) {
        dirError = 'No indexer definitions found at this URL.';
      }
    } catch (err) {
      dirError = String(err?.message ?? err);
      dirResult = null;
    } finally {
      dirLoading = false;
    }
  }

  async function pickDirectoryEntry(entry) {
    if (entry.kind === 'preset') {
      testResult = null;
      draft = {
        ...entry,
        id: `${entry.id}-${Date.now().toString(36)}`,
        categories: [...entry.categories]
      };
      showCredentials = entry.privacy === 'private';
      return;
    }

    if (fetchingDefId) return;
    fetchingDefId = entry.id;
    dirError = '';
    try {
      const parsed = await fetchCardigannDefinitionFromUrl(entry.rawUrl);
      draft = {
        id: `hub-${parsed.id}-${Date.now().toString(36)}`,
        definitionId: 'cardigann-yaml',
        definitionUrl: entry.rawUrl,
        name: parsed.name || entry.name,
        privacy: parsed.privacy,
        protocol: 'html',
        categories: ['Movies', 'TV', 'Anime'],
        url: parsed.links[0] || '',
        mirrors: parsed.links,
        apiKey: '',
        cookie: '',
        enabled: true,
        scrapeSpec: {
          searchPath: parsed.searchPath || '/search?q={query}',
          method: parsed.method || 'GET',
          responseType: parsed.responseType || 'html',
          inputs: parsed.inputs || {},
          settings: parsed.settings || {},
          rowSelector: parsed.rowSelector,
          rowAttribute: parsed.rowAttribute || '',
          fields: parsed.fields
        }
      };
      showCredentials = parsed.privacy === 'private';
    } catch (err) {
      dirError = `Could not load ${entry.name}: ${err?.message ?? err}`;
    } finally {
      fetchingDefId = '';
    }
  }

  function addAllPresetEntries() {
    const presets = (dirResult?.entries ?? []).filter((e) => e.kind === 'preset');
    if (presets.length === 0) return;
    if (onsaveall) {
      onsaveall(presets);
    } else {
      for (const entry of presets) onsave?.(entry);
    }
    onclose?.();
  }

  async function refreshExistingDefinition() {
    if (!draft?.definitionUrl || refreshingDef) return;
    refreshingDef = true;
    try {
      const parsed = await fetchCardigannDefinitionFromUrl(draft.definitionUrl);
      draft = {
        ...draft,
        mirrors: parsed.links?.length ? parsed.links : draft.mirrors,
        url: draft.url || parsed.links[0] || '',
        scrapeSpec: {
          searchPath: parsed.searchPath || draft.scrapeSpec?.searchPath || '/search?q={query}',
          method: parsed.method || draft.scrapeSpec?.method || 'GET',
          responseType: parsed.responseType || draft.scrapeSpec?.responseType || 'html',
          inputs: Object.keys(parsed.inputs || {}).length ? parsed.inputs : draft.scrapeSpec?.inputs || {},
          settings: Object.keys(parsed.settings || {}).length ? parsed.settings : draft.scrapeSpec?.settings || {},
          rowSelector: parsed.rowSelector || draft.scrapeSpec?.rowSelector || '',
          rowAttribute: parsed.rowAttribute || draft.scrapeSpec?.rowAttribute || '',
          fields: Object.keys(parsed.fields || {}).length ? parsed.fields : draft.scrapeSpec?.fields || {}
        }
      };
      notify(`Updated definition for ${draft.name}`, 'success');
    } catch (err) {
      notify(`Update failed: ${err?.message ?? err}`, 'error');
    } finally {
      refreshingDef = false;
    }
  }

  function pickCatalogItem(entry) {
    testResult = null;
    draft = {
      id: `${entry.definitionId}-${Date.now().toString(36)}`,
      definitionId: entry.definitionId,
      name: entry.name,
      privacy: entry.privacy,
      protocol: entry.protocol,
      categories: [...entry.categories],
      url: entry.defaultUrl || '',
      apiKey: '',
      cookie: '',
      enabled: true
    };
    showCredentials = entry.privacy === 'private' || Boolean(entry.fields?.length);
  }

  const PRESET_TEMPLATE = JSON.stringify(
    [
      {
        name: 'Example RSS Feed',
        protocol: 'rss',
        categories: ['Movies', 'TV'],
        url: 'https://indexer.example.com/rss?q={query}'
      }
    ],
    null,
    2
  );

  async function copyPresetTemplate() {
    try {
      await navigator.clipboard.writeText(PRESET_TEMPLATE);
      notify('JSON preset template copied to clipboard', 'success');
    } catch {
      pasteDraft = PRESET_TEMPLATE;
      notify('Inserted JSON preset template into editor', 'info');
    }
  }

  function importPastedDefinition() {
    pasteError = '';
    const text = pasteDraft.trim();
    if (!text) return;

    // Auto-detect JSON preset vs Cardigann YAML
    if (text.startsWith('[') || text.startsWith('{')) {
      try {
        const list = parsePresetJson(text);
        if (list.length === 0) {
          pasteError = 'No valid indexers found in JSON.';
          return;
        }
        if (list.length === 1) {
          draft = list[0];
          pasteDraft = '';
          return;
        }
        if (onsaveall) {
          onsaveall(list);
        } else {
          for (const item of list) onsave?.(item);
        }
        pasteDraft = '';
        onclose?.();
        return;
      } catch (err) {
        pasteError = String(err?.message ?? err);
        return;
      }
    }

    try {
      const parsed = parseCardigannYaml(text);
      draft = {
        id: `yml-${parsed.id}-${Date.now().toString(36)}`,
        definitionId: 'cardigann-yaml',
        name: parsed.name || parsed.id,
        privacy: parsed.privacy,
        protocol: 'html',
        categories: ['Movies', 'TV', 'Anime'],
        url: parsed.links[0] || '',
        mirrors: parsed.links,
        apiKey: '',
        cookie: '',
        enabled: true,
        scrapeSpec: {
          searchPath: parsed.searchPath || '/search?q={query}',
          method: parsed.method || 'GET',
          responseType: parsed.responseType || 'html',
          inputs: parsed.inputs || {},
          settings: parsed.settings || {},
          rowSelector: parsed.rowSelector,
          rowAttribute: parsed.rowAttribute || '',
          fields: parsed.fields
        }
      };
      showCredentials = parsed.privacy === 'private';
      pasteDraft = '';
    } catch (err) {
      pasteError = String(err?.message ?? err);
    }
  }

  function toggleCategory(cat) {
    if (!draft) return;
    const has = draft.categories.includes(cat);
    const next = has ? draft.categories.filter((c) => c !== cat) : [...draft.categories, cat];
    if (next.length > 0) draft.categories = next;
  }

  async function handleTest() {
    if (!draft || testing) return;
    testing = true;
    testResult = null;
    try {
      testResult = await testIndexer(draft);
    } finally {
      testing = false;
    }
  }

  function handleSave(e) {
    e?.preventDefault();
    if (!draft) return;
    const name = String(draft.name ?? '').trim();
    const url = String(draft.url ?? '').trim();
    if (!name) {
      notify('Enter a name for this indexer', 'error');
      return;
    }
    if (!url) {
      notify('Enter the indexer URL', 'error');
      return;
    }
    onsave?.({ ...draft, name, url });
    onclose?.();
  }

  function handleDelete() {
    if (!editing || !ondelete) return;
    ondelete(editing.id);
    onclose?.();
  }
</script>

<Dialog.Root
  {open}
  onOpenChange={(next) => {
    if (!next) onclose?.();
  }}
>
  <Dialog.Portal>
    {#if open}
      <Dialog.Overlay class="animate-fade-in fixed inset-0 z-50 bg-black/80" />
      <Dialog.Content
        class="fixed top-1/2 left-1/2 z-[51] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-border bg-background shadow-2xl shadow-black/75 outline-none {draft
          ? 'max-w-lg'
          : 'max-w-2xl'}"
      >
        <Dialog.Title class="sr-only">
          {editing ? `Edit ${editing.name}` : draft ? `Configure ${draft.name}` : 'Add Indexer'}
        </Dialog.Title>
        <Dialog.Description class="sr-only">
          Search a remote indexer directory, connect a direct protocol URL, or import JSON/YAML.
        </Dialog.Description>

        <!-- Header -->
        <div class="flex items-center justify-between gap-3 border-b border-border bg-card px-4 py-3">
          <div class="flex min-w-0 items-center gap-2">
            {#if draft && !editing}
              <Button
                size="icon-xs"
                variant="ghost"
                onclick={() => (draft = null)}
                aria-label="Back"
              >
                <Icon name="arrow-left" class="size-4" />
              </Button>
            {/if}
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <h3 class="truncate text-sm font-semibold">
                  {editing ? editing.name : draft ? draft.name : 'Add Indexer'}
                </h3>
                {#if draft}
                  <Badge variant="secondary" class="px-1.5 py-0 text-[9px] uppercase">
                    {draft.protocol || 'torznab'}
                  </Badge>
                {/if}
              </div>
              <p class="truncate text-[11px] text-muted-foreground">
                {draft
                  ? selectedCatalogEntry?.description || 'Configure URL, categories, and credentials.'
                  : 'Load a remote directory URL, connect a direct feed, or import JSON / YAML.'}
              </p>
            </div>
          </div>

          <Button size="icon-xs" variant="ghost" onclick={() => onclose?.()} aria-label="Close">
            <Icon name="x" class="size-4" />
          </Button>
        </div>

        {#if !draft}
          <div class="max-h-[72vh] space-y-3.5 overflow-y-auto p-4">
            <!-- Mode switcher -->
            <div class="inline-flex rounded-md border border-border bg-card p-0.5">
              {#each [
                ['directory', 'Directory URL'],
                ['direct', 'Direct Protocol'],
                ['paste', 'Paste JSON / YAML']
              ] as [id, label] (id)}
                <button
                  type="button"
                  onclick={() => (tab = id)}
                  class="rounded px-3 py-1 text-[11px] font-medium transition-colors {tab === id
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground'}"
                >
                  {label}
                </button>
              {/each}
            </div>

            {#if tab === 'directory'}
              <div class="space-y-3">
                <form
                  onsubmit={(e) => {
                    e.preventDefault();
                    loadDirectory(true);
                  }}
                  class="flex gap-2"
                >
                  <Input
                    bind:value={directoryInput}
                    placeholder="Preset JSON URL or GitHub Cardigann repo (owner/repo)…"
                    class="h-8 flex-1 text-xs"
                  />
                  <Button type="submit" size="sm" disabled={dirLoading || !directoryInput.trim()}>
                    {#if dirLoading}
                      <Icon name="loader" class="size-3.5 animate-spin" />
                    {/if}
                    {dirLoading ? 'Loading…' : 'Load'}
                  </Button>
                </form>

                <!-- Opt-in community directory examples -->
                <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span>Examples:</span>
                  {#each [
                    [
                      'https://gist.githubusercontent.com/MuhammadFarhanz/fd251a23f5c32dc70d5a528c814bc35b/raw/indexers.txt',
                      'Public Presets (JSON)'
                    ],
                    ['Prowlarr/Indexers', 'Prowlarr/Indexers (GPL-3.0)'],
                    ['Jackett/Jackett', 'Jackett/Jackett (GPL-2.0)']
                  ] as [repo, label] (repo)}
                    <button
                      type="button"
                      disabled={dirLoading}
                      onclick={() => {
                        directoryInput = repo;
                        loadDirectory(false);
                      }}
                      class="rounded border border-border bg-card px-2 py-0.5 font-mono text-[10px] text-foreground transition-colors hover:border-primary/60 hover:bg-accent/50 disabled:opacity-50"
                    >
                      {label}
                    </button>
                  {/each}
                </div>

                {#if dirError}
                  <p class="text-xs text-destructive">{dirError}</p>
                {/if}

                {#if dirResult?.entries?.length > 0}
                  <div class="flex flex-wrap items-center gap-2">
                    <div class="relative flex-1">
                      <Icon
                        name="search"
                        class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                      />
                      <Input
                        bind:value={dirSearch}
                        placeholder="Search {dirResult.entries.length} indexers…"
                        class="h-8 pl-8 text-xs"
                      />
                    </div>
                    {#if dirResult.kind === 'json-preset'}
                      <Button size="sm" variant="outline" onclick={addAllPresetEntries}>
                        Add All ({dirResult.entries.length})
                      </Button>
                    {/if}
                  </div>

                  <div class="grid gap-1.5 sm:grid-cols-2 md:grid-cols-3">
                    {#each filteredDirEntries as entry (entry.id)}
                      <button
                        type="button"
                        disabled={Boolean(fetchingDefId)}
                        onclick={() => pickDirectoryEntry(entry)}
                        class="flex items-center justify-between gap-2 rounded-md border border-border/80 bg-card px-3 py-2 text-left transition-colors hover:border-primary/60 hover:bg-accent/40 disabled:opacity-60"
                      >
                        <div class="min-w-0">
                          <p class="truncate text-xs font-medium text-foreground">{entry.name}</p>
                          <p class="truncate font-mono text-[10px] text-muted-foreground">
                            {entry.kind === 'yaml'
                              ? `v${entry.version} · ${entry.id}.yml`
                              : `${entry.protocol} · ${(entry.categories ?? []).join('/')}`}
                          </p>
                        </div>
                        {#if fetchingDefId === entry.id}
                          <Icon name="loader" class="size-3.5 shrink-0 animate-spin text-primary" />
                        {:else}
                          <Icon name="plus" class="size-3.5 shrink-0 text-muted-foreground" />
                        {/if}
                      </button>
                    {/each}
                  </div>
                {:else if !dirLoading}
                  <div class="rounded-lg border border-dashed border-border bg-card/40 px-4 py-6 text-center">
                    <p class="text-xs font-medium text-foreground">Connect an external indexer directory</p>
                    <p class="mx-auto mt-1 max-w-md text-[11px] text-muted-foreground">
                      Pick a community Cardigann repo above (cached 24h), paste your own
                      <strong>JSON preset URL</strong> (<code class="rounded bg-secondary px-1">https://…/indexers.json</code>),
                      or use <strong>Sync Prowlarr</strong> if you already run Prowlarr.
                    </p>
                  </div>
                {/if}
              </div>

            {:else if tab === 'direct'}
              <div class="space-y-2">
                {#each INDEXER_CATALOG as entry (entry.definitionId)}
                  <button
                    type="button"
                    onclick={() => pickCatalogItem(entry)}
                    class="flex w-full flex-col items-start gap-1.5 rounded-lg border border-border/80 bg-card p-3.5 text-left transition-colors hover:border-primary/60 hover:bg-accent/40"
                  >
                    <div class="flex w-full items-center justify-between gap-2">
                      <span class="text-xs font-semibold text-foreground">{entry.name}</span>
                      <Badge variant="secondary" class="px-1.5 py-0 text-[9px] uppercase">
                        {entry.protocol}
                      </Badge>
                    </div>
                    <p class="text-[11px] leading-snug text-muted-foreground">
                      {entry.description}
                    </p>
                  </button>
                {/each}
              </div>

            {:else}
              <div class="space-y-3 rounded-lg border border-border bg-card p-3.5">
                <div class="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p class="text-xs font-semibold">Paste JSON Preset or Cardigann YAML</p>
                    <p class="mt-0.5 text-[11px] text-muted-foreground">
                      Paste a JSON array of indexers (imports all at once) or a single Cardigann `.yml` definition.
                    </p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onclick={copyPresetTemplate}>
                    Copy JSON Template
                  </Button>
                </div>
                <textarea
                  bind:value={pasteDraft}
                  rows="8"
                  placeholder={'[{"name": "My Feed", "protocol": "rss", "url": "https://example.com/rss?q={query}"}]'}
                  class="w-full rounded-md border border-input bg-background p-2.5 font-mono text-[11px] text-foreground outline-none focus-visible:border-ring"
                ></textarea>
                {#if pasteError}
                  <p class="text-xs text-destructive">{pasteError}</p>
                {/if}
                <Button size="sm" disabled={!pasteDraft.trim()} onclick={importPastedDefinition}>
                  Import
                </Button>
              </div>
            {/if}
          </div>

        {:else}
          <!-- Configure Form -->
          <form onsubmit={handleSave}>
            <div class="max-h-[64vh] space-y-4 overflow-y-auto p-4">
              <div class="flex items-end gap-3">
                <div class="min-w-0 flex-1">
                  <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="idx-name">
                    Name
                  </label>
                  <Input id="idx-name" bind:value={draft.name} class="h-8 text-xs" />
                </div>
                <label class="flex h-8 shrink-0 items-center gap-2 rounded-md border border-border bg-card px-2.5 text-xs font-medium">
                  <Switch bind:checked={draft.enabled} aria-label="Enabled" />
                  Enabled
                </label>
              </div>

              <div class="space-y-1.5">
                <label class="block text-[11px] font-medium text-muted-foreground" for="idx-url">
                  Endpoint URL
                </label>
                <Input
                  id="idx-url"
                  bind:value={draft.url}
                  placeholder={selectedCatalogEntry?.urlPlaceholder || 'https://...'}
                  class="h-8 text-xs"
                />
                {#if (draft.mirrors?.length ?? 0) > 1}
                  <div class="flex flex-wrap items-center gap-1 pt-0.5">
                    <span class="text-[10px] text-muted-foreground">Mirrors:</span>
                    {#each draft.mirrors as mirror (mirror)}
                      <button
                        type="button"
                        onclick={() => (draft.url = mirror)}
                        class="rounded border px-2 py-0.5 text-[10px] font-medium transition-colors {draft.url === mirror
                          ? 'border-primary bg-primary/15 text-primary'
                          : 'border-border bg-card text-muted-foreground hover:text-foreground'}"
                      >
                        {mirror.replace(/^https?:\/\//, '')}
                      </button>
                    {/each}
                  </div>
                {/if}
                {#if draft.definitionUrl}
                  <div class="pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={refreshingDef}
                      onclick={refreshExistingDefinition}
                    >
                      {#if refreshingDef}
                        <Icon name="loader" class="size-3.5 animate-spin" />
                      {/if}
                      {refreshingDef ? 'Updating…' : 'Update Definition'}
                    </Button>
                  </div>
                {/if}
              </div>

              <div>
                <p class="mb-1.5 text-[11px] font-medium text-muted-foreground">Categories</p>
                <div class="flex flex-wrap gap-1.5">
                  {#each ['Movies', 'TV', 'Anime'] as cat (cat)}
                    {@const active = draft.categories.includes(cat)}
                    <button
                      type="button"
                      onclick={() => toggleCategory(cat)}
                      class="rounded-md border px-2.5 py-1 text-xs font-medium transition-colors {active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-card text-muted-foreground hover:text-foreground'}"
                    >
                      {cat}
                    </button>
                  {/each}
                </div>
              </div>

              <div class="rounded-lg border border-border bg-card/50">
                <button
                  type="button"
                  onclick={() => (showCredentials = !showCredentials)}
                  class="flex w-full items-center justify-between px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <span>Credentials (API Key / Cookie)</span>
                  <Icon name={showCredentials ? 'chevron-up' : 'chevron-down'} class="size-3.5" />
                </button>

                {#if showCredentials}
                  <div class="grid gap-2.5 border-t border-border p-3 sm:grid-cols-2">
                    <div>
                      <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="idx-key">
                        API Key / Token
                      </label>
                      <Input
                        id="idx-key"
                        type="password"
                        bind:value={draft.apiKey}
                        placeholder="Optional"
                        autocomplete="off"
                        class="h-8 text-xs"
                      />
                    </div>
                    <div>
                      <label class="mb-1 block text-[11px] font-medium text-muted-foreground" for="idx-cookie">
                        Cookie
                      </label>
                      <Input
                        id="idx-cookie"
                        type="password"
                        bind:value={draft.cookie}
                        placeholder="Optional cookie"
                        autocomplete="off"
                        class="h-8 text-xs"
                      />
                    </div>
                  </div>
                {/if}
              </div>

              {#if testResult}
                <div
                  class="flex items-center gap-2 rounded-md border px-3 py-2 text-xs {testResult.ok
                    ? 'border-success/25 bg-success/10 text-success'
                    : 'border-destructive/40 bg-destructive/10 text-destructive'}"
                >
                  <Icon name={testResult.ok ? 'circle-check' : 'circle-x'} class="size-4 shrink-0" />
                  <span class="min-w-0 flex-1">
                    {#if testResult.ok}
                      Connected · {testResult.count} sample results in {testResult.latencyMs}ms
                    {:else}
                      {testResult.error}
                    {/if}
                  </span>
                </div>
              {/if}
            </div>

            <div class="flex items-center justify-between gap-2 border-t border-border bg-card px-4 py-3">
              <div>
                {#if editing && ondelete}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onclick={handleDelete}
                  >
                    Delete
                  </Button>
                {/if}
              </div>

              <div class="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onclick={() => onclose?.()}>
                  Cancel
                </Button>
                <Button type="button" variant="outline" size="sm" disabled={testing} onclick={handleTest}>
                  {#if testing}
                    <Icon name="loader" class="size-3.5 animate-spin" />
                  {/if}
                  {testing ? 'Testing…' : 'Test'}
                </Button>
                <Button type="submit" size="sm">
                  {editing ? 'Save' : 'Add Indexer'}
                </Button>
              </div>
            </div>
          </form>
        {/if}
      </Dialog.Content>
    {/if}
  </Dialog.Portal>
</Dialog.Root>
