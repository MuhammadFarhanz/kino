<script>
  import { tick, untrack } from 'svelte';
  import { Dialog } from 'bits-ui';
  import { getMediaDetails } from './arr/metadata.js';
  import { pad2 } from './arr/indexers.js';
  import {
    arr,
    autoGrabMedia,
    isQbtConfigured,
    isWanted,
    matchInLibrary,
    toggleWanted
  } from './arr/store.svelte.js';
  import { navigate, notify, openDetail } from './state.svelte.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Badge from './ui/Badge.svelte';
  import PosterArt from './PosterArt.svelte';
  import InteractiveSearch from './InteractiveSearch.svelte';

  let { item = null, onclose } = $props();

  let scrollEl = $state(null);
  let detail = $state(null);
  let loadingDetail = $state(false);
  // Map of seasonNumber -> boolean (collapsed by default so series shows per-season rows)
  let expandedSeasons = $state({});

  // Interactive Search scope: null = hidden, or { season, episode, label }
  let searchScope = $state(null);
  let searchPanelEl = $state(null);
  let autoGrabbing = $state(false);

  const active = $derived(detail ?? item);
  const inLibrary = $derived(active ? matchInLibrary(active) : null);
  const wanted = $derived(active ? isWanted(active.id) : false);
  const qbtReady = $derived(isQbtConfigured());

  const seasons = $derived(Array.isArray(active?.seasons) ? active.seasons : []);

  const hasCreditsBlock = $derived(
    Boolean(
      active?.directors?.length ||
        active?.writers?.length ||
        active?.studios?.length ||
        active?.released ||
        active?.country ||
        active?.awards ||
        active?.status
    )
  );

  function toggleSeason(num) {
    expandedSeasons = { ...expandedSeasons, [num]: !expandedSeasons[num] };
  }

  const kindLabel = $derived(
    active?.isAnime ? 'Anime' : active?.type === 'series' ? 'TV Series' : 'Movie'
  );

  let lastItemKey = '';
  $effect(() => {
    const current = item;
    if (!current) {
      lastItemKey = '';
      detail = null;
      searchScope = null;
      return;
    }
    const key = `${current.type}:${current.id}`;
    if (key === lastItemKey) return;
    lastItemKey = key;

    if (scrollEl) scrollEl.scrollTop = 0;

    untrack(async () => {
      detail = current;
      searchScope = null;
      expandedSeasons = {};
      loadingDetail = true;
      try {
        const full = await getMediaDetails(current, { tmdbApiKey: arr.config.tmdbApiKey });
        if (lastItemKey === key) {
          detail = full;
        }
      } catch {
        /* keep basic item */
      } finally {
        if (lastItemKey === key) loadingDetail = false;
      }
    });
  });

  function switchToRelated(rel) {
    if (!rel) return;
    lastItemKey = '';
    detail = rel;
    searchScope = null;
    expandedSeasons = {};
    loadingDetail = true;
    getMediaDetails(rel, { tmdbApiKey: arr.config.tmdbApiKey })
      .then((full) => {
        detail = full;
      })
      .catch(() => {})
      .finally(() => {
        loadingDetail = false;
      });
  }

  async function openInteractiveSearch({ season = null, episode = null, label = '' } = {}) {
    if (!active) return;
    searchScope = {
      season,
      episode,
      label: label || active.title,
      nonce: Date.now()
    };
    await tick();
    requestAnimationFrame(() => {
      if (scrollEl && searchPanelEl) {
        const containerRect = scrollEl.getBoundingClientRect();
        const panelRect = searchPanelEl.getBoundingClientRect();
        const targetTop = scrollEl.scrollTop + (panelRect.top - containerRect.top) - 16;
        scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      } else {
        searchPanelEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }

  async function handleAutoGrab(options = {}, label = '') {
    if (!active) return;
    if (!qbtReady) {
      notify('Connect qBittorrent in Settings first', 'error');
      return;
    }
    autoGrabbing = true;
    try {
      const grabbed = await autoGrabMedia(active, options);
      notify(`Sent to qBittorrent: ${grabbed.title}`, 'success');
    } catch (err) {
      notify(String(err?.message ?? err), 'error');
      openInteractiveSearch({ ...options, label });
    } finally {
      autoGrabbing = false;
    }
  }

  function openInLibrary() {
    if (!inLibrary) return;
    onclose?.();
    openDetail(inLibrary);
  }

  function openQbtSettings() {
    onclose?.();
    navigate({ name: 'settings', tab: 'downloads' });
  }
</script>

<Dialog.Root
  open={Boolean(active)}
  onOpenChange={(open) => {
    if (!open) onclose?.();
  }}
>
  <Dialog.Portal>
    {#if active}
      <Dialog.Overlay class="animate-fade-in fixed inset-0 z-50 bg-black/80" />
      <Dialog.Content
        bind:ref={scrollEl}
        class="fixed inset-0 z-[51] m-auto h-[100dvh] max-h-[100dvh] w-full overflow-y-auto rounded-none border-0 bg-background pb-[env(safe-area-inset-bottom)] shadow-2xl shadow-black/70 outline-none sm:h-fit sm:max-h-[88vh] sm:w-[calc(100%-2rem)] sm:max-w-5xl sm:rounded-lg sm:border sm:border-border sm:pb-0"
      >
        <Dialog.Title class="sr-only">{active.title}</Dialog.Title>
        <Dialog.Description class="sr-only">
          Interactive torrent search and episodes for {active.title}.
        </Dialog.Description>

        <!-- Header -->
        <div class="relative overflow-hidden border-b bg-card">
          <div class="absolute inset-0 opacity-45">
            <PosterArt
              src={active.backdrop || active.poster}
              title={active.title}
              year={active.year}
              type={active.type}
              isAnime={active.isAnime}
              variant="backdrop"
            />
          </div>
          <div class="absolute inset-0 bg-gradient-to-r from-background via-background/85 to-background/30"></div>
          <div class="absolute inset-0 bg-gradient-to-t from-background via-background/40 to-transparent"></div>

          <Button
            variant="secondary"
            size="icon-sm"
            class="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] z-20 size-9 sm:top-3 sm:right-3 sm:size-8"
            onclick={() => onclose?.()}
            aria-label="Close"
            title="Close (Esc)"
          >
            <Icon name="x" class="size-4" />
          </Button>

          <div class="relative z-10 flex flex-col gap-4 p-4 pt-[max(3.5rem,calc(env(safe-area-inset-top)+2.75rem))] sm:flex-row sm:items-end sm:p-6">
            <div class="relative hidden h-40 w-28 shrink-0 overflow-hidden rounded-lg border border-border/60 shadow-lg sm:block">
              <PosterArt
                src={active.poster}
                title={active.title}
                year={active.year}
                type={active.type}
                isAnime={active.isAnime}
              />
            </div>

            <div class="min-w-0 flex-1 space-y-2 pr-8">
              <div class="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">{kindLabel}</Badge>
                {#if active.year}
                  <span class="text-xs font-medium text-muted-foreground">{active.year}</span>
                {/if}
                {#if active.rating}
                  <span class="inline-flex items-center gap-1 text-xs font-semibold text-warning">
                    <Icon name="star" class="size-3" />
                    {active.rating}
                  </span>
                {/if}
                {#if active.episodeCount}
                  <span class="text-xs text-muted-foreground">{active.episodeCount} eps</span>
                {/if}
                {#if active.runtime}
                  <span class="text-xs text-muted-foreground">{active.runtime}</span>
                {/if}
                {#if inLibrary}
                  <Badge class="border border-success/25 bg-success/10 text-success">In Library</Badge>
                {/if}
                {#if wanted}
                  <Badge variant="outline" class="border-primary/40 text-primary">Wanted</Badge>
                {/if}
              </div>

              <h2 class="text-xl font-bold tracking-tight sm:text-2xl">{active.title}</h2>

              {#if active.tagline}
                <p class="text-xs italic text-muted-foreground/90">“{active.tagline}”</p>
              {/if}

              {#if active.genres?.length}
                <p class="text-xs text-muted-foreground">
                  {active.genres.slice(0, 5).join(' · ')}{active.country ? ` · ${active.country}` : ''}
                </p>
              {/if}

              {#if active.overview}
                <p class="line-clamp-4 text-xs leading-relaxed text-muted-foreground">
                  {active.overview}
                </p>
              {/if}

              <div class="flex flex-wrap items-center gap-2 pt-1">
                {#if inLibrary}
                  <Button size="sm" onclick={openInLibrary}>
                    <Icon name="play" class="size-3.5" />
                    Open in Kino
                  </Button>
                {/if}

                {#if active.type === 'movie' || active.isAnime}
                  <Button
                    size="sm"
                    variant={inLibrary ? 'secondary' : 'default'}
                    disabled={autoGrabbing}
                    onclick={() => handleAutoGrab()}
                  >
                    {#if autoGrabbing}
                      <Icon name="loader" class="size-3.5 animate-spin" />
                    {/if}
                    {autoGrabbing
                      ? 'Finding best…'
                      : active.isAnime
                        ? 'Auto-Grab'
                        : `Auto-Grab (${arr.config.preferredQuality})`}
                  </Button>
                {/if}

                <Button
                  size="sm"
                  variant={searchScope ? 'secondary' : 'outline'}
                  onclick={() => openInteractiveSearch()}
                >
                  Interactive Search
                </Button>

                <Button
                  size="sm"
                  variant={wanted ? 'secondary' : 'outline'}
                  onclick={() => toggleWanted(active)}
                >
                  {wanted ? 'Monitored' : 'Monitor / Wanted'}
                </Button>

                {#if active.trailerUrl}
                  <a
                    href={active.trailerUrl}
                    target="_blank"
                    rel="noreferrer"
                    class="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-transparent px-3 text-xs font-semibold transition-colors hover:bg-accent hover:text-accent-foreground"
                  >
                    Trailer
                  </a>
                {/if}

                {#if !qbtReady}
                  <Button size="sm" variant="ghost" onclick={openQbtSettings}>
                    Connect qBittorrent
                  </Button>
                {/if}
              </div>
            </div>
          </div>
        </div>

        <!-- Body -->
        <div class="space-y-5 p-5 sm:p-6">
          <!-- Credits & Details grid (clearly visible for Movies, TV & Anime) -->
          {#if hasCreditsBlock || loadingDetail}
            <section class="rounded-lg border border-border/80 bg-card/60 p-3.5">
              {#if loadingDetail && !hasCreditsBlock}
                <div class="flex items-center gap-2 text-xs text-muted-foreground">
                  <Icon name="loader" class="size-3.5 animate-spin" />
                  Loading full details &amp; cast…
                </div>
              {:else}
                <dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 text-xs sm:grid-cols-3 md:grid-cols-4">
                  {#if active.directors?.length}
                    <div>
                      <dt class="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                        {active.type === 'series' && !active.isAnime ? 'Creator' : 'Director'}
                      </dt>
                      <dd class="mt-0.5 font-medium text-foreground">{active.directors.slice(0, 3).join(', ')}</dd>
                    </div>
                  {/if}
                  {#if active.writers?.length}
                    <div>
                      <dt class="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">Writer</dt>
                      <dd class="mt-0.5 font-medium text-foreground">{active.writers.slice(0, 3).join(', ')}</dd>
                    </div>
                  {/if}
                  {#if active.studios?.length}
                    <div>
                      <dt class="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">Studio</dt>
                      <dd class="mt-0.5 font-medium text-foreground">{active.studios.slice(0, 2).join(', ')}</dd>
                    </div>
                  {/if}
                  {#if active.released}
                    <div>
                      <dt class="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">Released</dt>
                      <dd class="mt-0.5 font-medium text-foreground">{active.released}</dd>
                    </div>
                  {/if}
                  {#if active.country}
                    <div>
                      <dt class="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">Country</dt>
                      <dd class="mt-0.5 font-medium text-foreground">{active.country}</dd>
                    </div>
                  {/if}
                  {#if active.status}
                    <div>
                      <dt class="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">Status</dt>
                      <dd class="mt-0.5 font-medium text-foreground">{active.status}</dd>
                    </div>
                  {/if}
                  {#if active.imdbId}
                    <div>
                      <dt class="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">IMDb</dt>
                      <dd class="mt-0.5">
                        <a
                          href={`https://www.imdb.com/title/${active.imdbId}`}
                          target="_blank"
                          rel="noreferrer"
                          class="font-mono text-[11px] text-primary hover:underline"
                        >
                          {active.imdbId}
                        </a>
                      </dd>
                    </div>
                  {/if}
                  {#if active.awards}
                    <div class="col-span-2 sm:col-span-3 md:col-span-4">
                      <dt class="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">Awards</dt>
                      <dd class="mt-0.5 text-warning/95">{active.awards}</dd>
                    </div>
                  {/if}
                </dl>
              {/if}
            </section>
          {/if}

          <!-- Cast & Voice Actors strip -->
          {#if active.cast?.length > 0}
            <section class="space-y-2">
              <h3 class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                {active.isAnime ? 'Voice Cast & Characters' : 'Cast'}
              </h3>
              <div class="no-scrollbar flex gap-2.5 overflow-x-auto pb-1">
                {#each active.cast as person (`${person.name}:${person.role}`)}
                  <div class="flex w-28 shrink-0 items-center gap-2 rounded-md border border-border/70 bg-card/70 p-1.5">
                    {#if person.photo}
                      <img
                        src={person.photo}
                        alt={person.name}
                        loading="lazy"
                        class="size-9 shrink-0 rounded-full object-cover bg-secondary"
                      />
                    {:else}
                      <div class="grid size-9 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-semibold text-muted-foreground">
                        {person.name.slice(0, 2).toUpperCase()}
                      </div>
                    {/if}
                    <div class="min-w-0">
                      <p class="truncate text-[11px] font-medium text-foreground" title={person.name}>
                        {person.name}
                      </p>
                      {#if person.role}
                        <p class="truncate text-[10px] text-muted-foreground" title={person.role}>
                          {person.role}
                        </p>
                      {/if}
                    </div>
                  </div>
                {/each}
              </div>
            </section>
          {/if}

          <!-- Sonarr/Radarr-style Interactive Search panel (below Cast) -->
          {#if searchScope}
            <section
              bind:this={searchPanelEl}
              class="space-y-3 rounded-lg border border-primary/40 bg-card/70 p-4"
            >
              <div class="flex items-center justify-between gap-2">
                <h3 class="text-sm font-semibold">
                  Interactive Search · <span class="text-primary">{searchScope.label}</span>
                </h3>
                <Button size="icon-xs" variant="ghost" onclick={() => (searchScope = null)}>
                  <Icon name="x" class="size-3.5" />
                </Button>
              </div>
              {#key searchScope.nonce}
                <InteractiveSearch
                  media={active}
                  season={searchScope.season}
                  episode={searchScope.episode}
                  scopeLabel={searchScope.label}
                  autoSearch={true}
                />
              {/key}
            </section>
          {/if}

          <!-- Related Anime Seasons (AniList Prequel / Sequel links) -->
          {#if active.relatedSeasons?.length > 0}
            <section class="space-y-2">
              <h3 class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                Other Seasons
              </h3>
              <div class="flex flex-wrap gap-2">
                {#each active.relatedSeasons as rel (rel.id)}
                  <button
                    type="button"
                    onclick={() => switchToRelated(rel)}
                    class="inline-flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-left text-xs transition-colors hover:border-primary/60 hover:bg-accent/50"
                  >
                    <Badge variant="secondary" class="px-1.5 py-0 text-[9px] uppercase">
                      {rel.relationType}
                    </Badge>
                    <span class="font-medium text-foreground">{rel.title}</span>
                    {#if rel.episodeCount}
                      <span class="text-[10px] text-muted-foreground">({rel.episodeCount} eps)</span>
                    {/if}
                  </button>
                {/each}
              </div>
            </section>
          {/if}

          <!-- TV Series / Anime Per-Season Accordion (Sonarr-style) -->
          {#if active.type === 'series'}
            <section class="space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <h3 class="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                  {active.isAnime && seasons.length === 1
                    ? `Episodes (${seasons[0]?.episodes?.length ?? 0})`
                    : `Seasons (${seasons.length})`}
                </h3>
              </div>

              {#if loadingDetail && seasons.length === 0}
                <div class="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                  <Icon name="loader" class="size-4 animate-spin" />
                  Loading seasons…
                </div>
              {:else if seasons.length > 0}
                <div class="space-y-2">
                  {#each seasons as s (s.seasonNumber)}
                    {@const isOpen = Boolean(expandedSeasons[s.seasonNumber])}
                    {@const seasonCode = `S${pad2(s.seasonNumber)}`}
                    <div class="overflow-hidden rounded-lg border border-border bg-card">
                      <!-- Season header row -->
                      <div class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                        <button
                          type="button"
                          onclick={() => toggleSeason(s.seasonNumber)}
                          class="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <Icon
                            name={isOpen ? 'chevron-down' : 'chevron-right'}
                            class="size-4 shrink-0 text-muted-foreground"
                          />
                          <span class="text-sm font-semibold text-foreground">
                            {active.isAnime && seasons.length === 1
                              ? 'All Episodes'
                              : `Season ${s.seasonNumber}`}
                          </span>
                          <Badge variant="secondary" class="px-1.5 py-0 text-[10px]">
                            {s.episodes.length} ep{s.episodes.length === 1 ? '' : 's'}
                          </Badge>
                          {#if s.episodes[0]?.released}
                            <span class="hidden text-[11px] text-muted-foreground sm:inline">
                              {s.episodes[0].released.slice(0, 4)}
                            </span>
                          {/if}
                        </button>

                        <div class="flex shrink-0 items-center gap-1.5">
                          {#if !active.isAnime || seasons.length > 1}
                            <Button
                              size="sm"
                              variant="outline"
                              onclick={() =>
                                openInteractiveSearch({
                                  season: s.seasonNumber,
                                  label: `${active.title} ${seasonCode}`
                                })}
                            >
                              Search {seasonCode}
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={autoGrabbing}
                              onclick={() =>
                                handleAutoGrab(
                                  { season: s.seasonNumber },
                                  `${active.title} ${seasonCode}`
                                )}
                            >
                              Grab {seasonCode}
                            </Button>
                          {/if}
                          <Button
                            size="sm"
                            variant="ghost"
                            onclick={() => toggleSeason(s.seasonNumber)}
                          >
                            {isOpen ? 'Hide' : 'Episodes'}
                          </Button>
                        </div>
                      </div>

                      <!-- Expanded episodes for this season -->
                      {#if isOpen}
                        <div class="divide-y divide-border/70 border-t border-border bg-background/50">
                          {#each s.episodes as ep (ep.id)}
                            {@const code = active.isAnime
                              ? `EP ${pad2(ep.episodeNumber)}`
                              : `S${pad2(ep.seasonNumber)}E${pad2(ep.episodeNumber)}`}
                            <div class="flex items-center justify-between gap-3 px-3.5 py-2">
                              <div class="min-w-0 flex-1">
                                <div class="flex items-center gap-2">
                                  <span class="font-mono text-[11px] font-semibold text-primary">{code}</span>
                                  <p class="truncate text-xs font-medium text-foreground">{ep.title}</p>
                                  {#if ep.released}
                                    <span class="hidden text-[11px] text-muted-foreground sm:inline">
                                      {ep.released.slice(0, 10)}
                                    </span>
                                  {/if}
                                </div>
                                {#if ep.overview}
                                  <p class="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                                    {ep.overview}
                                  </p>
                                {/if}
                              </div>

                              <div class="flex shrink-0 items-center gap-1.5">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  class="h-7 px-2 text-[11px]"
                                  title="Interactive Search for this episode"
                                  onclick={() =>
                                    openInteractiveSearch({
                                      season: ep.seasonNumber,
                                      episode: ep.episodeNumber,
                                      label: `${active.title} ${code}`
                                    })}
                                >
                                  Pick
                                </Button>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  class="h-7 px-2 text-[11px]"
                                  disabled={autoGrabbing}
                                  title="Auto-grab best release"
                                  onclick={() =>
                                    handleAutoGrab(
                                      { season: ep.seasonNumber, episode: ep.episodeNumber },
                                      `${active.title} ${code}`
                                    )}
                                >
                                  Auto
                                </Button>
                              </div>
                            </div>
                          {/each}
                        </div>
                      {/if}
                    </div>
                  {/each}
                </div>
              {:else}
                <p class="text-xs text-muted-foreground">
                  No season metadata available yet. Click "Interactive Search" above to browse all torrents.
                </p>
              {/if}
            </section>
          {/if}
        </div>
      </Dialog.Content>
    {/if}
  </Dialog.Portal>
</Dialog.Root>
