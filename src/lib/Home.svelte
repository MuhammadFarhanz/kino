<script>
  import { backdropUrl, getHomeData, getHomeExtraRows } from './api.js';
  import {
    ui,
    withUserData,
    openDetail,
    toggleFavorite,
    navigate
  } from './state.svelte.js';
  import { startPlayback } from './playback.svelte.js';
  import { itemMeta, progressPercent, remainingText } from './format.js';
  import { cn } from './utils.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import MediaCard from './MediaCard.svelte';
  import Row from './Row.svelte';

  let { session } = $props();

  let home = $state({ resume: [], nextUp: [], latest: [], counts: null });
  let extraRows = $state([]);
  let loading = $state(true);
  let error = $state('');
  let loadSeq = 0;
  let heroIndex = $state(0);
  let heroHovered = $state(false);

  const heroPool = $derived.by(() => {
    const combined = [...(home.latest ?? []), ...(home.resume ?? [])];
    const seen = new Set();
    const unique = [];
    for (const item of combined) {
      if (!item?.Id || seen.has(item.Id)) continue;
      seen.add(item.Id);
      unique.push(item);
    }
    const withArt = unique.filter(
      (item) => item.BackdropImageTags?.length || item.ParentBackdropImageTags?.length
    );
    return (withArt.length >= 2 ? withArt : unique).slice(0, 5);
  });

  const heroRaw = $derived(heroPool.length ? heroPool[heroIndex % heroPool.length] : null);
  const hero = $derived(heroRaw ? withUserData(heroRaw) : null);
  const heroBackdrop = $derived(hero ? backdropUrl(session, hero, 1600) : null);
  const heroMeta = $derived(hero ? itemMeta(hero) : '');
  const heroPct = $derived(hero ? progressPercent(hero) : 0);
  const heroRemaining = $derived(hero ? remainingText(hero) : '');

  async function load() {
    const seq = ++loadSeq;
    const s = session;
    try {
      const [data, rows] = await Promise.all([getHomeData(s), getHomeExtraRows(s)]);
      if (seq !== loadSeq) return;
      home = data;
      extraRows = rows;
      error = '';
    } catch (err) {
      if (seq !== loadSeq) return;
      error = `Could not load your home feed: ${err?.message ?? err}`;
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  $effect(() => {
    const tick = ui.refresh;
    const s = session;
    if (!s) return;
    void tick;
    load();
  });

  // Advance the featured title; a manual pick restarts the countdown.
  $effect(() => {
    if (ui.prefs.reduceMotion || heroHovered) return;
    if (heroPool.length <= 1) return;
    const current = heroIndex;
    const id = setTimeout(() => {
      heroIndex = (current + 1) % heroPool.length;
    }, 9000);
    return () => clearTimeout(id);
  });

  // Warm the next backdrop so rotation never flashes an empty frame.
  $effect(() => {
    if (!session || heroPool.length <= 1) return;
    const next = heroPool[(heroIndex + 1) % heroPool.length];
    if (!next) return;
    const url = backdropUrl(session, next, 1600);
    if (url) {
      const img = new Image();
      img.src = url;
    }
  });

  function heroPlay() {
    if (!heroRaw) return;
    if (heroRaw.Type === 'Series' || heroRaw.Type === 'BoxSet') openDetail(heroRaw);
    else startPlayback(session, heroRaw);
  }

  function playSomething() {
    const pool = [];
    const seen = new Set();
    const add = (item) => {
      if (!item?.Id || seen.has(item.Id)) return;
      if (item.Type !== 'Movie' && item.Type !== 'Episode') return;
      seen.add(item.Id);
      pool.push(item);
    };
    for (const item of home.resume ?? []) add(item);
    for (const item of home.nextUp ?? []) add(item);
    for (const item of home.latest ?? []) add(item);
    for (const row of extraRows) for (const item of row.items ?? []) add(item);

    if (pool.length === 0) {
      if (!heroRaw) return;
      if (heroRaw.Type === 'Movie' || heroRaw.Type === 'Episode') startPlayback(session, heroRaw);
      else openDetail(heroRaw);
      return;
    }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    startPlayback(session, pick);
  }

  function heroLabel() {
    if (!heroRaw) return 'Play';
    if (heroRaw.Type === 'Series' || heroRaw.Type === 'BoxSet') return 'Open series';
    return hero.UserData?.PlaybackPositionTicks ? 'Resume' : 'Play';
  }

  const heroKind = $derived.by(() => {
    if (!heroRaw) return '';
    if (hero.UserData?.PlaybackPositionTicks) return 'Continue watching';
    if (heroRaw.Type === 'Series') return 'Series';
    if (heroRaw.Type === 'Episode') return 'Episode';
    return 'Featured';
  });

  function scrollToTop() {
    const scroller = document.getElementById('main-scroll');
    if (scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
  }
</script>

{#if loading && !hero}
  <div class="w-full pb-16">
    <div class="relative h-[60vh] max-h-[660px] min-h-[420px] w-full overflow-hidden bg-card">
      <div class="skeleton absolute inset-0"></div>
      <div class="absolute inset-0 bg-gradient-to-r from-background via-background/70 to-transparent"></div>
      <div class="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-background via-background/40 to-transparent"></div>
      <div class="absolute inset-x-0 bottom-0 max-w-3xl space-y-3 px-5 pb-12 sm:px-8 lg:px-12">
        <div class="skeleton h-3 w-24 rounded-sm"></div>
        <div class="skeleton h-10 w-2/3 max-w-lg rounded-sm"></div>
        <div class="skeleton h-4 w-1/2 max-w-md rounded-sm"></div>
        <div class="flex gap-2.5 pt-2">
          <div class="skeleton h-10 w-28 rounded-md"></div>
          <div class="skeleton h-10 w-32 rounded-md"></div>
        </div>
      </div>
    </div>
    <div class="space-y-8 px-5 pt-8 sm:px-8 lg:px-12">
      {#each Array(2) as _, row (row)}
        <div>
          <div class="skeleton mb-3 h-4 w-36 rounded-sm"></div>
          <div class="flex gap-4 overflow-hidden">
            {#each Array(7) as _, i (i)}
              <div class="w-[142px] shrink-0 sm:w-[156px] lg:w-[168px]">
                <div class="skeleton aspect-[2/3] w-full rounded-md"></div>
                <div class="skeleton mt-2 h-3.5 w-3/4 rounded-sm"></div>
              </div>
            {/each}
          </div>
        </div>
      {/each}
    </div>
  </div>
{:else if error && !hero}
  <div class="grid place-items-center px-5 py-28 text-center">
    <div class="max-w-sm rounded-lg border border-destructive/30 bg-card p-6">
      <Icon name="circle-x" class="mx-auto size-8 text-destructive" />
      <p class="mt-3 text-sm text-muted-foreground">{error}</p>
      <Button class="mt-4" size="sm" onclick={load}>Try again</Button>
    </div>
  </div>
{:else if !hero && (home.latest?.length ?? 0) === 0 && (home.resume?.length ?? 0) === 0}
  <div class="grid place-items-center px-5 py-32 text-center">
    <div class="max-w-sm">
      <div class="mx-auto grid size-12 place-items-center rounded-lg border bg-card text-muted-foreground">
        <Icon name="film" class="size-5" />
      </div>
      <h1 class="mt-4 text-lg font-semibold tracking-tight">Your library is ready</h1>
      <p class="mt-1.5 text-sm leading-relaxed text-muted-foreground">
        Pick a library from the sidebar to start browsing, or use search to find a title.
      </p>
    </div>
  </div>
{:else}
  <div class="w-full pb-16">
    {#if hero}
      <section
        class="relative h-[60vh] max-h-[660px] min-h-[420px] w-full overflow-hidden bg-card"
        aria-label="Featured title"
        onmouseenter={() => (heroHovered = true)}
        onmouseleave={() => (heroHovered = false)}
      >
        {#key heroRaw.Id}
          {#if heroBackdrop}
            <img
              src={heroBackdrop}
              alt=""
              class="animate-fade-in absolute inset-0 h-full w-full object-cover object-center"
            />
          {/if}
        {/key}

        <div class="absolute inset-0 bg-gradient-to-r from-background via-background/65 to-transparent"></div>
        <div class="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-background via-background/40 to-transparent"></div>
        <div class="absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/55 to-transparent"></div>

        <div class="relative z-10 flex h-full max-w-3xl flex-col justify-end px-5 pb-28 sm:px-8 sm:pb-32 lg:px-12">
          {#key heroRaw.Id}
            <div class="animate-fade-in">
              <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                <span class="label-silk text-primary">{heroKind}</span>
                {#if heroMeta}
                  <span class="text-foreground/35">·</span>
                  <span class="truncate font-mono text-[11px] text-foreground/75">{heroMeta}</span>
                {/if}
              </div>

              <h1 class="mt-3 line-clamp-2 font-display text-4xl leading-[0.92] text-primary drop-shadow-[0_2px_18px_rgba(0,0,0,0.45)] sm:text-6xl lg:text-7xl">
                {hero.Type === 'Episode' && hero.SeriesName ? hero.SeriesName : hero.Name}
              </h1>

              {#if hero.Type === 'Episode' && hero.Name}
                <p class="mt-2 text-sm font-medium text-foreground/85">{hero.Name}</p>
              {/if}

              {#if hero.Overview}
                <p class="mt-3 line-clamp-2 max-w-xl text-sm leading-relaxed text-foreground/80 sm:line-clamp-3">
                  {hero.Overview}
                </p>
              {/if}

              <div class="mt-5 flex flex-wrap items-center gap-2.5">
                <Button size="lg" class="h-10 px-6" onclick={heroPlay}>
                  <Icon name="play" class="size-4" />
                  {heroLabel()}
                </Button>
                <Button
                  variant="secondary"
                  size="lg"
                  class="h-10 border border-white/10 bg-white/10 px-5 text-foreground backdrop-blur-sm hover:bg-white/20"
                  onclick={() => openDetail(heroRaw)}
                >
                  <Icon name="info" class="size-4" />
                  More info
                </Button>
                <button
                  class="grid size-10 place-items-center rounded-md border border-white/15 bg-black/35 text-foreground backdrop-blur-sm transition-colors outline-none hover:bg-white/15 focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  onclick={() => toggleFavorite(session, heroRaw)}
                  title={hero.UserData?.IsFavorite ? 'Remove from My List' : 'Add to My List'}
                  aria-label={hero.UserData?.IsFavorite ? 'Remove from My List' : 'Add to My List'}
                >
                  <Icon name={hero.UserData?.IsFavorite ? 'bookmark-check' : 'bookmark'} class="size-4" />
                </button>
                <button
                  class="grid size-10 place-items-center rounded-md border border-white/15 bg-black/35 text-foreground backdrop-blur-sm transition-colors outline-none hover:bg-white/15 focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  onclick={playSomething}
                  title="Play something"
                  aria-label="Play something"
                >
                  <Icon name="shuffle" class="size-4" />
                </button>
              </div>

              {#if heroPct > 0}
                <div class="mt-4 flex w-56 max-w-full items-center gap-2.5">
                  <div class="h-1 flex-1 overflow-hidden rounded-full bg-white/20">
                    <div class="h-full rounded-full bg-primary" style="width: {heroPct}%"></div>
                  </div>
                  {#if heroRemaining}
                    <span class="shrink-0 font-mono text-[10px] text-foreground/70">{heroRemaining}</span>
                  {/if}
                </div>
              {/if}
            </div>
          {/key}
        </div>

        {#if heroPool.length > 1}
          <div class="absolute right-5 bottom-24 z-10 flex items-center gap-1.5 sm:right-8 lg:right-12">
            {#each heroPool as item, index (item.Id)}
              {@const active = index === heroIndex % heroPool.length}
              <button
                class={cn(
                  'h-1.5 rounded-full transition-all duration-300 outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active ? 'w-5 bg-primary' : 'w-1.5 bg-foreground/30 hover:bg-foreground/60'
                )}
                onclick={() => (heroIndex = index)}
                aria-label="Show featured title {index + 1}"
                aria-current={active ? 'true' : undefined}
              ></button>
            {/each}
          </div>
        {/if}
      </section>
    {/if}

    <div class="relative z-10 -mt-16 space-y-8 px-5 sm:-mt-20 sm:px-8 lg:px-12">
      {#if error}
        <p class="rounded-md border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          {error}
        </p>
      {/if}

      {#if home.resume?.length > 0}
        <Row title="Continue Watching" count={home.resume.length}>
          {#each home.resume as item (item.Id)}
            <MediaCard {session} {item} variant="landscape" playOnClick />
          {/each}
        </Row>
      {/if}

      {#if home.nextUp?.length > 0}
        <Row title="Next Up" subtitle="New episodes from shows you watch" count={home.nextUp.length}>
          {#each home.nextUp as item (item.Id)}
            <MediaCard {session} {item} variant="landscape" playOnClick showSeries />
          {/each}
        </Row>
      {/if}

      {#each extraRows as row (row.id)}
        <Row
          title={row.title}
          count={row.items.length}
          action={row.id === 'mylist'
            ? { label: 'View all', onclick: () => navigate({ name: 'mylist' }) }
            : null}
        >
          {#each row.items as item (item.Id)}
            <MediaCard {session} {item} showSeries={row.id === 'mylist'} />
          {/each}
        </Row>
      {/each}

      {#if home.latest?.length > 0}
        <Row title="Recently Added" count={home.latest.length}>
          {#each home.latest as item (item.Id)}
            <MediaCard {session} {item} />
          {/each}
        </Row>
      {/if}

      {#if home.counts}
        <div class="flex flex-wrap items-center justify-between gap-3 border-t pt-5 text-xs text-muted-foreground">
          <div class="flex flex-wrap items-center gap-x-5 gap-y-1">
            <span><span class="font-medium text-foreground">{home.counts.MovieCount ?? 0}</span> movies</span>
            <span><span class="font-medium text-foreground">{home.counts.SeriesCount ?? 0}</span> series</span>
            <span><span class="font-medium text-foreground">{home.counts.EpisodeCount ?? 0}</span> episodes</span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            onclick={() => {
              loading = true;
              scrollToTop();
              load();
            }}
          >
            <Icon name="refresh" class="size-3.5" />
            Refresh feed
          </Button>
        </div>
      {/if}
    </div>
  </div>
{/if}
