<script>
  import { onMount } from 'svelte';
  import {
    DISCOVER_GENRES,
    filterAndSortMedia,
    getAnimeFeed,
    getCatalogFeed,
    searchCatalog
  } from './arr/metadata.js';
  import {
    DISCOVER_SHELF_CATALOG,
    arr,
    autoGrabMedia,
    defaultDiscoverShelves,
    ensureLibraryIndex,
    isQbtConfigured,
    normalizeDiscoverShelves,
    refreshTorrents,
    saveArrConfig
  } from './arr/store.svelte.js';
  import { navigate, notify } from './state.svelte.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';
  import AcquireModal from './AcquireModal.svelte';
  import InteractiveSearch from './InteractiveSearch.svelte';
  import MediaCard from './discover/MediaCard.svelte';
  import DiscoverFilterBar from './discover/DiscoverFilterBar.svelte';
  import DiscoverSpotlight from './discover/DiscoverSpotlight.svelte';
  import DiscoverShelfView from './discover/DiscoverShelfView.svelte';
  import CustomizeShelvesModal from './discover/CustomizeShelvesModal.svelte';
  import WantedTab from './discover/WantedTab.svelte';
  import DownloadsTab from './discover/DownloadsTab.svelte';

  let { session = null } = $props();

  let activeTab = $state('discover');
  let query = $state('');
  let mediaFilter = $state('all'); // 'all' | 'series' | 'movie' | 'anime'
  let selectedGenres = $state([]);
  let genreMatchMode = $state('all'); // 'all' (AND) | 'any' (OR)
  let minRating = $state('0');
  let eraFilter = $state('any');
  let sortBy = $state('popular');
  let searchResults = $state([]);
  let searching = $state(false);
  let searchError = $state('');

  let customizeOpen = $state(false);
  let shelfPrefs = $state(normalizeDiscoverShelves(arr.config.discoverShelves));

  let openedShelf = $state(null);
  let openedItems = $state([]);
  let openedPage = $state(1);
  let openedLoadingMore = $state(false);
  let openedHasMore = $state(true);

  let rawGenreMovies = $state([]);
  let rawGenreSeries = $state([]);
  let rawGenreAnime = $state([]);
  let loadingGenre = $state(false);
  let genrePages = $state({ series: 1, anime: 1, movie: 1 });
  let genreHasMore = $state({ series: true, anime: true, movie: true });
  let genreLoadingMore = $state({ series: false, anime: false, movie: false });
  let filterSentinelEl = $state(null);
  let genreSeq = 0;

  let shelves = $state({});
  let shelfLoading = $state({});
  let heroIndex = $state(0);
  let heroGrabbing = $state(false);
  let selectedMedia = $state(null);

  let searchTimer = null;

  const hasActiveFilters = $derived(
    selectedGenres.length > 0 ||
      Number(minRating) > 0 ||
      eraFilter !== 'any' ||
      sortBy !== 'popular'
  );

  const filterOpts = $derived({
    includeGenres: selectedGenres,
    matchMode: genreMatchMode,
    minRating: Number(minRating) || 0,
    era: eraFilter,
    sortBy
  });

  const genreSeries = $derived(filterAndSortMedia(rawGenreSeries, filterOpts));
  const genreAnime = $derived(filterAndSortMedia(rawGenreAnime, filterOpts));
  const genreMovies = $derived(filterAndSortMedia(rawGenreMovies, filterOpts));

  const shelfMetaById = Object.fromEntries(DISCOVER_SHELF_CATALOG.map((s) => [s.id, s]));

  const visibleShelves = $derived(
    shelfPrefs
      .filter((entry) => entry.enabled)
      .map((entry) => shelfMetaById[entry.id])
      .filter((def) => def && (mediaFilter === 'all' || def.type === mediaFilter))
  );

  const qbtReady = $derived(isQbtConfigured());
  const activeDownloadCount = $derived(arr.torrents.filter((t) => t.isDownloading).length);

  const spotlightPool = $derived.by(() => {
    const tv = (shelves['trending-tv'] ?? shelves['top-tv'] ?? []).filter((m) => m.backdrop || m.poster).slice(0, 4);
    const anime = (shelves['airing-anime'] ?? shelves['popular-anime'] ?? []).filter((m) => m.backdrop || m.poster).slice(0, 4);
    const mov = (shelves['trending-movies'] ?? shelves['top-movies'] ?? []).filter((m) => m.backdrop || m.poster).slice(0, 4);
    const merged = [];
    for (let i = 0; i < 4; i++) {
      if ((mediaFilter === 'all' || mediaFilter === 'series') && tv[i]) merged.push(tv[i]);
      if ((mediaFilter === 'all' || mediaFilter === 'anime') && anime[i]) merged.push(anime[i]);
      if ((mediaFilter === 'all' || mediaFilter === 'movie') && mov[i]) merged.push(mov[i]);
    }
    return merged;
  });

  const heroItem = $derived(
    spotlightPool.length > 0 ? spotlightPool[heroIndex % spotlightPool.length] : null
  );

  async function loadShelf(def, page = 1) {
    if (def.type === 'anime') {
      return getAnimeFeed({ filter: def.catalog, page, limit: 24 }).catch(() => []);
    }
    return getCatalogFeed({
      type: def.type,
      catalog: def.catalog,
      genre: def.genre,
      page,
      limit: 24,
      tmdbApiKey: arr.config.tmdbApiKey
    }).catch(() => []);
  }

  function fetchShelf(def) {
    if (shelves[def.id]?.length > 0 || shelfLoading[def.id]) return;
    shelfLoading = { ...shelfLoading, [def.id]: true };
    loadShelf(def)
      .then((items) => {
        shelves = { ...shelves, [def.id]: items };
      })
      .finally(() => {
        shelfLoading = { ...shelfLoading, [def.id]: false };
      });
  }

  function loadEnabledShelves(prefs = shelfPrefs) {
    for (const entry of prefs) {
      if (!entry.enabled) continue;
      const def = shelfMetaById[entry.id];
      if (def) fetchShelf(def);
    }
  }

  function updateShelfPrefs(next) {
    const normalized = normalizeDiscoverShelves(next);
    shelfPrefs = normalized;
    saveArrConfig({ discoverShelves: normalized });
    loadEnabledShelves(normalized);
  }

  function toggleShelf(id, enabled) {
    updateShelfPrefs(shelfPrefs.map((s) => (s.id === id ? { ...s, enabled: Boolean(enabled) } : s)));
  }

  function moveShelf(id, delta) {
    const list = [...shelfPrefs];
    const idx = list.findIndex((s) => s.id === id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return;
    [list[idx], list[nextIdx]] = [list[nextIdx], list[idx]];
    updateShelfPrefs(list);
  }

  function reorderShelfTo(fromId, toId) {
    if (!fromId || !toId || fromId === toId) return;
    const list = [...shelfPrefs];
    const fromIdx = list.findIndex((s) => s.id === fromId);
    const toIdx = list.findIndex((s) => s.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    updateShelfPrefs(list);
  }

  function resetShelves() {
    updateShelfPrefs(defaultDiscoverShelves());
    notify('Discover rows reset to defaults', 'info');
  }

  function openShelfView(def) {
    openedShelf = def;
    openedItems = [...(shelves[def.id] ?? [])];
    openedPage = openedItems.length > 0 ? 1 : 0;
    openedHasMore = true;
    openedLoadingMore = false;
    const scroller = document.getElementById('main-scroll');
    if (scroller) scroller.scrollTop = 0;
    if (openedItems.length === 0) {
      loadMoreOpenedShelf();
    }
  }

  function closeShelfView() {
    openedShelf = null;
    openedItems = [];
    openedPage = 1;
    openedHasMore = true;
    openedLoadingMore = false;
  }

  async function loadMoreOpenedShelf() {
    if (!openedShelf || openedLoadingMore || !openedHasMore) return;
    const targetShelf = openedShelf;
    const nextPage = openedPage + 1;
    openedLoadingMore = true;
    try {
      const nextBatch = await loadShelf(targetShelf, nextPage);
      if (openedShelf?.id !== targetShelf.id) return;
      const seen = new Set(openedItems.map((i) => i.id));
      const fresh = nextBatch.filter((i) => i?.id && !seen.has(i.id));
      if (fresh.length === 0) {
        openedHasMore = false;
      } else {
        openedItems = [...openedItems, ...fresh];
        openedPage = nextPage;
        if (nextBatch.length < 12) openedHasMore = false;
      }
    } finally {
      if (openedShelf?.id === targetShelf.id) {
        openedLoadingMore = false;
      }
    }
  }

  const anyGenreHasMore = $derived(
    mediaFilter === 'all'
      ? genreHasMore.series || genreHasMore.anime || genreHasMore.movie
      : Boolean(genreHasMore[mediaFilter])
  );

  const anyGenreLoadingMore = $derived(
    mediaFilter === 'all'
      ? genreLoadingMore.series || genreLoadingMore.anime || genreLoadingMore.movie
      : Boolean(genreLoadingMore[mediaFilter])
  );

  const hasVisibleFilteredResults = $derived(
    (mediaFilter === 'all' && (genreSeries.length > 0 || genreAnime.length > 0 || genreMovies.length > 0)) ||
      (mediaFilter === 'series' && genreSeries.length > 0) ||
      (mediaFilter === 'anime' && genreAnime.length > 0) ||
      (mediaFilter === 'movie' && genreMovies.length > 0)
  );

  async function fetchFilteredPage(typeKey, genresList, mode, page) {
    const tmdbApiKey = arr.config.tmdbApiKey;
    const catalog = sortBy === 'rating' ? 'imdbRating' : sortBy === 'newest' ? 'year' : 'top';
    if (typeKey === 'anime') {
      return getAnimeFeed({
        filter: sortBy === 'rating' ? '' : 'bypopularity',
        genres: genresList,
        page,
        limit: 24
      }).catch(() => []);
    }
    return getCatalogFeed({
      type: typeKey,
      catalog,
      genres: genresList,
      matchMode: mode,
      page,
      limit: 24,
      tmdbApiKey
    }).catch(() => []);
  }

  async function loadFilteredFeeds(genresList, mode) {
    const seq = ++genreSeq;
    const active =
      genresList.length > 0 || Number(minRating) > 0 || eraFilter !== 'any' || sortBy !== 'popular';
    if (!active) {
      rawGenreMovies = [];
      rawGenreSeries = [];
      rawGenreAnime = [];
      genrePages = { series: 1, anime: 1, movie: 1 };
      genreHasMore = { series: true, anime: true, movie: true };
      genreLoadingMore = { series: false, anime: false, movie: false };
      loadingGenre = false;
      return;
    }
    loadingGenre = true;
    genrePages = { series: 1, anime: 1, movie: 1 };
    genreHasMore = { series: true, anime: true, movie: true };
    genreLoadingMore = { series: false, anime: false, movie: false };
    try {
      const [tv, anime, mov] = await Promise.all([
        fetchFilteredPage('series', genresList, mode, 1),
        fetchFilteredPage('anime', genresList, mode, 1),
        fetchFilteredPage('movie', genresList, mode, 1)
      ]);
      if (seq !== genreSeq) return;
      rawGenreSeries = tv;
      rawGenreAnime = anime;
      rawGenreMovies = mov;
      genreHasMore = {
        series: tv.length >= 12,
        anime: anime.length >= 12,
        movie: mov.length >= 12
      };
    } finally {
      if (seq === genreSeq) loadingGenre = false;
    }
  }

  async function loadMoreGenreType(typeKey) {
    if (!hasActiveFilters || loadingGenre || genreLoadingMore[typeKey] || !genreHasMore[typeKey]) {
      return;
    }
    const seq = genreSeq;
    const nextPage = (genrePages[typeKey] ?? 1) + 1;
    genreLoadingMore = { ...genreLoadingMore, [typeKey]: true };
    try {
      const batch = await fetchFilteredPage(typeKey, selectedGenres, genreMatchMode, nextPage);
      if (seq !== genreSeq) return;
      const current =
        typeKey === 'series'
          ? rawGenreSeries
          : typeKey === 'anime'
            ? rawGenreAnime
            : rawGenreMovies;
      const seen = new Set(current.map((i) => i.id));
      const fresh = batch.filter((i) => i?.id && !seen.has(i.id));
      if (fresh.length === 0) {
        genreHasMore = { ...genreHasMore, [typeKey]: false };
      } else {
        if (typeKey === 'series') rawGenreSeries = [...rawGenreSeries, ...fresh];
        else if (typeKey === 'anime') rawGenreAnime = [...rawGenreAnime, ...fresh];
        else rawGenreMovies = [...rawGenreMovies, ...fresh];
        genrePages = { ...genrePages, [typeKey]: nextPage };
        if (batch.length < 12) {
          genreHasMore = { ...genreHasMore, [typeKey]: false };
        }
      }
    } finally {
      if (seq === genreSeq) {
        genreLoadingMore = { ...genreLoadingMore, [typeKey]: false };
      }
    }
  }

  async function loadMoreFiltered() {
    if (!hasActiveFilters || loadingGenre) return;
    if (mediaFilter === 'all') {
      await Promise.all([
        loadMoreGenreType('series'),
        loadMoreGenreType('anime'),
        loadMoreGenreType('movie')
      ]);
    } else {
      await loadMoreGenreType(mediaFilter);
    }
  }

  $effect(() => {
    const el = filterSentinelEl;
    const active = Boolean(hasActiveFilters && !query.trim() && !loadingGenre && anyGenreHasMore);
    if (!el || !active || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          loadMoreFiltered();
        }
      },
      { rootMargin: '320px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  });

  function toggleGenre(genre) {
    if (selectedGenres.includes(genre)) {
      selectedGenres = selectedGenres.filter((g) => g !== genre);
    } else {
      selectedGenres = [...selectedGenres, genre];
    }
    loadFilteredFeeds(selectedGenres, genreMatchMode);
  }

  function clearGenres() {
    selectedGenres = [];
    loadFilteredFeeds(selectedGenres, genreMatchMode);
  }

  function setMatchMode(mode) {
    genreMatchMode = mode;
    if (hasActiveFilters) loadFilteredFeeds(selectedGenres, mode);
  }

  function setMinRating(next) {
    minRating = next;
    loadFilteredFeeds(selectedGenres, genreMatchMode);
  }

  function setEraFilter(next) {
    eraFilter = next;
    loadFilteredFeeds(selectedGenres, genreMatchMode);
  }

  function setSortBy(next) {
    sortBy = next;
    loadFilteredFeeds(selectedGenres, genreMatchMode);
  }

  function clearAllFilters() {
    selectedGenres = [];
    genreMatchMode = 'all';
    minRating = '0';
    eraFilter = 'any';
    sortBy = 'popular';
    rawGenreMovies = [];
    rawGenreSeries = [];
    rawGenreAnime = [];
    genrePages = { series: 1, anime: 1, movie: 1 };
    genreHasMore = { series: true, anime: true, movie: true };
    genreLoadingMore = { series: false, anime: false, movie: false };
    loadingGenre = false;
  }

  async function runSearch(q, type) {
    const trimmed = String(q ?? '').trim();
    if (!trimmed) {
      searchResults = [];
      searchError = '';
      return;
    }
    searching = true;
    searchError = '';
    try {
      searchResults = await searchCatalog(trimmed, { type, tmdbApiKey: arr.config.tmdbApiKey });
    } catch (err) {
      searchError = String(err?.message ?? err);
      searchResults = [];
    } finally {
      searching = false;
    }
  }

  function onQueryInput(e) {
    query = e.currentTarget.value;
    if (searchTimer) clearTimeout(searchTimer);
    if (!query.trim()) {
      searchResults = [];
      searchError = '';
      return;
    }
    searchTimer = setTimeout(() => runSearch(query, mediaFilter), 350);
  }

  function onFilterChange(next) {
    mediaFilter = next;
    heroIndex = 0;
    if (query.trim()) runSearch(query, next);
  }

  async function handleHeroGrab() {
    if (!heroItem) return;
    if (heroItem.type === 'series' && !heroItem.isAnime) {
      selectedMedia = heroItem;
      return;
    }
    if (!qbtReady) {
      notify('Connect qBittorrent in Settings first', 'error');
      return;
    }
    heroGrabbing = true;
    try {
      const grabbed = await autoGrabMedia(heroItem);
      notify(`Sent to qBittorrent: ${grabbed.title}`, 'success');
    } catch (err) {
      notify(String(err?.message ?? err), 'error');
      selectedMedia = heroItem;
    } finally {
      heroGrabbing = false;
    }
  }

  onMount(() => {
    loadEnabledShelves();
    if (session) ensureLibraryIndex(session);
    if (qbtReady) refreshTorrents({ silent: true, session });
    return () => {
      if (searchTimer) clearTimeout(searchTimer);
    };
  });
</script>

<div class="w-full space-y-5 px-4 py-5 pb-10 sm:px-6 md:px-7">
  <!-- Header & Tabs -->
  <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
    <div>
      <h1 class="font-display text-3xl leading-none tracking-tight">Discover</h1>
      <p class="mt-1 text-xs text-muted-foreground">
        Browse movies, TV shows &amp; anime, connect your own indexers &amp; qBittorrent, and auto-scan your library.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <div class="no-scrollbar inline-flex max-w-full overflow-x-auto rounded-lg border border-border bg-card p-1">
        {#each [
          ['discover', 'Discover', 0],
          ['indexers', 'Indexer Search', 0],
          ['wanted', 'Wanted', arr.wanted.length],
          ['downloads', 'Downloads', activeDownloadCount]
        ] as [id, label, count] (id)}
          <button
            type="button"
            onclick={() => (activeTab = id)}
            class="inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors {activeTab === id
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground'}"
          >
            {label}
            {#if count > 0}
              <span
                class="rounded-full px-1.5 text-[10px] {activeTab === id
                  ? 'bg-primary-foreground/15 text-primary-foreground'
                  : id === 'downloads'
                    ? 'bg-primary/15 text-primary'
                    : 'bg-background/20'}"
              >
                {count}
              </span>
            {/if}
          </button>
        {/each}
      </div>

      {#if activeTab === 'discover'}
        <Button
          variant={customizeOpen ? 'secondary' : 'outline'}
          size="sm"
          onclick={() => (customizeOpen = !customizeOpen)}
        >
          Customize Rows
        </Button>
      {/if}

      <Button
        variant="outline"
        size="sm"
        onclick={() => navigate({ name: 'settings', tab: 'downloads' })}
      >
        qBittorrent
      </Button>
    </div>
  </div>

  {#if !qbtReady}
    <div
      class="flex flex-col items-start justify-between gap-3 rounded-lg border border-warning/25 bg-warning/10 px-4 py-2.5 sm:flex-row sm:items-center"
    >
      <p class="text-xs text-muted-foreground">
        <span class="font-semibold text-foreground">Connect qBittorrent</span> — browse right now,
        then add your WebUI URL and Torznab / Prowlarr indexers in Settings.
      </p>
      <Button size="sm" onclick={() => navigate({ name: 'settings', tab: 'downloads' })}>
        Configure Downloads
      </Button>
    </div>
  {/if}

  {#if activeTab === 'discover'}
    <!-- Search + Type filter -->
    <div class="flex flex-col gap-2.5 sm:flex-row sm:items-center">
      <div class="relative flex-1">
        <Icon
          name="search"
          class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          value={query}
          oninput={onQueryInput}
          placeholder={mediaFilter === 'anime'
            ? 'Search anime (AniList / MyAnimeList)…'
            : 'Search any movie, TV series, or anime…'}
          class="h-9 pr-9 pl-9 text-xs"
          autocomplete="off"
          spellcheck="false"
        />
        {#if query}
          <button
            type="button"
            onclick={() => {
              query = '';
              searchResults = [];
              searchError = '';
            }}
            aria-label="Clear search"
            class="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          >
            <Icon name="x" class="size-4" />
          </button>
        {/if}
      </div>

      <div class="grid shrink-0 grid-cols-4 rounded-md border border-border bg-card p-0.5 sm:inline-flex">
        {#each [['all', 'All'], ['series', 'TV Shows'], ['anime', 'Anime'], ['movie', 'Movies']] as [val, label] (val)}
          <button
            type="button"
            onclick={() => onFilterChange(val)}
            class="rounded px-2.5 py-1.5 text-xs font-medium transition-colors sm:px-3 sm:py-1 {mediaFilter === val
              ? 'bg-secondary text-foreground'
              : 'text-muted-foreground hover:text-foreground'}"
          >
            {label}
          </button>
        {/each}
      </div>
    </div>

    <!-- Genre & Discovery Filters -->
    {#if !query.trim()}
      <DiscoverFilterBar
        genres={DISCOVER_GENRES}
        {selectedGenres}
        matchMode={genreMatchMode}
        {minRating}
        {eraFilter}
        {sortBy}
        onToggleGenre={toggleGenre}
        onClearGenres={clearGenres}
        onMatchModeChange={setMatchMode}
        onRatingChange={setMinRating}
        onEraChange={setEraFilter}
        onSortChange={setSortBy}
        onClearAll={clearAllFilters}
      />
    {/if}

    {#if query.trim()}
      <section class="space-y-3">
        <h2 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {searching ? `Searching "${query.trim()}"…` : `Results for "${query.trim()}" (${searchResults.length})`}
        </h2>

        {#if searchError}
          <p class="text-xs text-destructive">{searchError}</p>
        {:else if !searching && searchResults.length === 0}
          <p class="py-10 text-center text-sm text-muted-foreground">
            No titles found for "{query.trim()}".
          </p>
        {:else}
          <div class="grid grid-cols-3 gap-2.5 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10">
            {#each searchResults as media (`${media.type}:${media.id}`)}
              <MediaCard {media} showTypeBadge onselect={(m) => (selectedMedia = m)} />
            {/each}
          </div>
        {/if}
      </section>

    {:else if hasActiveFilters}
      <div class="space-y-5">
        {#if loadingGenre}
          <div class="grid grid-cols-3 gap-2.5 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10">
            {#each Array(20) as _, i (i)}
              <div class="aspect-[2/3] animate-pulse rounded-md bg-secondary/60"></div>
            {/each}
          </div>
        {:else}
          {#each [
            ['series', 'TV Shows', genreSeries, 'g-tv'],
            ['anime', 'Anime', genreAnime, 'g-an'],
            ['movie', 'Movies', genreMovies, 'g-mov']
          ] as [typeKey, heading, list, prefix] (prefix)}
            {#if (mediaFilter === 'all' || mediaFilter === typeKey) && list.length > 0}
              <section class="space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <h2 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {heading} ({list.length})
                  </h2>
                  {#if mediaFilter === 'all' && genreHasMore[typeKey]}
                    <button
                      type="button"
                      disabled={genreLoadingMore[typeKey]}
                      onclick={() => loadMoreGenreType(typeKey)}
                      class="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                    >
                      {genreLoadingMore[typeKey] ? 'Loading…' : 'Load more'}
                    </button>
                  {/if}
                </div>
                <div class="grid grid-cols-3 gap-2.5 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10">
                  {#each list as media (`${prefix}:${media.id}`)}
                    <MediaCard {media} onselect={(m) => (selectedMedia = m)} />
                  {/each}
                </div>
              </section>
            {/if}
          {/each}

          {#if !hasVisibleFilteredResults}
            <div class="flex flex-col items-center justify-center gap-3 rounded-lg border border-border/70 bg-card/40 px-4 py-12 text-center">
              <p class="text-xs text-muted-foreground">
                No titles matched your current filters.
              </p>
              <div class="flex flex-wrap items-center justify-center gap-2">
                {#if anyGenreHasMore}
                  <Button size="sm" variant="secondary" disabled={anyGenreLoadingMore} onclick={loadMoreFiltered}>
                    {anyGenreLoadingMore ? 'Loading…' : 'Load next page'}
                  </Button>
                {/if}
                {#if selectedGenres.length > 1 && genreMatchMode === 'all'}
                  <Button size="sm" variant="secondary" onclick={() => setMatchMode('any')}>
                    Switch to Match Any (OR)
                  </Button>
                {/if}
                <Button size="sm" variant="outline" onclick={clearAllFilters}>
                  Reset filters
                </Button>
              </div>
            </div>
          {:else}
            <div bind:this={filterSentinelEl} class="flex items-center justify-center py-4">
              {#if anyGenreLoadingMore}
                <div class="flex items-center gap-2 text-xs text-muted-foreground">
                  <Icon name="loader" class="size-4 animate-spin text-primary" />
                  Loading more…
                </div>
              {:else if anyGenreHasMore}
                <Button size="sm" variant="outline" onclick={loadMoreFiltered}>
                  Load more
                </Button>
              {:else}
                <p class="text-xs text-muted-foreground">End of results</p>
              {/if}
            </div>
          {/if}
        {/if}
      </div>

    {:else if openedShelf}
      <DiscoverShelfView
        shelf={openedShelf}
        items={openedItems}
        loadingMore={openedLoadingMore}
        hasMore={openedHasMore}
        onclose={closeShelfView}
        onloadmore={loadMoreOpenedShelf}
        onselect={(m) => (selectedMedia = m)}
      />

    {:else}
      <DiscoverSpotlight
        item={heroItem}
        grabbing={heroGrabbing}
        canShuffle={spotlightPool.length > 1}
        ongrab={handleHeroGrab}
        onselect={(m) => (selectedMedia = m)}
        onshuffle={() => (heroIndex = (heroIndex + 1) % spotlightPool.length)}
      />

      <div class="space-y-5">
        {#each visibleShelves as shelf (shelf.id)}
          {@const items = shelves[shelf.id] ?? []}
          {@const isLoading = Boolean(shelfLoading[shelf.id])}
          {@const shown = items.slice(0, 10)}
          {#if isLoading || items.length > 0}
            <section class="space-y-2">
              <div class="flex items-center justify-between gap-2">
                <h2 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {shelf.title}
                </h2>
                {#if items.length > 0}
                  <button
                    type="button"
                    onclick={() => openShelfView(shelf)}
                    class="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    Show more
                  </button>
                {/if}
              </div>

              {#if isLoading && items.length === 0}
                <div class="grid grid-cols-3 gap-2.5 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10">
                  {#each Array(10) as _, i (i)}
                    <div class="aspect-[2/3] animate-pulse rounded-md bg-secondary/60"></div>
                  {/each}
                </div>
              {:else}
                <div class="grid grid-cols-3 gap-2.5 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10">
                  {#each shown as media (`${shelf.id}:${media.id}`)}
                    <MediaCard {media} showWantedToggle onselect={(m) => (selectedMedia = m)} />
                  {/each}
                </div>
              {/if}
            </section>
          {/if}
        {/each}
      </div>
    {/if}

  {:else if activeTab === 'indexers'}
    <div class="space-y-3">
      <p class="text-xs text-muted-foreground">
        Search directly across your configured indexers (Torznab / Prowlarr, UNIT3D, RSS, HTML, or
        JSON presets) and send releases to qBittorrent.
      </p>
      <InteractiveSearch autoSearch={false} />
    </div>

  {:else if activeTab === 'wanted'}
    <WantedTab
      onselect={(m) => (selectedMedia = m)}
      onbrowse={() => (activeTab = 'discover')}
    />

  {:else if activeTab === 'downloads'}
    <DownloadsTab {session} />
  {/if}
</div>

<AcquireModal item={selectedMedia} onclose={() => (selectedMedia = null)} />

<CustomizeShelvesModal
  open={customizeOpen}
  {shelfPrefs}
  {shelfMetaById}
  onclose={() => (customizeOpen = false)}
  ontoggle={toggleShelf}
  onmove={moveShelf}
  onreorder={reorderShelfTo}
  onreset={resetShelves}
/>
