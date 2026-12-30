<script>
  import { Dialog } from 'bits-ui';
  import {
    backdropUrl,
    getEpisodes,
    getItem,
    getItems,
    getSeasons,
    getSeriesEpisodes,
    getSimilar,
    thumbUrl
  } from './api.js';
  import {
    ui,
    withUserData,
    closeDetail,
    navigate,
    toggleFavorite,
    togglePlayed,
    notify
  } from './state.svelte.js';
  import { player, startPlayback } from './playback.svelte.js';
  import { episodeCode, formatRuntime, progressPercent, seasonCountText } from './format.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Badge from './ui/Badge.svelte';
  import Tabs from './ui/Tabs.svelte';
  import MediaCard from './MediaCard.svelte';

  let { session } = $props();

  let scrollEl = $state(null);
  let full = $state(null);
  let similar = $state([]);
  let seasons = $state([]);
  let episodes = $state([]);
  let seriesQueue = $state([]);
  let activeSeasonId = $state(null);
  let collectionItems = $state([]);
  let loading = $state(false);
  let episodesLoading = $state(false);
  let loadSeq = 0;
  let epSeq = 0;

  const basic = $derived(ui.detail);
  const rawItem = $derived(full ?? basic);
  const item = $derived(rawItem ? withUserData(rawItem) : null);
  const isSeries = $derived(item?.Type === 'Series');
  const isBoxSet = $derived(item?.Type === 'BoxSet');
  const backdrop = $derived(item ? backdropUrl(session, item, 1400) : null);

  const shownEpisodes = $derived(episodes.map(withUserData));

  const nextEpisode = $derived.by(() => {
    if (!isSeries || shownEpisodes.length === 0) return null;
    const inProgress = shownEpisodes.find(
      (ep) => !ep.UserData?.Played && (ep.UserData?.PlaybackPositionTicks ?? 0) > 0
    );
    if (inProgress) return inProgress;
    return shownEpisodes.find((ep) => !ep.UserData?.Played) ?? shownEpisodes[0];
  });

  $effect(() => {
    const target = ui.detail;
    if (!target) return;
    load(target);
  });

  // Start each title at the top of the modal.
  $effect(() => {
    const id = ui.detail?.Id;
    void id;
    if (scrollEl) scrollEl.scrollTop = 0;
  });

  async function load(target) {
    const seq = ++loadSeq;
    epSeq++;
    full = null;
    similar = [];
    seasons = [];
    episodes = [];
    seriesQueue = [];
    activeSeasonId = null;
    collectionItems = [];
    loading = true;

    try {
      const [itemRes, simRes] = await Promise.allSettled([
        getItem(session, target.Id),
        getSimilar(session, target.Id, 12)
      ]);
      if (seq !== loadSeq) return;

      const detail = itemRes.status === 'fulfilled' && itemRes.value ? itemRes.value : target;
      full = detail;
      similar =
        simRes.status === 'fulfilled'
          ? (simRes.value?.Items ?? []).filter((entry) => entry.Id !== detail.Id)
          : [];

      if (detail.Type === 'Series') {
        try {
          const data = await getSeasons(session, detail.Id);
          if (seq !== loadSeq) return;
          seasons = data?.Items ?? [];
          const preferred = pickSeason(detail, seasons);
          if (preferred) loadEpisodes(preferred.Id, seq);
          // Full ordered series queue so autoplay can cross season boundaries.
          getSeriesEpisodes(session, detail.Id)
            .then((list) => {
              if (seq === loadSeq) seriesQueue = list;
            })
            .catch(() => {});
        } catch {
          /* no seasons available */
        }
      } else if (detail.Type === 'BoxSet') {
        try {
          const data = await getItems(session, detail.Id, {
            recursive: true,
            limit: 100,
            sortBy: 'SortName',
            sortOrder: 'Ascending'
          });
          if (seq !== loadSeq) return;
          collectionItems = data?.Items ?? [];
        } catch {
          collectionItems = [];
        }
      }
    } catch (err) {
      if (seq === loadSeq) notify(`Could not load details: ${err?.message ?? err}`, 'error');
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  function pickSeason(detail, seasonList) {
    if (!seasonList.length) return null;
    return (
      seasonList.find((season) => (season.UserData?.UnplayedItemCount ?? 0) > 0) ??
      seasonList.find((season) => !season.UserData?.Played) ??
      seasonList[0]
    );
  }

  async function loadEpisodes(seasonId, parentSeq = loadSeq) {
    const my = ++epSeq;
    activeSeasonId = seasonId;
    episodesLoading = true;
    episodes = [];
    try {
      const data = await getEpisodes(session, rawItem.Id, seasonId);
      if (my !== epSeq || parentSeq !== loadSeq) return;
      episodes = data?.Items ?? [];
    } catch (err) {
      if (my === epSeq) notify(`Could not load episodes: ${err?.message ?? err}`, 'error');
    } finally {
      if (my === epSeq) episodesLoading = false;
    }
  }

  function playMain() {
    if (!item) return;
    if (isBoxSet) {
      if (collectionItems.length) {
        const queue = collectionItems;
        closeDetail();
        startPlayback(session, queue[0], queue);
      }
      return;
    }
    if (isSeries) {
      if (nextEpisode) {
        const ep = nextEpisode;
        const queue = seriesQueue.length ? seriesQueue : shownEpisodes;
        closeDetail();
        startPlayback(session, ep, queue);
      }
      return;
    }
    const target = item;
    closeDetail();
    startPlayback(session, target);
  }

  function playEpisode(ep) {
    const queue = seriesQueue.length ? seriesQueue : shownEpisodes;
    closeDetail();
    startPlayback(session, ep, queue);
  }

  function playRandom() {
    if (!shownEpisodes.length) return;
    const pick = shownEpisodes[Math.floor(Math.random() * shownEpisodes.length)];
    playEpisode(pick);
  }

  function openPerson(person) {
    if (!person?.Id) return;
    const target = {
      name: 'person',
      id: person.Id,
      personName: person.Name,
      imageTag: person.PrimaryImageTag ?? null
    };
    closeDetail();
    navigate(target);
  }

  function mainLabel() {
    if (!item) return 'Play';
    if (isBoxSet) return 'Play all';
    if (isSeries) {
      if (!nextEpisode) return 'Play';
      return nextEpisode.UserData?.PlaybackPositionTicks
        ? `Resume ${episodeCode(nextEpisode)}`
        : `Play ${episodeCode(nextEpisode)}`;
    }
    return item.UserData?.PlaybackPositionTicks ? 'Resume' : 'Play';
  }

  const seasonTabs = $derived(seasons.map((season) => ({ value: season.Id, label: season.Name })));
  const cast = $derived(
    (item?.People ?? []).filter((p) => p.Type === 'Actor' || p.Type === 'GuestStar').slice(0, 10)
  );
  const directors = $derived((item?.People ?? []).filter((p) => p.Type === 'Director'));
  const writers = $derived((item?.People ?? []).filter((p) => p.Type === 'Writer'));
  const runtime = $derived(
    item && item.Type !== 'Series' && item.Type !== 'BoxSet' ? formatRuntime(item.RunTimeTicks) : ''
  );
  const kindLabel = $derived.by(() => {
    if (!item) return '';
    if (isSeries) return 'Series';
    if (isBoxSet) return 'Collection';
    if (item.Type === 'Episode') return 'Episode';
    return 'Movie';
  });
</script>

<Dialog.Root
  open={Boolean(ui.detail && item && !player.starting && !player.embedded)}
  onOpenChange={(open) => {
    if (!open) closeDetail();
  }}
>
  <Dialog.Portal>
    {#if ui.detail && item && !player.starting && !player.embedded}
      <Dialog.Overlay class="animate-fade-in fixed inset-0 z-50 bg-black/80" />
      <Dialog.Content
        bind:ref={scrollEl}
        class="fixed inset-0 z-[51] m-auto h-[100dvh] max-h-[100dvh] w-full overflow-y-auto rounded-none border-0 bg-background pb-[env(safe-area-inset-bottom)] shadow-2xl shadow-black/70 outline-none sm:h-fit sm:max-h-[88vh] sm:w-[calc(100%-2rem)] sm:max-w-5xl sm:rounded-lg sm:border sm:border-border sm:pb-0"
      >
        <Dialog.Title class="sr-only">
          {item.Type === 'Episode' && item.SeriesName ? item.SeriesName : item.Name}
        </Dialog.Title>
        <Dialog.Description class="sr-only">
          Details, episodes and similar titles for {item.Name}.
        </Dialog.Description>

        <!-- Header -->
        <div class="relative overflow-hidden border-b bg-card">
          {#if backdrop}
            <img src={backdrop} alt="" class="absolute inset-0 h-full w-full object-cover opacity-45" />
          {:else}
            <div class="absolute inset-0 bg-gradient-to-br from-secondary to-card"></div>
          {/if}
          <div class="absolute inset-0 bg-gradient-to-r from-background via-background/80 to-background/25"></div>
          <div class="absolute inset-0 bg-gradient-to-t from-background via-background/35 to-transparent"></div>

          <Button
            variant="secondary"
            size="icon-sm"
            class="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] z-20 size-9 sm:top-3 sm:right-3 sm:size-8"
            onclick={closeDetail}
            aria-label="Close details"
            title="Close (Esc)"
          >
            <Icon name="x" class="size-4" />
          </Button>

          <div class="relative z-10 flex min-h-[220px] flex-col justify-end gap-2 p-4 pt-[max(4rem,calc(env(safe-area-inset-top)+3rem))] sm:min-h-[290px] sm:p-7 sm:pt-20">
            <div class="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">{kindLabel}</Badge>
              {#if item.UserData?.IsFavorite}
                <Badge variant="outline" class="bg-background/70">
                  <Icon name="check" class="size-3" /> In My List
                </Badge>
              {/if}
            </div>

            <h2 class="font-display text-3xl leading-[0.95] text-primary sm:text-4xl">
              {item.Type === 'Episode' && item.SeriesName ? item.SeriesName : item.Name}
            </h2>
            {#if item.Type === 'Episode'}
              <p class="text-sm text-muted-foreground">{episodeCode(item)} · {item.Name}</p>
            {/if}

            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {#if item.ProductionYear && item.Type !== 'Episode'}
                <span>{item.ProductionYear}</span>
              {/if}
              {#if item.OfficialRating}
                <span class="rounded-sm border px-1.5 py-px text-[10px] font-medium">{item.OfficialRating}</span>
              {/if}
              {#if runtime}
                <span>{runtime}</span>
              {/if}
              {#if isSeries && seasons.length > 0}
                <span>{seasonCountText(seasons.length)}</span>
              {/if}
              {#if item.CommunityRating}
                <span class="inline-flex items-center gap-1">
                  <Icon name="star" class="size-3 text-foreground" />
                  {Number(item.CommunityRating).toFixed(1)}
                </span>
              {/if}
              {#if item.UserData?.Played}
                <span class="inline-flex items-center gap-1 text-primary">
                  <Icon name="check" class="size-3" strokeWidth={2.4} /> Watched
                </span>
              {/if}
            </div>

            {#if item.Genres?.length}
              <div class="flex flex-wrap gap-1.5">
                {#each item.Genres.slice(0, 4) as genre (genre)}
                  <span class="rounded-sm border bg-background/70 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {genre}
                  </span>
                {/each}
              </div>
            {/if}

            {#if item.Overview}
              <p class="mt-1 line-clamp-3 max-w-3xl text-sm leading-relaxed text-foreground/85">
                {item.Overview}
              </p>
            {/if}

            <div class="mt-3 flex flex-wrap items-center gap-2">
              <Button onclick={playMain} disabled={isBoxSet && loading && collectionItems.length === 0}>
                <Icon name="play" class="size-4" />
                {mainLabel()}
              </Button>

              <Button variant="secondary" onclick={() => toggleFavorite(session, rawItem)}>
                <Icon name={item.UserData?.IsFavorite ? 'check' : 'plus'} class="size-4" />
                {item.UserData?.IsFavorite ? 'In My List' : 'Add to My List'}
              </Button>

              <Button
                variant="secondary"
                size="icon"
                onclick={() => togglePlayed(session, rawItem)}
                title={item.UserData?.Played ? 'Mark as unwatched' : 'Mark as watched'}
                aria-label={item.UserData?.Played ? 'Mark as unwatched' : 'Mark as watched'}
              >
                <Icon name={item.UserData?.Played ? 'eye-off' : 'eye'} class="size-4" />
              </Button>

              {#if isSeries && shownEpisodes.length > 1}
                <Button
                  variant="secondary"
                  size="icon"
                  onclick={playRandom}
                  title="Play a random episode"
                  aria-label="Play a random episode"
                >
                  <Icon name="shuffle" class="size-4" />
                </Button>
              {/if}
            </div>
          </div>
        </div>

        <!-- Body -->
        <div class="space-y-7 p-5 sm:p-7">
          {#if isSeries}
            {#if seasons.length > 1}
              <div class="no-scrollbar -mx-1 overflow-x-auto px-1">
                <Tabs items={seasonTabs} value={activeSeasonId} onValueChange={(id) => loadEpisodes(id)} />
              </div>
            {:else if seasons.length === 1}
              <p class="label-silk text-muted-foreground">
                {seasons[0].Name}
              </p>
            {/if}

            <div class="flex flex-col gap-0.5">
              {#if episodesLoading}
                {#each Array(4) as _, i (i)}
                  <div class="flex items-center gap-3 p-2">
                    <div class="skeleton aspect-video w-28 shrink-0 rounded-md sm:w-40"></div>
                    <div class="flex-1 space-y-2">
                      <div class="skeleton h-3.5 w-1/2 rounded-sm"></div>
                      <div class="skeleton h-3 w-3/4 rounded-sm"></div>
                    </div>
                  </div>
                {/each}
              {:else if shownEpisodes.length === 0}
                <p class="rounded-md border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                  No episodes found for this season.
                </p>
              {:else}
                {#each shownEpisodes as ep, index (ep.Id)}
                  {@const thumb = thumbUrl(session, ep, 420)}
                  {@const pct = progressPercent(ep)}
                  {@const epPlayed = ep.UserData?.Played}
                  <div
                    class="group flex items-start gap-2.5 rounded-md p-2 transition-colors hover:bg-accent/50 sm:gap-4"
                  >
                    <span class="hidden w-5 shrink-0 pt-1 text-right text-xs text-muted-foreground tabular-nums sm:inline">
                      {ep.IndexNumber ?? index + 1}
                    </span>
                    <button
                      class="relative aspect-video w-28 shrink-0 overflow-hidden rounded-sm border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-40"
                      onclick={() => playEpisode(ep)}
                      title={`Play ${ep.Name}`}
                    >
                      {#if thumb}
                        <img src={thumb} alt="" loading="lazy" class="h-full w-full object-cover" />
                      {:else}
                        <div class="grid h-full w-full place-items-center">
                          <Icon name="film" class="size-5 text-muted-foreground/50" />
                        </div>
                      {/if}
                      <span class="absolute inset-0 grid place-items-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
                        <span class="paper-disc grid size-8 place-items-center rounded-full">
                          <Icon name="play" class="size-3.5" />
                        </span>
                      </span>
                      {#if pct > 0}
                        <div class="absolute inset-x-0 bottom-0 h-1 bg-white/25">
                          <div class="h-full bg-primary" style="width: {pct}%"></div>
                        </div>
                      {/if}
                      {#if epPlayed}
                        <span class="absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-sm bg-background/85 text-primary">
                          <Icon name="check" class="size-3" strokeWidth={2.4} />
                        </span>
                      {/if}
                    </button>

                    <div class="min-w-0 flex-1">
                      <div class="flex items-baseline justify-between gap-2 sm:gap-3">
                        <h4 class="truncate text-sm font-medium">
                          <span class="mr-1 font-mono text-xs text-muted-foreground sm:hidden">{ep.IndexNumber ?? index + 1}.</span>{ep.Name}
                        </h4>
                        <span class="shrink-0 text-xs text-muted-foreground">
                          {formatRuntime(ep.RunTimeTicks)}
                        </span>
                      </div>
                      {#if ep.Overview}
                        <p class="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {ep.Overview}
                        </p>
                      {/if}
                      <div class="mt-2 flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          class="h-8 px-3 sm:h-7 sm:px-2.5"
                          onclick={() => playEpisode(ep)}
                        >
                          <Icon name="play" class="size-3" />
                          {ep.UserData?.PlaybackPositionTicks ? 'Resume' : 'Play'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          class="size-8 text-muted-foreground sm:size-7"
                          onclick={(event) => {
                            event.stopPropagation();
                            togglePlayed(session, ep);
                          }}
                          title={epPlayed ? 'Mark as unwatched' : 'Mark as watched'}
                          aria-label={epPlayed ? 'Mark as unwatched' : 'Mark as watched'}
                        >
                          <Icon name={epPlayed ? 'rotate-ccw' : 'check'} class="size-3.5" />
                        </Button>
                        {#if epPlayed}
                          <span class="text-[11px] text-muted-foreground">Watched</span>
                        {/if}
                      </div>
                    </div>
                  </div>
                {/each}
              {/if}
            </div>
          {:else if isBoxSet}
            <div>
              <h3 class="mb-3 flex items-baseline gap-2 text-sm font-semibold">
                In this collection
                {#if collectionItems.length}
                  <span class="text-xs font-normal text-muted-foreground">
                    {collectionItems.length} titles
                  </span>
                {/if}
              </h3>
              {#if loading && collectionItems.length === 0}
                <div class="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 md:grid-cols-4">
                  {#each Array(8) as _, i (i)}
                    <div class="skeleton aspect-[2/3] w-full rounded-md"></div>
                  {/each}
                </div>
              {:else if collectionItems.length === 0}
                <p class="text-sm text-muted-foreground">This collection is empty.</p>
              {:else}
                <div class="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 md:grid-cols-4">
                  {#each collectionItems as entry (entry.Id)}
                    <MediaCard {session} item={entry} fluid />
                  {/each}
                </div>
              {/if}
            </div>
          {:else}
            <div class="grid gap-7 md:grid-cols-[1fr_1.25fr]">
              <div>
                <h3 class="mb-3 text-sm font-semibold">Details</h3>
                <dl class="space-y-2.5 text-[13px]">
                  {#if item.Genres?.length}
                    <div class="flex gap-3">
                      <dt class="w-16 shrink-0 text-xs text-muted-foreground">Genres</dt>
                      <dd class="min-w-0">{item.Genres.join(', ')}</dd>
                    </div>
                  {/if}
                  {#if directors.length > 0}
                    <div class="flex gap-3">
                      <dt class="w-16 shrink-0 text-xs text-muted-foreground">Director</dt>
                      <dd class="min-w-0 leading-relaxed">
                        {#each directors as person, i (person.Id ?? person.Name)}
                          {#if i > 0}<span class="text-muted-foreground">, </span>{/if}
                          <button
                            type="button"
                            class="text-left underline-offset-2 transition-colors hover:text-primary hover:underline"
                            onclick={() => openPerson(person)}
                          >
                            {person.Name}
                          </button>
                        {/each}
                      </dd>
                    </div>
                  {/if}
                  {#if writers.length > 0}
                    <div class="flex gap-3">
                      <dt class="w-16 shrink-0 text-xs text-muted-foreground">Writers</dt>
                      <dd class="min-w-0 leading-relaxed">
                        {#each writers as person, i (person.Id ?? person.Name)}
                          {#if i > 0}<span class="text-muted-foreground">, </span>{/if}
                          <button
                            type="button"
                            class="text-left underline-offset-2 transition-colors hover:text-primary hover:underline"
                            onclick={() => openPerson(person)}
                          >
                            {person.Name}
                          </button>
                        {/each}
                      </dd>
                    </div>
                  {/if}
                  {#if cast.length > 0}
                    <div class="flex gap-3">
                      <dt class="w-16 shrink-0 text-xs text-muted-foreground">Cast</dt>
                      <dd class="min-w-0 leading-relaxed">
                        {#each cast as person, i (person.Id ?? person.Name)}
                          {#if i > 0}<span class="text-muted-foreground">, </span>{/if}
                          <button
                            type="button"
                            class="text-left underline-offset-2 transition-colors hover:text-primary hover:underline"
                            onclick={() => openPerson(person)}
                          >
                            {person.Name}
                          </button>
                        {/each}
                      </dd>
                    </div>
                  {/if}
                  {#if item.Studios?.length}
                    <div class="flex gap-3">
                      <dt class="w-16 shrink-0 text-xs text-muted-foreground">Studio</dt>
                      <dd class="min-w-0">{item.Studios.map((s) => s.Name).join(', ')}</dd>
                    </div>
                  {/if}
                </dl>
              </div>

              <div>
                <h3 class="mb-3 text-sm font-semibold">More Like This</h3>
                {#if similar.length > 0}
                  <div class="grid grid-cols-2 gap-3">
                    {#each similar.slice(0, 4) as entry (entry.Id)}
                      <MediaCard {session} item={entry} variant="landscape" fluid />
                    {/each}
                  </div>
                {:else if loading}
                  <div class="grid grid-cols-2 gap-3">
                    {#each Array(4) as _, i (i)}
                      <div class="skeleton aspect-video w-full rounded-md"></div>
                    {/each}
                  </div>
                {:else}
                  <p class="text-sm text-muted-foreground">Nothing similar to show yet.</p>
                {/if}
              </div>
            </div>
          {/if}

          {#if isSeries && similar.length > 0}
            <div class="border-t pt-6">
              <h3 class="mb-3 text-sm font-semibold">More Like This</h3>
              <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {#each similar.slice(0, 8) as entry (entry.Id)}
                  <MediaCard {session} item={entry} variant="landscape" fluid />
                {/each}
              </div>
            </div>
          {/if}
        </div>
      </Dialog.Content>
    {/if}
  </Dialog.Portal>
</Dialog.Root>
