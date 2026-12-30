<script>
  import { untrack } from 'svelte';
  import { getItems } from './api.js';
  import { ui, withUserData, navigate } from './state.svelte.js';
  import { cacheGet, cachePut } from './cache.js';
  import { profileIdOf } from './session.js';
  import { cn } from './utils.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import MediaCard from './MediaCard.svelte';
  import QuickSearch from './QuickSearch.svelte';

  let { session } = $props();

  let items = $state([]);
  let loading = $state(true);
  let refreshing = $state(false);
  let hasLoaded = $state(false);
  let showSkeleton = $state(false);
  let error = $state('');
  let loadSeq = 0;
  let skeletonTimer = null;

  function clearSkeletonTimer() {
    if (skeletonTimer) {
      clearTimeout(skeletonTimer);
      skeletonTimer = null;
    }
  }

  $effect(() => () => clearSkeletonTimer());

  function cacheKey() {
    return `mylist:${profileIdOf(session)}`;
  }

  async function load() {
    const seq = ++loadSeq;
    const s = session;
    clearSkeletonTimer();
    loading = true;
    error = '';

    if (!hasLoaded) {
      skeletonTimer = setTimeout(() => {
        skeletonTimer = null;
        if (loading && !hasLoaded && items.length === 0) showSkeleton = true;
      }, 180);

      const saved = await cacheGet(cacheKey());
      if (seq !== loadSeq) return;
      if (saved && Array.isArray(saved.Items)) {
        clearSkeletonTimer();
        items = saved.Items;
        hasLoaded = true;
        showSkeleton = false;
        loading = false;
      }
    }

    try {
      const data = await getItems(s, '', {
        includeItemTypes: 'Movie,Series,BoxSet',
        recursive: true,
        sortBy: 'DateCreated',
        sortOrder: 'Descending',
        limit: 120,
        filters: 'IsFavorite'
      });
      if (seq !== loadSeq) return;
      items = data?.Items ?? [];
      hasLoaded = true;
      cachePut(cacheKey(), { Items: items }, 60 * 10);
    } catch (err) {
      if (seq !== loadSeq) return;
      hasLoaded = true;
      if (items.length === 0) error = `Could not load My List: ${err?.message ?? err}`;
    } finally {
      if (seq === loadSeq) {
        clearSkeletonTimer();
        showSkeleton = false;
        loading = false;
      }
    }
  }

  $effect(() => {
    const tick = ui.refresh;
    void tick;
    untrack(() => load());
  });

  async function triggerRefresh() {
    if (refreshing) return;
    refreshing = true;
    await load();
    refreshing = false;
  }

  const rendered = $derived(
    items.map(withUserData).filter((item) => item.UserData?.IsFavorite !== false)
  );
</script>

<div class="w-full px-4 py-5 pb-10 sm:px-6 md:px-7">
  <div class="mb-5 flex items-center justify-between gap-3">
    <div>
      <h2 class="font-display text-3xl">My List</h2>
      <p class="mt-0.5 text-xs text-muted-foreground">
        Movies and shows you saved for later{rendered.length > 0 ? ` · ${rendered.length} saved` : ''}
      </p>
    </div>
    <div class="flex shrink-0 items-center gap-1.5">
      <div class="hidden md:block">
        <QuickSearch />
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        onclick={triggerRefresh}
        title="Refresh My List"
        aria-label="Refresh My List"
      >
        <Icon name="refresh" class={cn('size-4', refreshing && 'animate-spin text-primary')} />
      </Button>
    </div>
  </div>

  {#if !hasLoaded && loading && items.length === 0}
    {#if showSkeleton}
      <div class="grid grid-cols-2 gap-x-3 gap-y-4 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10">
        {#each Array(8) as _, i (i)}
          <div>
            <div class="skeleton aspect-[2/3] w-full rounded-md"></div>
            <div class="skeleton mt-2 h-3.5 w-3/4 rounded-sm"></div>
          </div>
        {/each}
      </div>
    {/if}
  {:else if error && items.length === 0}
    <div class="mx-auto mt-16 max-w-sm rounded-lg border border-destructive/30 bg-card p-6 text-center">
      <Icon name="circle-x" class="mx-auto size-8 text-destructive" />
      <p class="mt-3 text-sm text-muted-foreground">{error}</p>
      <Button class="mt-4" size="sm" onclick={load}>Try again</Button>
    </div>
  {:else if rendered.length === 0}
    <div class="grid place-items-center py-24 text-center">
      <div class="max-w-sm">
        <div class="mx-auto grid size-12 place-items-center rounded-lg border bg-card text-muted-foreground">
          <Icon name="watchlist" class="size-5" />
        </div>
        <p class="mt-4 text-sm font-medium">Your list is empty</p>
        <p class="mt-1 text-xs leading-relaxed text-muted-foreground">
          Use the + button on any movie or show to keep it here for later.
        </p>
        <Button size="sm" class="mt-5" onclick={() => navigate({ name: 'home' }, { reset: true })}>
          Browse titles
        </Button>
      </div>
    </div>
  {:else}
    <div class="grid grid-cols-2 gap-x-3 gap-y-4 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10">
      {#each rendered as item (item.Id)}
        <MediaCard {session} item={item} fluid />
      {/each}
    </div>
  {/if}
</div>
