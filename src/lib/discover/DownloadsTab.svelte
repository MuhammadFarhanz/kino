<script>
  import { untrack } from 'svelte';
  import { triggerLibraryRefresh } from '../api.js';
  import { formatBytes, formatEta, formatSpeed } from '../arr/qbittorrent.js';
  import {
    addManualMagnet,
    arr,
    ensureLibraryIndex,
    isQbtConfigured,
    pauseTorrent,
    refreshTorrents,
    removeTorrent,
    resumeTorrent
  } from '../arr/store.svelte.js';
  import { notify, ui } from '../state.svelte.js';
  import Icon from '../Icon.svelte';
  import Button from '../ui/Button.svelte';
  import Input from '../ui/Input.svelte';
  import Badge from '../ui/Badge.svelte';

  let { session = null } = $props();

  let dlFilter = $state('all');
  let magnetInput = $state('');
  let magnetType = $state('movie');
  let addingMagnet = $state(false);
  let scanningLibrary = $state(false);
  let deleteConfirmHash = $state('');

  const qbtReady = $derived(isQbtConfigured());
  const activeDownloadCount = $derived(arr.torrents.filter((t) => t.isDownloading).length);
  const totalDlSpeed = $derived(arr.torrents.reduce((sum, t) => sum + (t.dlspeed || 0), 0));
  const totalUpSpeed = $derived(arr.torrents.reduce((sum, t) => sum + (t.upspeed || 0), 0));

  const filteredTorrents = $derived.by(() => {
    if (dlFilter === 'downloading') return arr.torrents.filter((t) => t.isDownloading);
    if (dlFilter === 'completed') return arr.torrents.filter((t) => t.isCompleted);
    if (dlFilter === 'paused') return arr.torrents.filter((t) => t.isPaused);
    return arr.torrents;
  });

  // Poll qBittorrent every 3s while the Downloads tab is mounted.
  $effect(() => {
    const configured = qbtReady;
    const activeSession = session;
    if (!configured) return;

    untrack(() => refreshTorrents({ silent: false, session: activeSession }));
    const timer = setInterval(() => {
      refreshTorrents({ silent: true, session: activeSession });
    }, 3000);
    return () => clearInterval(timer);
  });

  async function handleAddMagnet(e) {
    e?.preventDefault();
    const raw = magnetInput.trim();
    if (!raw || addingMagnet) return;
    addingMagnet = true;
    try {
      await addManualMagnet(raw, { type: magnetType });
      magnetInput = '';
      notify('Torrent sent to qBittorrent', 'success');
    } catch (err) {
      notify(String(err?.message ?? err), 'error');
    } finally {
      addingMagnet = false;
    }
  }
  async function handleScanLibrary() {
    if (!session || session.type === 'm3u' || scanningLibrary) return;
    scanningLibrary = true;
    try {
      await triggerLibraryRefresh(session);
      notify('Library scan triggered on your server', 'success');
      arr.libraryIndex = null;
      setTimeout(() => {
        ui.refresh++;
        ensureLibraryIndex(session, { force: true }).catch(() => {});
      }, 3000);
    } catch (err) {
      notify(`Library scan failed: ${err?.message ?? err}`, 'error');
    } finally {
      scanningLibrary = false;
    }
  }
</script>

<div class="grid gap-3 sm:grid-cols-3">
  <div class="rounded-lg border border-border bg-card px-4 py-3">
    <p class="text-[11px] font-medium text-muted-foreground">qBittorrent Status</p>
    <p class="mt-1 flex items-center gap-1.5 text-sm font-semibold">
      <span
        class="inline-block size-2 rounded-full {arr.qbtConnected
          ? 'bg-success'
          : 'bg-muted-foreground/40'}"
      ></span>
      {arr.qbtConnected
        ? `Connected${arr.qbtVersion ? ` (${arr.qbtVersion})` : ''}`
        : qbtReady
          ? 'Disconnected'
          : 'Not configured'}
    </p>
  </div>
  <div class="rounded-lg border border-border bg-card px-4 py-3">
    <p class="text-[11px] font-medium text-muted-foreground">Download Speed</p>
    <p class="mt-1 text-sm font-semibold text-success">
      {formatSpeed(totalDlSpeed)}
    </p>
  </div>
  <div class="rounded-lg border border-border bg-card px-4 py-3">
    <p class="text-[11px] font-medium text-muted-foreground">Upload Speed</p>
    <p class="mt-1 text-sm font-semibold text-foreground">
      {formatSpeed(totalUpSpeed)}
    </p>
  </div>
</div>

{#if qbtReady}
  <form onsubmit={handleAddMagnet} class="flex flex-col gap-2 sm:flex-row">
    <div class="relative flex-1">
      <Icon
        name="magnet"
        class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        bind:value={magnetInput}
        placeholder="Paste a magnet:? link or .torrent URL…"
        class="h-9 pl-9 text-xs"
      />
    </div>
    <div class="flex items-center gap-2">
      <select
        bind:value={magnetType}
        aria-label="Category"
        class="h-9 rounded-md border border-input bg-card px-2.5 text-xs font-medium text-foreground outline-none"
      >
        <option value="movie">Movie ({arr.config.movieCategory || 'default'})</option>
        <option value="series">TV ({arr.config.tvCategory || 'default'})</option>
      </select>
      <Button type="submit" size="sm" disabled={addingMagnet || !magnetInput.trim()}>
        {addingMagnet ? 'Adding…' : 'Add'}
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="outline"
        title="Refresh downloads"
        onclick={() => refreshTorrents({ silent: false, session })}
      >
        <Icon name="refresh" class={arr.torrentsLoading ? 'size-3.5 animate-spin' : 'size-3.5'} />
      </Button>
      {#if session && session.type !== 'm3u'}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={scanningLibrary}
          title="Trigger a Jellyfin / Emby / Plex library scan now"
          onclick={handleScanLibrary}
        >
          {#if scanningLibrary}
            <Icon name="loader" class="size-3.5 animate-spin" />
          {/if}
          {scanningLibrary ? 'Scanning…' : 'Scan Library'}
        </Button>
      {/if}
    </div>
  </form>

  <div class="flex flex-wrap items-center gap-1.5">
    {#each [['all', `All (${arr.torrents.length})`], ['downloading', `Downloading (${activeDownloadCount})`], ['completed', `Completed (${arr.torrents.filter((t) => t.isCompleted).length})`], ['paused', `Paused (${arr.torrents.filter((t) => t.isPaused).length})`]] as [val, label] (val)}
      <button
        type="button"
        onclick={() => (dlFilter = val)}
        class="rounded-md px-2.5 py-1 text-xs font-medium transition-colors {dlFilter === val
          ? 'bg-primary text-primary-foreground'
          : 'bg-secondary text-muted-foreground hover:text-foreground'}"
      >
        {label}
      </button>
    {/each}
  </div>

  {#if arr.torrentsError}
    <div class="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive">
      {arr.torrentsError}
    </div>
  {/if}

  {#if filteredTorrents.length === 0}
    <div class="rounded-lg border border-dashed border-border bg-card/40 px-6 py-12 text-center">
      <Icon name="download" class="mx-auto size-8 text-muted-foreground/50" />
      <p class="mt-3 text-sm font-medium">No torrents in this view</p>
      <p class="mt-1 text-xs text-muted-foreground">
        Search for a movie, show, or anime in Discover or paste a magnet link above.
      </p>
    </div>
  {:else}
    <div class="divide-y divide-border rounded-lg border border-border bg-card">
      {#each filteredTorrents as t (t.hash)}
        {@const pct = Math.round(t.progress * 100)}
        <div class="space-y-2 p-3.5">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0 flex-1">
              <p class="truncate text-xs font-semibold text-foreground" title={t.name}>
                {t.name}
              </p>
              <div class="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                <Badge
                  variant={t.isCompleted ? 'default' : 'secondary'}
                  class="px-1.5 py-0 text-[10px] {t.isCompleted
                    ? 'border border-success/25 bg-success/10 text-success'
                    : ''}"
                >
                  {t.statusLabel}
                </Badge>
                <span>{pct}%</span>
                <span>· {formatBytes(t.size)}</span>
                {#if t.dlspeed > 0}
                  <span class="text-success">· ↓ {formatSpeed(t.dlspeed)}</span>
                {/if}
                {#if t.upspeed > 0}
                  <span class="text-foreground/80">· ↑ {formatSpeed(t.upspeed)}</span>
                {/if}
                {#if t.isDownloading}
                  <span>· ETA {formatEta(t.eta)}</span>
                {/if}
                <span>· Seeds {t.seeds}</span>
                {#if t.category}
                  <Badge variant="outline" class="px-1.5 py-0 text-[10px]">{t.category}</Badge>
                {/if}
              </div>
              {#if t.savePath}
                <p class="mt-0.5 truncate font-mono text-[10px] text-muted-foreground/70" title={t.savePath}>
                  {t.savePath}
                </p>
              {/if}
            </div>

            <div class="flex shrink-0 items-center gap-1">
              {#if t.isPaused}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  title="Resume"
                  onclick={() => resumeTorrent(t.hash).catch((e) => notify(String(e), 'error'))}
                >
                  <Icon name="play" class="size-3.5" />
                </Button>
              {:else}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  title="Pause"
                  onclick={() => pauseTorrent(t.hash).catch((e) => notify(String(e), 'error'))}
                >
                  <Icon name="pause" class="size-3.5" />
                </Button>
              {/if}

              {#if deleteConfirmHash === t.hash}
                <Button
                  size="sm"
                  variant="outline"
                  onclick={async () => {
                    deleteConfirmHash = '';
                    await removeTorrent(t.hash, false).catch((e) => notify(String(e), 'error'));
                  }}
                >
                  Remove
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onclick={async () => {
                    deleteConfirmHash = '';
                    await removeTorrent(t.hash, true).catch((e) => notify(String(e), 'error'));
                  }}
                >
                  + Files
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  onclick={() => (deleteConfirmHash = '')}
                >
                  <Icon name="x" class="size-3.5" />
                </Button>
              {:else}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  class="text-muted-foreground hover:text-destructive"
                  title="Remove torrent"
                  onclick={() => (deleteConfirmHash = t.hash)}
                >
                  <Icon name="trash" class="size-3.5" />
                </Button>
              {/if}
            </div>
          </div>

          <div class="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
            <div
              class="h-full rounded-full transition-all duration-300 {t.isCompleted
                ? 'bg-success'
                : t.isPaused
                  ? 'bg-muted-foreground/50'
                  : 'bg-primary'}"
              style="width: {pct}%"
            ></div>
          </div>
        </div>
      {/each}
    </div>
  {/if}
{/if}
