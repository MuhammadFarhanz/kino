<script>
  import { Dialog } from 'bits-ui';
  import { backdropUrl, getHomeData, getHomeExtraRows, sortResumeByNewest } from './api.js';
  import {
    ui,
    HOME_SECTION_CATALOG,
    defaultHomeSections,
    normalizeHomeSections,
    savePrefs,
    withUserData,
    openDetail,
    toggleFavorite,
    navigate,
    notify,
    removeFromContinueWatching,
    loadHiddenNextUp,
    hideNextUpSeries
  } from './state.svelte.js';
  import { startPlayback } from './playback.svelte.js';
  import { itemMeta, progressPercent, remainingText } from './format.js';
  import { profileIdOf } from './session.js';
  import { cn } from './utils.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Switch from './ui/Switch.svelte';
  import MediaCard from './MediaCard.svelte';
  import Row from './Row.svelte';

  let { session } = $props();

  let home = $state({ resume: [], nextUp: [], latest: [], featured: [], counts: null });
  let extraRows = $state([]);
  let hiddenNextUp = $state(new Set());
  let loading = $state(true);
  let error = $state('');
  let loadSeq = 0;
  let heroIndex = $state(0);
  let heroHovered = $state(false);
  let prevBackdrop = $state(null);
  let prevFading = $state(false);
  let lastBackdropUrl = null;
  let fadeTimer = null;
  let customizeOpen = $state(false);

  const sectionCatalogById = Object.fromEntries(HOME_SECTION_CATALOG.map((s) => [s.id, s]));
  const homeSections = $derived(normalizeHomeSections(ui.prefs.homeSections));
  const heroEnabled = $derived(homeSections.find((s) => s.id === 'hero')?.enabled !== false);
  const rowSections = $derived(homeSections.filter((s) => s.id !== 'hero'));
  const enabledRowSections = $derived(rowSections.filter((s) => s.enabled));
  const extraRowsById = $derived(Object.fromEntries(extraRows.map((r) => [r.id, r])));

  function updateHomeSections(next) {
    ui.prefs.homeSections = normalizeHomeSections(next);
    savePrefs();
  }

  function toggleSection(id, enabled) {
    updateHomeSections(
      homeSections.map((s) => (s.id === id ? { ...s, enabled: Boolean(enabled) } : s))
    );
  }

  function moveRowSection(id, delta) {
    const heroEntry = homeSections.find((s) => s.id === 'hero') ?? { id: 'hero', enabled: true };
    const rows = [...rowSections];
    const idx = rows.findIndex((s) => s.id === id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= rows.length) return;
    [rows[idx], rows[nextIdx]] = [rows[nextIdx], rows[idx]];
    updateHomeSections([heroEntry, ...rows]);
  }

  function resetHomeSections() {
    updateHomeSections(defaultHomeSections());
    notify('Home layout reset to defaults', 'info');
  }

  const resumeItems = $derived.by(() => {
    const hydrated = (home.resume ?? []).map(withUserData);
    return sortResumeByNewest(hydrated);
  });

  const nextUpItems = $derived(
    (home.nextUp ?? []).filter((item) => !hiddenNextUp.has(item.SeriesId || item.Id))
  );

  async function handleRemoveContinueWatching(item) {
    const prev = home.resume;
    home = { ...home, resume: (home.resume ?? []).filter((entry) => entry.Id !== item.Id) };
    try {
      await removeFromContinueWatching(session, item);
    } catch {
      home = { ...home, resume: prev };
    }
  }

  function handleRemoveNextUp(item) {
    const key = item.SeriesId || item.Id;
    hiddenNextUp = hideNextUpSeries(profileIdOf(session), key);
    const label = item.SeriesName || item.Name;
    notify(`Removed “${label}” from Next Up`, 'info');
  }

  const heroPool = $derived.by(() => {
    const primary = home.featured?.length ? home.featured : [...(home.latest ?? []), ...resumeItems];
    const seen = new Set();
    const unique = [];
    for (const item of primary) {
      if (!item?.Id || seen.has(item.Id)) continue;
      seen.add(item.Id);
      unique.push(item);
    }
    const withArt = unique.filter(
      (item) => item.BackdropImageTags?.length || item.ParentBackdropImageTags?.length
    );
    return (withArt.length >= 2 ? withArt : unique).slice(0, 6);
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
    hiddenNextUp = loadHiddenNextUp(profileIdOf(s));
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
    }, 15000);
    return () => clearTimeout(id);
  });

  // Smoothly crossfade only when the backdrop URL changes; unmount the old layer
  // once faded so scrolling never composites stacked GPU textures.
  $effect(() => {
    const nextUrl = heroBackdrop;
    if (!nextUrl) return;
    if (lastBackdropUrl && lastBackdropUrl !== nextUrl && !ui.prefs.reduceMotion) {
      prevBackdrop = lastBackdropUrl;
      prevFading = false;
      if (fadeTimer) clearTimeout(fadeTimer);
      const raf = requestAnimationFrame(() => {
        prevFading = true;
      });
      fadeTimer = setTimeout(() => {
        prevBackdrop = null;
        prevFading = false;
        fadeTimer = null;
      }, 1050);
      lastBackdropUrl = nextUrl;
      return () => cancelAnimationFrame(raf);
    }
    lastBackdropUrl = nextUrl;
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
    <div class="relative h-[56svh] max-h-[520px] min-h-[340px] w-full overflow-hidden bg-card sm:h-[62vh] sm:max-h-[680px] sm:min-h-[420px] lg:h-[74vh] lg:max-h-[820px] lg:min-h-[480px]">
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
    {#if heroEnabled && hero}
      <section
        class="relative z-0 isolate h-[56svh] max-h-[520px] min-h-[340px] w-full overflow-hidden bg-card sm:h-[62vh] sm:max-h-[680px] sm:min-h-[420px] lg:h-[74vh] lg:max-h-[820px] lg:min-h-[480px]"
        style="contain: paint;"
        aria-label="Featured title"
        onmouseenter={() => (heroHovered = true)}
        onmouseleave={() => (heroHovered = false)}
      >
        {#if heroBackdrop}
          <img
            src={heroBackdrop}
            alt=""
            decoding="async"
            class="pointer-events-none absolute inset-0 h-full w-full object-cover object-[50%_25%]"
          />
        {/if}
        {#if prevBackdrop}
          <img
            src={prevBackdrop}
            alt=""
            decoding="async"
            class={cn(
              'pointer-events-none absolute inset-0 h-full w-full object-cover object-[50%_25%] transition-opacity duration-1000 ease-in-out',
              prevFading ? 'opacity-0' : 'opacity-100'
            )}
          />
        {/if}

        <div
          class="pointer-events-none absolute inset-0"
          style="background-image: linear-gradient(to right, var(--background) 0%, color-mix(in srgb, var(--background) 62%, transparent) 38%, transparent 72%), linear-gradient(to top, var(--background) 0%, color-mix(in srgb, var(--background) 45%, transparent) 34%, transparent 64%), linear-gradient(to bottom, rgba(0, 0, 0, 0.45) 0%, transparent 20%);"
        ></div>

        <div class="relative z-10 flex h-full max-w-3xl flex-col justify-end px-4 pt-16 pb-10 sm:px-8 sm:pb-12 lg:px-12">
          {#key heroRaw.Id}
            <div class="animate-fade-in">
              <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                <span class="label-silk text-primary">{heroKind}</span>
                {#if heroMeta}
                  <span class="text-foreground/35">·</span>
                  <span class="truncate font-mono text-[11px] text-foreground/75">{heroMeta}</span>
                {/if}
              </div>

              <h1 class="mt-2.5 line-clamp-2 font-display text-3xl leading-[0.92] text-primary [text-shadow:0_2px_14px_rgba(0,0,0,0.55)] sm:mt-3 sm:text-5xl md:text-6xl lg:text-7xl">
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
                  class="h-10 border border-white/15 bg-black/55 px-5 text-foreground hover:bg-white/20"
                  onclick={() => openDetail(heroRaw)}
                >
                  <Icon name="info" class="size-4" />
                  More info
                </Button>
                <button
                  class={cn(
                    'grid size-10 place-items-center rounded-md border border-white/15 bg-black/55 transition-colors outline-none hover:bg-white/15 focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    hero.UserData?.IsFavorite ? 'text-primary' : 'text-foreground'
                  )}
                  onclick={() => toggleFavorite(session, heroRaw)}
                  title={hero.UserData?.IsFavorite ? 'Remove from My List' : 'Add to My List'}
                  aria-label={hero.UserData?.IsFavorite ? 'Remove from My List' : 'Add to My List'}
                >
                  <Icon name={hero.UserData?.IsFavorite ? 'check' : 'plus'} class="size-4" />
                </button>
                <button
                  class="grid size-10 place-items-center rounded-md border border-white/15 bg-black/55 text-foreground transition-colors outline-none hover:bg-white/15 focus-visible:ring-[3px] focus-visible:ring-ring/50"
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
          <div class="absolute right-4 bottom-3 z-10 flex items-center gap-1.5 sm:right-8 sm:bottom-10 lg:right-12">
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

    <div
      class={cn(
        'relative z-10 space-y-7 bg-background px-4 sm:space-y-8 sm:px-8 lg:px-12',
        heroEnabled && hero ? 'pt-4 sm:pt-6' : 'pt-6 sm:pt-10'
      )}
    >
      {#if error}
        <p class="rounded-md border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          {error}
        </p>
      {/if}

      {#each enabledRowSections as section (section.id)}
        {#if section.id === 'continue' && resumeItems.length > 0}
          <Row title="Continue Watching" count={resumeItems.length}>
            {#each resumeItems as item (item.Id)}
              <MediaCard
                {session}
                {item}
                variant="landscape"
                playOnClick
                onremove={handleRemoveContinueWatching}
                removeLabel="Remove from Continue Watching"
              />
            {/each}
          </Row>
        {:else if section.id === 'nextup' && nextUpItems.length > 0}
          <Row title="Next Up" subtitle="New episodes from shows you watch" count={nextUpItems.length}>
            {#each nextUpItems as item (item.Id)}
              <MediaCard
                {session}
                {item}
                variant="landscape"
                playOnClick
                showSeries
                onremove={handleRemoveNextUp}
                removeLabel="Remove from Next Up"
              />
            {/each}
          </Row>
        {:else if section.id === 'latest' && home.latest?.length > 0}
          <Row title="Recently Added" count={home.latest.length}>
            {#each home.latest as item (item.Id)}
              <MediaCard {session} {item} />
            {/each}
          </Row>
        {:else if extraRowsById[section.id]}
          {@const row = extraRowsById[section.id]}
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
        {/if}
      {/each}

      <div class="flex flex-wrap items-center justify-between gap-3 border-t pt-5 text-xs text-muted-foreground">
        <div class="flex flex-wrap items-center gap-x-5 gap-y-1">
          {#if home.counts}
            <span><span class="font-medium text-foreground">{home.counts.MovieCount ?? 0}</span> movies</span>
            <span><span class="font-medium text-foreground">{home.counts.SeriesCount ?? 0}</span> series</span>
            <span><span class="font-medium text-foreground">{home.counts.EpisodeCount ?? 0}</span> episodes</span>
          {/if}
        </div>
        <div class="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            class="text-muted-foreground"
            onclick={() => (customizeOpen = true)}
          >
            <Icon name="settings" class="size-3.5" />
            Customize home
          </Button>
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
      </div>
    </div>
  </div>
{/if}

<Dialog.Root bind:open={customizeOpen}>
  <Dialog.Portal>
    <Dialog.Overlay class="animate-fade-in fixed inset-0 z-50 bg-black/75" />
    <Dialog.Content
      class="fixed inset-0 z-[51] m-auto flex h-fit max-h-[85vh] w-[calc(100%-2rem)] max-w-md flex-col overflow-hidden rounded-lg border border-border bg-background shadow-2xl shadow-black/70 outline-none"
    >
      <div class="flex items-center justify-between border-b px-4 py-3.5">
        <div>
          <Dialog.Title class="text-sm font-semibold">Customize Home</Dialog.Title>
          <Dialog.Description class="mt-0.5 text-xs text-muted-foreground">
            Show, hide, or reorder sections on your home screen.
          </Dialog.Description>
        </div>
        <button
          type="button"
          onclick={() => (customizeOpen = false)}
          class="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Close"
        >
          <Icon name="x" class="size-4" />
        </button>
      </div>

      <div class="divide-y overflow-y-auto px-4">
        {#each [homeSections.find((s) => s.id === 'hero') ?? { id: 'hero', enabled: true }, ...rowSections] as sec, i (sec.id)}
          {@const meta = sectionCatalogById[sec.id]}
          {@const isHero = sec.id === 'hero'}
          {@const rowIdx = i - 1}
          <div class="flex items-center justify-between gap-3 py-3">
            <div class="min-w-0 flex-1">
              <p class="text-sm font-medium">{meta?.label ?? sec.id}</p>
              {#if meta?.description}
                <p class="truncate text-xs text-muted-foreground">{meta.description}</p>
              {/if}
            </div>
            <div class="flex shrink-0 items-center gap-1">
              {#if !isHero}
                <button
                  type="button"
                  onclick={() => moveRowSection(sec.id, -1)}
                  disabled={rowIdx <= 0}
                  title="Move up"
                  aria-label="Move {meta?.label} up"
                  class="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
                >
                  <Icon name="chevron-up" class="size-4" />
                </button>
                <button
                  type="button"
                  onclick={() => moveRowSection(sec.id, 1)}
                  disabled={rowIdx >= rowSections.length - 1}
                  title="Move down"
                  aria-label="Move {meta?.label} down"
                  class="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30"
                >
                  <Icon name="chevron-down" class="size-4" />
                </button>
              {/if}
              <Switch
                checked={sec.enabled}
                onchange={(checked) => toggleSection(sec.id, checked)}
                aria-label="Toggle {meta?.label}"
              />
            </div>
          </div>
        {/each}
      </div>

      <div class="flex items-center justify-between border-t bg-card/50 px-4 py-3">
        <Button variant="ghost" size="sm" class="text-muted-foreground" onclick={resetHomeSections}>
          <Icon name="rotate-ccw" class="size-3.5" />
          Reset defaults
        </Button>
        <Button size="sm" onclick={() => (customizeOpen = false)}>Done</Button>
      </div>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
