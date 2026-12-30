<script>
  import { untrack } from 'svelte';
  import { getFilters, getItems, thumbUrl } from './api.js';
  import {
    withUserData,
    openDetail,
    toggleFavorite,
    togglePlayed,
    notify
  } from './state.svelte.js';
  import { startPlayback } from './playback.svelte.js';
  import { cacheGet, cachePut } from './cache.js';
  import { itemMeta, progressPercent } from './format.js';
  import { cn } from './utils.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Select from './ui/Select.svelte';
  import Tabs from './ui/Tabs.svelte';
  import MediaCard from './MediaCard.svelte';
  import QuickSearch from './QuickSearch.svelte';

  let { session, view } = $props();

  const PAGE = 60;
  const LIST_TTL = 60 * 30;

  function baseOptions(collectionType) {
    if (collectionType === 'movies') return [{ value: 'Movie', label: 'Movies' }];
    if (collectionType === 'tvshows') return [{ value: 'Series', label: 'Shows' }];
    if (collectionType === 'boxsets') return [{ value: 'BoxSet', label: 'Collections' }];
    if (collectionType === 'music') return [{ value: 'MusicAlbum', label: 'Albums' }];
    if (collectionType === 'books') return [{ value: 'Book', label: 'Books' }];
    return [
      { value: 'Movie,Series', label: 'All' },
      { value: 'Movie', label: 'Movies' },
      { value: 'Series', label: 'Shows' }
    ];
  }

  const SORTS = [
    { value: 'SortName', label: 'Name', order: 'Ascending' },
    { value: 'DateCreated', label: 'Date added', order: 'Descending' },
    { value: 'PremiereDate', label: 'Release date', order: 'Descending' },
    { value: 'CommunityRating', label: 'Rating', order: 'Descending' },
    { value: 'Runtime', label: 'Runtime', order: 'Ascending' },
    { value: 'Random', label: 'Random', order: 'Ascending' }
  ];

  const FILTERS = [
    { value: 'all', label: 'All' },
    { value: 'unwatched', label: 'Unwatched', param: 'IsUnplayed' },
    { value: 'watched', label: 'Watched', param: 'IsPlayed' },
    { value: 'favorites', label: 'Favorites', param: 'IsFavorite' }
  ];

  // Shell keys this component by library id, so the view is fixed for its lifetime.
  const options = baseOptions(untrack(() => view.collectionType));

  let type = $state(options[0].value);
  let genre = $state('');
  let year = $state('');
  let sortBy = $state('SortName');
  let sortOrder = $state('Ascending');
  let filter = $state('all');
  let layout = $state('grid');

  let genres = $state([]);
  let years = $state([]);
  let items = $state([]);
  let total = $state(0);
  let loading = $state(true);
  let refreshing = $state(false);
  let hasLoaded = $state(false);
  let showSkeleton = $state(false);
  let loadingMore = $state(false);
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

  // Metadata for dropdowns (genres/years) comes from the server filters API.
  $effect(() => {
    const types = type;
    let cancelled = false;
    getFilters(session, view.id, types)
      .then((data) => {
        if (cancelled) return;
        genres = [...(data?.Genres ?? [])].sort((a, b) => a.localeCompare(b));
        years = [...(data?.Years ?? [])].map(String).sort((a, b) => Number(b) - Number(a));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  function isDefaultQuery() {
    return (
      type === options[0].value &&
      !genre &&
      !year &&
      filter === 'all' &&
      sortBy === 'SortName' &&
      sortOrder === 'Ascending'
    );
  }

  function cacheKey() {
    return `browse:${session.userId}:${view.id}:${type}`;
  }

  async function load(reset = true) {
    const seq = ++loadSeq;
    clearSkeletonTimer();
    if (reset) {
      loading = true;
      loadingMore = false;
      error = '';
      if (!hasLoaded) {
        skeletonTimer = setTimeout(() => {
          skeletonTimer = null;
          if (loading && !hasLoaded && items.length === 0) showSkeleton = true;
        }, 180);
      }
    } else {
      loadingMore = true;
    }

    const startIndex = reset ? 0 : items.length;
    const filtersParam = FILTERS.find((f) => f.value === filter)?.param ?? '';
    const isDefault = isDefaultQuery();

    if (reset && isDefault && !hasLoaded) {
      const saved = await cacheGet(cacheKey());
      if (seq !== loadSeq) return;
      if (saved && Array.isArray(saved.Items)) {
        clearSkeletonTimer();
        items = saved.Items;
        total = saved.TotalRecordCount ?? saved.Items.length;
        hasLoaded = true;
        showSkeleton = false;
        loading = false;
      }
    }

    try {
      const data = await getItems(session, view.id, {
        includeItemTypes: type,
        recursive: true,
        sortBy,
        sortOrder,
        startIndex,
        limit: PAGE,
        genres: genre || '',
        years: year || '',
        filters: filtersParam
      });
      if (seq !== loadSeq) return;
      const page = data?.Items ?? [];
      if (reset) {
        items = page;
      } else {
        const seen = new Set(items.map((entry) => entry.Id));
        items = [...items, ...page.filter((entry) => !seen.has(entry.Id))];
      }
      total = data?.TotalRecordCount ?? items.length;
      hasLoaded = true;
      if (isDefault && reset) cachePut(cacheKey(), data, LIST_TTL);
    } catch (err) {
      if (seq !== loadSeq) return;
      hasLoaded = true;
      if (items.length === 0) error = `Could not load this library: ${err?.message ?? err}`;
      else notify(`Could not load more: ${err?.message ?? err}`, 'error');
    } finally {
      if (seq === loadSeq) {
        clearSkeletonTimer();
        showSkeleton = false;
        loading = false;
        loadingMore = false;
      }
    }
  }

  // Reload whenever a query control changes.
  $effect(() => {
    const signature = [type, genre, year, sortBy, sortOrder, filter, view.id].join('|');
    void signature;
    untrack(() => load(true));
  });

  async function triggerRefresh() {
    if (refreshing) return;
    refreshing = true;
    await load(true);
    refreshing = false;
  }

  function changeType(next) {
    type = next;
    genre = '';
    year = '';
  }

  function changeSort(next) {
    sortBy = next;
    sortOrder = SORTS.find((entry) => entry.value === sortBy)?.order ?? 'Ascending';
  }

  function toggleOrder() {
    sortOrder = sortOrder === 'Ascending' ? 'Descending' : 'Ascending';
  }

  const genreOptions = $derived(genres.map((g) => ({ value: g, label: g })));
  const yearOptions = $derived(years.map((y) => ({ value: y, label: y })));
  const sortOptions = SORTS.map((entry) => ({ value: entry.value, label: entry.label }));
  const filterTabs = FILTERS.map(({ value, label }) => ({ value, label }));
  const rendered = $derived(items.map(withUserData));
</script>

<div class="w-full px-4 py-5 pb-10 sm:px-6 md:px-7">
  <!-- Header -->
  <div class="mb-5 flex items-center justify-between gap-3">
    <div class="min-w-0">
      <h2 class="truncate font-display text-3xl">{view.title}</h2>
      <p class="mt-0.5 text-xs text-muted-foreground">
        {total ? `${total} title${total === 1 ? '' : 's'}` : !hasLoaded ? 'Loading…' : 'Nothing here yet'}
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
        title="Refresh"
        aria-label="Refresh library"
      >
        <Icon name="refresh" class={cn('size-4', refreshing && 'animate-spin text-primary')} />
      </Button>
      <div class="flex items-center rounded-md border border-border bg-card p-[3px]">
        <button
          class={cn(
            'grid size-7 place-items-center rounded-sm transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            layout === 'grid'
              ? 'bg-foreground text-background'
              : 'text-muted-foreground hover:text-foreground'
          )}
          onclick={() => (layout = 'grid')}
          title="Grid view"
          aria-label="Grid view"
        >
          <Icon name="grid" class="size-3.5" />
        </button>
        <button
          class={cn(
            'grid size-7 place-items-center rounded-sm transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            layout === 'list'
              ? 'bg-foreground text-background'
              : 'text-muted-foreground hover:text-foreground'
          )}
          onclick={() => (layout = 'list')}
          title="List view"
          aria-label="List view"
        >
          <Icon name="list" class="size-3.5" />
        </button>
      </div>
    </div>
  </div>

  <!-- Toolbar -->
  <div class="mb-5 flex flex-wrap items-center gap-2">
    {#if options.length > 1}
      <Tabs items={options} value={type} onValueChange={changeType} />
    {/if}

    {#if genres.length > 0}
      <Select
        bind:value={genre}
        options={genreOptions}
        placeholder="All genres"
        aria-label="Filter by genre"
        class="min-w-[7.5rem]"
      />
    {/if}

    {#if years.length > 0}
      <Select
        bind:value={year}
        options={yearOptions}
        placeholder="All years"
        aria-label="Filter by year"
        class="min-w-[6.5rem]"
      />
    {/if}

    <div class="flex items-center gap-1">
      <Select
        value={sortBy}
        options={sortOptions}
        onValueChange={changeSort}
        aria-label="Sort by"
        class="min-w-[8rem]"
      />
      <Button
        variant="outline"
        size="icon-sm"
        onclick={toggleOrder}
        title={sortOrder === 'Ascending' ? 'Ascending' : 'Descending'}
        aria-label="Toggle sort order"
      >
        <Icon name="arrow-up-down" class="size-3.5" />
      </Button>
    </div>

    <div class="no-scrollbar w-full overflow-x-auto sm:ml-auto sm:w-auto">
      <Tabs
        items={filterTabs}
        value={filter}
        onValueChange={(next) => (filter = next)}
        class="h-8"
      />
    </div>
  </div>

  {#if !hasLoaded && loading && items.length === 0}
    {#if showSkeleton}
      <div class="grid grid-cols-2 gap-x-3 gap-y-4 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10">
        {#each Array(16) as _, i (i)}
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
      <Button class="mt-4" size="sm" onclick={() => load(true)}>Try again</Button>
    </div>
  {:else if items.length === 0}
    <div class="grid place-items-center py-24 text-center">
      <div>
        <div class="mx-auto grid size-12 place-items-center rounded-lg border bg-card text-muted-foreground">
          <Icon name="film" class="size-5" />
        </div>
        <p class="mt-4 text-sm font-medium">No titles match these filters</p>
        <p class="mt-1 text-xs text-muted-foreground">Try clearing the genre, year or watched filter.</p>
        <Button
          variant="outline"
          size="sm"
          class="mt-4"
          onclick={() => {
            genre = '';
            year = '';
            filter = 'all';
            type = options[0].value;
          }}
        >
          Reset filters
        </Button>
      </div>
    </div>
  {:else if layout === 'grid'}
    <div
      class={cn(
        'grid grid-cols-2 gap-x-3 gap-y-4 transition-opacity duration-150 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10',
        loading && 'opacity-60'
      )}
    >
      {#each items as item (item.Id)}
        <MediaCard {session} {item} fluid />
      {/each}
    </div>
  {:else}
    <div class={cn('flex flex-col transition-opacity duration-150', loading && 'opacity-60')}>
      {#each rendered as item (item.Id)}
        {@const thumb = thumbUrl(session, item, 480)}
        {@const pct = progressPercent(item)}
        <div
          class="card-contain group flex cursor-pointer items-center gap-4 rounded-md px-2 py-2.5 transition-colors hover:bg-accent/50"
          role="button"
          tabindex="0"
          onclick={() => openDetail(item)}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openDetail(item);
            }
          }}
        >
          <div class="relative aspect-video w-32 shrink-0 overflow-hidden rounded-sm border bg-muted sm:w-44">
            {#if thumb}
              <img src={thumb} alt="" loading="lazy" decoding="async" class="h-full w-full object-cover" />
            {:else}
              <div class="grid h-full w-full place-items-center">
                <Icon name="film" class="size-6 text-muted-foreground/50" />
              </div>
            {/if}
            {#if pct > 0}
              <div class="absolute inset-x-0 bottom-0 h-1 bg-white/25">
                <div class="h-full bg-primary" style="width: {pct}%"></div>
              </div>
            {/if}
          </div>

          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <h3 class="truncate text-sm font-medium">{item.Name}</h3>
              {#if item.UserData?.Played}
                <Icon name="check" class="size-3.5 shrink-0 text-success" strokeWidth={2.4} />
              {/if}
            </div>
            <p class="mt-0.5 truncate text-xs text-muted-foreground">{itemMeta(item)}</p>
            {#if item.Genres?.length}
              <p class="mt-1 hidden truncate text-xs text-muted-foreground sm:block">
                {item.Genres.slice(0, 3).join(' · ')}
              </p>
            {/if}
            {#if item.Overview}
              <p class="mt-1.5 hidden line-clamp-2 max-w-3xl text-xs leading-relaxed text-muted-foreground/90 lg:block">
                {item.Overview}
              </p>
            {/if}
          </div>

          <div class="flex shrink-0 items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100">
            <Button
              variant="ghost"
              size="icon-sm"
              onclick={(e) => {
                e.stopPropagation();
                toggleFavorite(session, item);
              }}
              title={item.UserData?.IsFavorite ? 'Remove from My List' : 'Add to My List'}
              aria-label="Toggle My List"
            >
              <Icon name={item.UserData?.IsFavorite ? 'check' : 'plus'} class="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              onclick={(e) => {
                e.stopPropagation();
                togglePlayed(session, item);
              }}
              title={item.UserData?.Played ? 'Mark as unwatched' : 'Mark as watched'}
              aria-label="Toggle watched"
            >
              <Icon name={item.UserData?.Played ? 'eye-off' : 'eye'} class="size-4" />
            </Button>
            <Button
              size="icon-sm"
              onclick={(e) => {
                e.stopPropagation();
                if (['Series', 'Season', 'BoxSet'].includes(item.Type)) openDetail(item);
                else startPlayback(session, item);
              }}
              title="Play"
              aria-label="Play"
            >
              <Icon name="play" class="size-3.5" />
            </Button>
          </div>
        </div>
      {/each}
    </div>
  {/if}

  {#if items.length > 0 && items.length < total}
    <div class="mt-8 flex flex-col items-center gap-2">
      <Button variant="outline" size="sm" onclick={() => load(false)} disabled={loadingMore}>
        {#if loadingMore}
          <Icon name="loader" class="size-3.5 animate-spin" />
          Loading…
        {:else}
          Load more
        {/if}
      </Button>
      <p class="text-[11px] text-muted-foreground tabular-nums">
        Showing {items.length} of {total}
      </p>
    </div>
  {/if}
</div>
