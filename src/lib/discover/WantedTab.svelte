<script>
  import {
    arr,
    autoGrabMedia,
    isQbtConfigured,
    matchInLibrary,
    removeFromWanted
  } from '../arr/store.svelte.js';
  import { notify } from '../state.svelte.js';
  import Icon from '../Icon.svelte';
  import Button from '../ui/Button.svelte';
  import Badge from '../ui/Badge.svelte';

  let { onselect, onbrowse } = $props();

  let checkingWantedId = $state('');
  let checkingAllWanted = $state(false);

  const qbtReady = $derived(isQbtConfigured());

  async function handleCheckWantedOne(item) {
    if (!qbtReady) {
      notify('Connect qBittorrent in Settings first', 'error');
      return;
    }
    checkingWantedId = item.id;
    try {
      const grabbed = await autoGrabMedia(item);
      notify(`Grabbed for "${item.title}": ${grabbed.title}`, 'success');
    } catch (err) {
      notify(String(err?.message ?? err), 'error');
    } finally {
      checkingWantedId = '';
    }
  }

  async function handleCheckAllWanted() {
    if (!qbtReady) {
      notify('Connect qBittorrent in Settings first', 'error');
      return;
    }
    checkingAllWanted = true;
    let grabbedCount = 0;
    try {
      for (const item of arr.wanted) {
        if (matchInLibrary(item)) continue;
        try {
          await autoGrabMedia(item);
          grabbedCount += 1;
        } catch {
          /* continue checking remaining items */
        }
      }
      if (grabbedCount > 0) {
        notify(`Sent ${grabbedCount} release${grabbedCount === 1 ? '' : 's'} to qBittorrent`, 'success');
      } else {
        notify('No new matching releases found for wanted items', 'info');
      }
    } finally {
      checkingAllWanted = false;
    }
  }
</script>

<div class="flex flex-wrap items-center justify-between gap-3">
  <p class="text-xs text-muted-foreground">
    Track movies, TV shows, and anime you want to download. Check releases individually or all at once.
  </p>
  {#if arr.wanted.length > 0}
    <Button size="sm" disabled={checkingAllWanted} onclick={handleCheckAllWanted}>
      {#if checkingAllWanted}
        <Icon name="loader" class="size-3.5 animate-spin" />
      {/if}
      {checkingAllWanted ? 'Checking all…' : 'Auto-Grab Missing'}
    </Button>
  {/if}
</div>

{#if arr.wanted.length === 0}
  <div class="rounded-lg border border-dashed border-border bg-card/40 px-6 py-12 text-center">
    <Icon name="radar" class="mx-auto size-8 text-muted-foreground/50" />
    <p class="mt-3 text-sm font-medium">Your Wanted list is empty</p>
    <p class="mt-1 text-xs text-muted-foreground">
      Hover any poster in Discover or click "Monitor / Wanted" inside a title to track it here.
    </p>
    <Button size="sm" variant="outline" class="mt-4" onclick={() => onbrowse?.()}>
      Browse Discover
    </Button>
  </div>
{:else}
  <div class="divide-y divide-border rounded-lg border border-border bg-card">
    {#each arr.wanted as item (item.id)}
      {@const inLib = Boolean(matchInLibrary(item))}
      <div class="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          onclick={() => onselect?.(item)}
          class="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          {#if item.poster}
            <img
              src={item.poster}
              alt={item.title}
              class="h-14 w-10 shrink-0 rounded object-cover"
            />
          {:else}
            <div class="grid h-14 w-10 shrink-0 place-items-center rounded bg-secondary">
              <Icon name={item.type === 'series' ? 'tv' : 'film'} class="size-4 opacity-50" />
            </div>
          {/if}
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-1.5">
              <p class="truncate text-sm font-semibold">{item.title}</p>
              <Badge variant="secondary" class="text-[10px]">
                {item.isAnime ? 'Anime' : item.type === 'series' ? 'TV' : 'Movie'}
              </Badge>
              {#if inLib}
                <Badge class="border border-success/25 bg-success/10 text-[10px] text-success">In Library</Badge>
              {:else}
                <Badge variant="outline" class="border-warning/30 text-[10px] text-warning">Missing</Badge>
              {/if}
            </div>
            <p class="mt-0.5 truncate text-xs text-muted-foreground">
              {item.year || '—'}
              {#if item.lastGrabbedTitle}
                · Last grabbed: {item.lastGrabbedTitle}
              {/if}
            </p>
          </div>
        </button>

        <div class="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="outline" onclick={() => onselect?.(item)}>
            Releases
          </Button>
          <Button
            size="sm"
            variant="default"
            disabled={checkingWantedId === item.id}
            onclick={() => handleCheckWantedOne(item)}
          >
            {#if checkingWantedId === item.id}
              <Icon name="loader" class="size-3.5 animate-spin" />
            {/if}
            Grab
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            class="text-muted-foreground hover:text-destructive"
            title="Remove from Wanted"
            onclick={() => removeFromWanted(item.id)}
          >
            <Icon name="trash" class="size-3.5" />
          </Button>
        </div>
      </div>
    {/each}
  </div>
{/if}
