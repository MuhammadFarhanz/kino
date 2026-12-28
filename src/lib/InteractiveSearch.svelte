<script>
  import { untrack } from 'svelte';
  import { buildSearchQuery, searchReleases } from './arr/indexers.js';
  import { formatBytes } from './arr/qbittorrent.js';
  import { arr, grabRelease, isQbtConfigured } from './arr/store.svelte.js';
  import { navigate, notify } from './state.svelte.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';
  import Badge from './ui/Badge.svelte';

  let {
    media = null,
    season = null,
    episode = null,
    initialQuery = '',
    autoSearch = true,
    scopeLabel = ''
  } = $props();

  let queryDraft = $state('');
  let releases = $state([]);
  let indexerStats = $state([]);
  let loading = $state(false);
  let hasSearched = $state(false);

  // Local table filters & sort
  let textFilter = $state('');
  let qualityFilter = $state('all');
  let indexerFilter = $state('all');
  let sortMode = $state('score'); // 'score' | 'seeders' | 'size_desc' | 'size_asc' | 'newest'

  let grabbingId = $state('');
  let grabbedIds = $state({});

  const qbtReady = $derived(isQbtConfigured());

  function formatAge(dateStr) {
    if (!dateStr) return '—';
    const ts = Date.parse(dateStr);
    if (!Number.isFinite(ts)) return '—';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))}m`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
    const days = Math.floor(diffSec / 86400);
    if (days < 60) return `${days}d`;
    if (days < 365) return `${Math.floor(days / 30)}mo`;
    return `${(days / 365).toFixed(1)}y`;
  }

  const filteredReleases = $derived.by(() => {
    const term = textFilter.trim().toLowerCase();
    let list = releases.filter((r) => {
      if (qualityFilter !== 'all' && r.parsed?.resolution !== qualityFilter) return false;
      if (indexerFilter !== 'all') {
        const idxName = String(r.indexer ?? '');
        if (idxName !== indexerFilter && !idxName.startsWith(`${indexerFilter} (`)) return false;
      }
      if (term && !r.title.toLowerCase().includes(term) && !String(r.indexer ?? '').toLowerCase().includes(term)) {
        return false;
      }
      return true;
    });

    if (sortMode === 'seeders') {
      list = [...list].sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0) || (b.score ?? 0) - (a.score ?? 0));
    } else if (sortMode === 'size_desc') {
      list = [...list].sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
    } else if (sortMode === 'size_asc') {
      list = [...list].sort((a, b) => (a.size || Infinity) - (b.size || Infinity));
    } else if (sortMode === 'newest') {
      list = [...list].sort((a, b) => (Date.parse(b.publishDate || '') || 0) - (Date.parse(a.publishDate || '') || 0));
    }
    return list;
  });

  let searchSeq = 0;

  export async function runSearch(overrideQuery = null) {
    const seq = ++searchSeq;
    const q = overrideQuery !== null ? String(overrideQuery) : queryDraft;
    loading = true;
    hasSearched = true;
    indexerFilter = 'all';
    releases = [];
    indexerStats = [];
    try {
      const defaultQ = media ? buildSearchQuery(media, { season, episode }) : '';
      const useCustom = !media || (q.trim() && q.trim() !== defaultQ);
      const res = await searchReleases(media, arr.config, {
        season,
        episode,
        customQuery: useCustom ? q.trim() : '',
        onProgress: (update) => {
          if (seq !== searchSeq) return;
          releases = update.releases ?? [];
          indexerStats = update.indexerStats ?? [];
        }
      });
      if (seq !== searchSeq) return;
      releases = res.releases ?? [];
      indexerStats = res.indexerStats ?? [];
    } catch (err) {
      if (seq !== searchSeq) return;
      releases = [];
      indexerStats = [{ name: 'Search', pending: false, ok: false, count: 0, error: String(err?.message ?? err) }];
    } finally {
      if (seq === searchSeq) loading = false;
    }
  }

  let lastKey = '';
  $effect(() => {
    const key = `${media?.id ?? ''}|${season ?? ''}|${episode ?? ''}|${initialQuery}`;
    if (key === lastKey) return;
    lastKey = key;

    untrack(() => {
      const nextQ = initialQuery || (media ? buildSearchQuery(media, { season, episode }) : '');
      queryDraft = nextQ;
      textFilter = '';
      qualityFilter = 'all';
      indexerFilter = 'all';
      if (autoSearch && nextQ.trim()) {
        runSearch(nextQ);
      } else {
        releases = [];
        indexerStats = [];
        hasSearched = false;
      }
    });
  });

  async function handleGrab(rel) {
    if (!qbtReady) {
      notify('Connect qBittorrent in Settings first', 'error');
      return;
    }
    grabbingId = rel.id;
    try {
      await grabRelease(rel, media);
      grabbedIds = { ...grabbedIds, [rel.id]: true };
      notify(`Sent to qBittorrent: ${rel.title}`, 'success');
    } catch (err) {
      notify(String(err?.message ?? err), 'error');
    } finally {
      grabbingId = '';
    }
  }

  async function copyMagnet(rel) {
    const link = rel?.magnetUrl || rel?.downloadUrl;
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      notify('Copied torrent link to clipboard', 'info');
    } catch {
      notify('Could not copy to clipboard', 'error');
    }
  }
</script>

<div class="space-y-3">
  <!-- Search query bar -->
  <form
    onsubmit={(e) => {
      e.preventDefault();
      runSearch();
    }}
    class="flex flex-col gap-2 sm:flex-row sm:items-center"
  >
    <div class="relative flex-1">
      <Icon
        name="search"
        class="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        bind:value={queryDraft}
        placeholder="Search across all enabled public & private indexers…"
        class="h-8 pr-8 pl-8 text-xs"
        autocomplete="off"
        spellcheck="false"
      />
      {#if queryDraft}
        <button
          type="button"
          onclick={() => (queryDraft = '')}
          aria-label="Clear query"
          class="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          <Icon name="x" class="size-3.5" />
        </button>
      {/if}
    </div>
    <div class="flex shrink-0 items-center gap-1.5">
      <Button type="submit" size="sm" disabled={loading || !queryDraft.trim()}>
        {#if loading}
          <Icon name="loader" class="size-3.5 animate-spin" />
        {/if}
        {loading ? 'Searching…' : 'Search Indexers'}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onclick={() => navigate({ name: 'settings', tab: 'downloads' })}
        title="Manage public & private indexers"
      >
        Indexers
      </Button>
    </div>
  </form>

  <!-- Per-indexer status pills -->
  {#if indexerStats.length > 0}
    <div class="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onclick={() => (indexerFilter = 'all')}
        class="rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors {indexerFilter === 'all'
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border bg-card text-muted-foreground hover:text-foreground'}"
      >
        All ({releases.length})
      </button>
      {#each indexerStats as stat, i (`${i}:${stat.name}`)}
        <button
          type="button"
          disabled={stat.pending || !stat.ok}
          onclick={() => (indexerFilter = indexerFilter === stat.name ? 'all' : stat.name)}
          title={stat.pending
            ? `Searching ${stat.name}…`
            : stat.ok
              ? `${stat.name}: ${stat.count} results (${stat.latencyMs}ms)`
              : `${stat.name}: ${stat.error}`}
          class="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors {stat.pending
            ? 'border-border bg-card/60 text-muted-foreground opacity-80'
            : !stat.ok
              ? 'border-destructive/40 bg-destructive/10 text-destructive opacity-80'
              : indexerFilter === stat.name
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-card text-muted-foreground hover:text-foreground'}"
        >
          {#if stat.pending}
            <Icon name="loader" class="size-2.5 animate-spin text-primary" />
          {:else}
            <span
              class="size-1.5 rounded-full {stat.ok
                ? stat.count > 0
                  ? 'bg-success'
                  : 'bg-muted-foreground/50'
                : 'bg-destructive'}"
            ></span>
          {/if}
          {stat.name}
          {#if stat.pending}
            <span class="text-[10px] opacity-70">…</span>
          {:else if stat.ok}
            <span class="opacity-75">({stat.count})</span>
          {:else}
            <span class="text-[10px]">err</span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}

  <!-- Filter & Sort toolbar -->
  {#if releases.length > 0}
    <div class="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-card/60 px-2.5 py-2">
      <div class="relative min-w-[160px] flex-1">
        <Input
          bind:value={textFilter}
          placeholder="Filter releases (e.g. HEVC, REMUX, Dual, BluRay)…"
          class="h-7 text-[11px]"
        />
      </div>

      <div class="flex flex-wrap items-center gap-1">
        {#each ['all', '2160p', '1080p', '720p', '480p'] as q (q)}
          <button
            type="button"
            onclick={() => (qualityFilter = q)}
            class="rounded px-2 py-0.5 text-[11px] font-medium transition-colors {qualityFilter === q
              ? 'bg-primary text-primary-foreground'
              : 'bg-secondary text-muted-foreground hover:text-foreground'}"
          >
            {q === 'all' ? 'All' : q}
          </button>
        {/each}
      </div>

      <select
        bind:value={sortMode}
        aria-label="Sort releases"
        class="h-7 rounded border border-input bg-background px-2 text-[11px] font-medium text-foreground outline-none"
      >
        <option value="score">Best Match</option>
        <option value="seeders">Most Seeders</option>
        <option value="size_desc">Largest Size</option>
        <option value="size_asc">Smallest Size</option>
        <option value="newest">Newest</option>
      </select>
    </div>
  {/if}

  <!-- Results table -->
  {#if loading && releases.length === 0}
    <div class="flex items-center justify-center gap-2 rounded-lg border border-border bg-card/40 py-10 text-xs text-muted-foreground">
      <Icon name="loader" class="size-4 animate-spin text-primary" />
      Querying enabled public &amp; private indexers{scopeLabel ? ` for ${scopeLabel}` : ''}…
    </div>
  {:else if !loading && hasSearched && filteredReleases.length === 0}
    <div class="rounded-lg border border-dashed border-border bg-card/40 px-4 py-8 text-center">
      <p class="text-xs font-medium text-foreground">No matching releases found</p>
      <p class="mt-1 text-[11px] text-muted-foreground">
        Try editing the search query above, clearing quality filters, or adding more indexers in Settings.
      </p>
    </div>
  {:else if filteredReleases.length > 0}
    <div class="overflow-x-auto rounded-lg border border-border bg-background">
      <table class="w-full border-collapse text-left text-xs">
        <thead class="border-b border-border bg-card/80 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
          <tr>
            <th class="px-3 py-2">Indexer</th>
            <th class="px-3 py-2">Release</th>
            <th class="px-2.5 py-2 text-right whitespace-nowrap">Size</th>
            <th class="px-2.5 py-2 text-right whitespace-nowrap">Peers</th>
            <th class="hidden px-2.5 py-2 text-right whitespace-nowrap sm:table-cell">Age</th>
            <th class="px-3 py-2 text-right whitespace-nowrap">Action</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-border/60">
          {#each filteredReleases.slice(0, 80) as rel, i (`${rel.id}:${i}`)}
            {@const isGrabbed = Boolean(grabbedIds[rel.id])}
            <tr class="transition-colors hover:bg-accent/40">
              <td class="px-3 py-2 align-middle whitespace-nowrap">
                <Badge variant="outline" class="max-w-[125px] truncate px-1.5 py-0 text-[10px]">
                  {rel.indexer}
                </Badge>
              </td>
              <td class="max-w-[380px] px-3 py-2 align-middle">
                <p class="truncate text-xs font-medium text-foreground" title={rel.title}>
                  {rel.title}
                </p>
                <div class="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
                  {#if rel.parsed?.resolution}
                    <Badge variant="secondary" class="px-1 py-0 text-[9px]">
                      {rel.parsed.resolution}
                    </Badge>
                  {/if}
                  {#if rel.parsed?.source}
                    <span class="rounded bg-secondary/70 px-1">{rel.parsed.source}</span>
                  {/if}
                  {#if rel.parsed?.codec}
                    <span class="rounded bg-secondary/70 px-1">{rel.parsed.codec}</span>
                  {/if}
                  {#if rel.parsed?.hdr}
                    <span class="rounded bg-warning/15 px-1 text-warning">{rel.parsed.hdr}</span>
                  {/if}
                  {#if rel.parsed?.isSeasonPack}
                    <span class="rounded bg-primary/15 px-1 text-primary">Season Pack</span>
                  {/if}
                </div>
              </td>
              <td class="px-2.5 py-2 text-right align-middle font-mono text-[11px] whitespace-nowrap text-muted-foreground">
                {rel.size > 0 ? formatBytes(rel.size) : '—'}
              </td>
              <td class="px-2.5 py-2 text-right align-middle font-mono text-[11px] whitespace-nowrap">
                <span class={rel.seeders > 0 ? 'font-semibold text-success' : 'text-destructive'}>
                  ↑{rel.seeders}
                </span>
                <span class="ml-1 text-muted-foreground">↓{rel.leechers}</span>
              </td>
              <td class="hidden px-2.5 py-2 text-right align-middle font-mono text-[11px] whitespace-nowrap text-muted-foreground sm:table-cell">
                {formatAge(rel.publishDate)}
              </td>
              <td class="px-3 py-2 text-right align-middle whitespace-nowrap">
                <div class="inline-flex items-center gap-1">
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    title="Copy magnet / link"
                    onclick={() => copyMagnet(rel)}
                  >
                    <Icon name="magnet" class="size-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant={isGrabbed ? 'secondary' : 'default'}
                    disabled={grabbingId === rel.id}
                    onclick={() => handleGrab(rel)}
                    class="h-7 px-2.5 text-[11px]"
                  >
                    {#if grabbingId === rel.id}
                      <Icon name="loader" class="size-3 animate-spin" />
                    {/if}
                    {grabbingId === rel.id ? 'Sending…' : isGrabbed ? 'Sent' : 'Grab'}
                  </Button>
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>
