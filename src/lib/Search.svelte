<script>
  import { onMount } from 'svelte';
  import { searchItems } from './api.js';
  import { ui, library, navigate } from './state.svelte.js';
  import { profileIdOf } from './session.js';
  import { recentSearchesKey } from './profileData.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';
  import MediaCard from './MediaCard.svelte';

  let { session } = $props();

  let searchInput = $state(null);
  const showInlineSearch = $derived((ui.prefs.navLayout ?? 'sidebar') !== 'navbar');
  const q = $derived(ui.route.name === 'search' ? (ui.route.q ?? '') : '');
  const trimmed = $derived(q.trim());

  onMount(() => {
    if (showInlineSearch && searchInput && searchInput.offsetParent !== null) {
      searchInput.focus();
    }
  });

  $effect(() => {
    const tick = ui.focusSearchTick;
    if (tick > 0 && showInlineSearch && searchInput && searchInput.offsetParent !== null) {
      searchInput.focus();
      searchInput.select();
    }
  });

  function onQueryInput(event) {
    ui.route = { ...ui.route, q: event.currentTarget.value };
  }

  function clearQuery() {
    ui.route = { ...ui.route, q: '' };
    searchInput?.focus();
  }

  function onQueryKeydown(event) {
    if (event.key === 'Escape' && q) {
      event.stopPropagation();
      clearQuery();
    }
  }

  let results = $state(null);
  let searching = $state(false);
  let searchedTerm = $state('');
  let seq = 0;
  let timer;
  let recents = $state(loadRecents());

  function recentsKey() {
    return recentSearchesKey(profileIdOf(session));
  }

  function loadRecents() {
    try {
      const raw =
        localStorage.getItem(recentsKey()) ??
        (!session?.isLocalProfile ? localStorage.getItem(`jellyfin.recentSearches:${session.userId}`) : null);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function remember(term) {
    if (!term || term.length < 2) return;
    const next = [term, ...recents.filter((entry) => entry.toLowerCase() !== term.toLowerCase())].slice(0, 8);
    recents = next;
    try {
      localStorage.setItem(recentsKey(), JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }

  function clearRecents() {
    recents = [];
    try {
      localStorage.removeItem(recentsKey());
    } catch {
      /* ignore */
    }
  }

  $effect(() => {
    const term = trimmed;
    clearTimeout(timer);
    if (!term) {
      seq++;
      results = null;
      searching = false;
      searchedTerm = '';
      return;
    }
    searching = true;
    timer = setTimeout(() => run(term), 280);
    return () => clearTimeout(timer);
  });

  async function run(term) {
    const my = ++seq;
    searching = true;
    try {
      const data = await searchItems(session, term);
      if (my !== seq) return;
      results = data?.Items ?? [];
      searchedTerm = term;
      if (results.length > 0) remember(term);
    } catch {
      if (my !== seq) return;
      results = [];
      searchedTerm = term;
    } finally {
      if (my === seq) searching = false;
    }
  }

  const movies = $derived((results ?? []).filter((item) => item.Type === 'Movie'));
  const series = $derived((results ?? []).filter((item) => item.Type === 'Series'));
  const episodes = $derived((results ?? []).filter((item) => item.Type === 'Episode'));

  function iconFor(type) {
    if (type === 'movies') return 'film';
    if (type === 'tvshows') return 'tv';
    if (type === 'boxsets') return 'layers';
    if (type === 'music') return 'audio';
    return 'folder';
  }

  function typeLabel(type) {
    if (type === 'movies') return 'Movies';
    if (type === 'tvshows') return 'TV Shows';
    if (type === 'boxsets') return 'Collections';
    if (type === 'music') return 'Music';
    if (type === 'books') return 'Books';
    return 'Library';
  }

  function openView(view) {
    navigate(
      { name: 'library', id: view.Id, title: view.Name, collectionType: view.CollectionType },
      { reset: true }
    );
  }
</script>

<div class="w-full px-4 py-5 pb-10 sm:px-6 md:px-7">
  {#if showInlineSearch}
    <div class="mx-auto mb-5 max-w-2xl md:mb-6">
      <div class="relative flex items-center">
        <Icon
          name="search"
          class="pointer-events-none absolute top-1/2 left-3.5 z-10 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          bind:ref={searchInput}
          value={q}
          oninput={onQueryInput}
          onkeydown={onQueryKeydown}
          type="text"
          placeholder="Search movies, shows, episodes…"
          autocomplete="off"
          spellcheck="false"
          aria-label="Search your library"
          class="h-11 bg-card pr-10 pl-10 text-sm md:h-10"
        />
        {#if q}
          <Button
            variant="ghost"
            size="icon-xs"
            class="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground"
            onclick={clearQuery}
            aria-label="Clear search"
          >
            <Icon name="x" class="size-4" />
          </Button>
        {:else}
          <kbd
            class="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 rounded-sm border border-border/60 bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground md:block"
          >
            /
          </kbd>
        {/if}
      </div>
    </div>
  {/if}

  {#if !trimmed}
    <div class="mx-auto max-w-3xl">
      <div class="flex flex-col items-center py-6 text-center sm:py-8">
        <div class="grid size-11 place-items-center rounded-lg border bg-card text-muted-foreground">
          <Icon name="search" class="size-5" />
        </div>
        <h2 class="mt-4 font-display text-3xl">Search your library</h2>
        <p class="mt-1.5 max-w-sm text-sm text-muted-foreground">
          Find movies, shows and episodes.<span class="hidden md:inline">
            Press
            <kbd class="mx-0.5 rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-[11px]">/</kbd>
            anywhere to focus the search box.
          </span>
        </p>
      </div>

      {#if recents.length > 0}
        <section class="mt-6">
          <div class="mb-2.5 flex items-center justify-between">
            <h3 class="label-silk text-muted-foreground">Recent searches</h3>
            <Button variant="ghost" size="sm" class="h-7 px-2 text-xs text-muted-foreground" onclick={clearRecents}>
              Clear
            </Button>
          </div>
          <div class="flex flex-wrap gap-2">
            {#each recents as term (term)}
              <button
                class="inline-flex h-7 items-center gap-1.5 rounded-md border bg-card px-3 text-xs font-medium text-foreground transition-colors outline-none hover:border-input hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                onclick={() => (ui.route = { ...ui.route, q: term })}
              >
                <Icon name="history" class="size-3 text-muted-foreground" />
                {term}
              </button>
            {/each}
          </div>
        </section>
      {/if}

      {#if library.views.length > 0}
        <section class="mt-9">
          <h3 class="label-silk mb-2.5 text-muted-foreground">Browse libraries</h3>
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {#each library.views as view (view.Id)}
              <button
                class="group flex items-center gap-3 rounded-md border bg-card p-3.5 text-left transition-colors outline-none hover:border-input hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/50"
                onclick={() => openView(view)}
              >
                <span class="grid size-9 shrink-0 place-items-center rounded-sm bg-secondary text-secondary-foreground transition-colors group-hover:bg-background group-hover:text-primary">
                  <Icon name={iconFor(view.CollectionType)} class="size-4" />
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-medium">{view.Name}</span>
                  <span class="mt-0.5 block truncate text-xs text-muted-foreground">
                    {typeLabel(view.CollectionType)}
                  </span>
                </span>
                <Icon name="chevron-right" class="size-4 shrink-0 text-muted-foreground/60" />
              </button>
            {/each}
          </div>
        </section>
      {/if}
    </div>
  {:else if searching && results === null}
    <div>
      <p class="mb-5 text-sm text-muted-foreground">Searching for “{trimmed}”…</p>
      <div class="grid grid-cols-2 gap-x-3 gap-y-4 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10">
        {#each Array(10) as _, i (i)}
          <div>
            <div class="skeleton aspect-[2/3] w-full rounded-md"></div>
            <div class="skeleton mt-2 h-3.5 w-3/4 rounded-sm"></div>
          </div>
        {/each}
      </div>
    </div>
  {:else if results !== null && results.length === 0}
    <div class="grid place-items-center py-24 text-center">
      <div class="max-w-sm">
        <div class="mx-auto grid size-11 place-items-center rounded-lg border bg-card text-muted-foreground">
          <Icon name="search" class="size-5" />
        </div>
        <p class="mt-4 text-sm font-medium">No results for “{searchedTerm || trimmed}”</p>
        <p class="mt-1 text-xs text-muted-foreground">
          Check the spelling, or try a title, show or episode name.
        </p>
      </div>
    </div>
  {:else if results !== null}
    <div class="space-y-8">
      <p class="text-sm text-muted-foreground">
        <span class="font-medium text-foreground">{results.length}</span>
        result{results.length === 1 ? '' : 's'} for
        <span class="font-medium text-foreground">“{searchedTerm}”</span>
        {#if searching}<span class="ml-1.5 text-xs opacity-70">updating…</span>{/if}
      </p>

      {#if movies.length > 0}
        <section>
          <div class="mb-3 flex items-baseline gap-2">
            <h3 class="font-display text-lg">Movies</h3>
            <span class="text-xs text-muted-foreground tabular-nums">{movies.length}</span>
          </div>
          <div class="grid grid-cols-2 gap-x-3 gap-y-4 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10">
            {#each movies as item (item.Id)}
              <MediaCard {session} {item} fluid />
            {/each}
          </div>
        </section>
      {/if}

      {#if series.length > 0}
        <section>
          <div class="mb-3 flex items-baseline gap-2">
            <h3 class="font-display text-lg">Shows</h3>
            <span class="text-xs text-muted-foreground tabular-nums">{series.length}</span>
          </div>
          <div class="grid grid-cols-2 gap-x-3 gap-y-4 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10">
            {#each series as item (item.Id)}
              <MediaCard {session} {item} fluid />
            {/each}
          </div>
        </section>
      {/if}

      {#if episodes.length > 0}
        <section>
          <div class="mb-3 flex items-baseline gap-2">
            <h3 class="font-display text-lg">Episodes</h3>
            <span class="text-xs text-muted-foreground tabular-nums">{episodes.length}</span>
          </div>
          <div class="grid grid-cols-2 gap-x-3 gap-y-4 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10">
            {#each episodes as item (item.Id)}
              <MediaCard {session} {item} fluid showSeries />
            {/each}
          </div>
        </section>
      {/if}
    </div>
  {/if}
</div>
