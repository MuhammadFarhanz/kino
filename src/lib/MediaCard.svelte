<script>
  import { imageUrl, thumbUrl } from './api.js';
  import { withUserData, openDetail, toggleFavorite, togglePlayed } from './state.svelte.js';
  import { startPlayback } from './playback.svelte.js';
  import { episodeCode, formatRuntime, progressPercent, remainingText } from './format.js';
  import { cn } from './utils.js';
  import { hasCoarsePointer } from './tauri.js';
  import Icon from './Icon.svelte';

  let {
    session,
    item: rawItem,
    variant = 'poster',
    showSeries = false,
    fluid = false,
    playOnClick = false,
    onremove = null,
    removeLabel = 'Remove'
  } = $props();

  let hovered = $state(false);
  let hoverTimer = null;
  const isTouchDevice = hasCoarsePointer();

  function canHover() {
    if (isTouchDevice) return false;
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  }

  function onCardEnter() {
    if (!canHover()) return;
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      hovered = true;
    }, 75);
  }

  function onCardMouseLeave() {
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    hovered = false;
  }

  const item = $derived(withUserData(rawItem));
  const poster = $derived(imageUrl(session, rawItem, 260, 390));
  const landscape = $derived(thumbUrl(session, rawItem, 440));
  const isContainer = $derived(
    rawItem.Type === 'Series' || rawItem.Type === 'Season' || rawItem.Type === 'BoxSet'
  );
  const pct = $derived(progressPercent(item));
  const played = $derived(Boolean(item.UserData?.Played));
  const favorite = $derived(Boolean(item.UserData?.IsFavorite));

  const heading = $derived(
    rawItem.Type === 'Episode' && rawItem.SeriesName ? rawItem.SeriesName : rawItem.Name
  );
  const posterSub = $derived.by(() => {
    if (rawItem.Type === 'Episode') {
      return showSeries && rawItem.SeriesName
        ? `${rawItem.SeriesName} · ${episodeCode(rawItem)}`
        : episodeCode(rawItem);
    }
    return rawItem.ProductionYear ? String(rawItem.ProductionYear) : '';
  });
  const landscapeSub = $derived.by(() => {
    const bits = [];
    if (rawItem.Type === 'Episode') {
      bits.push(episodeCode(rawItem));
      const rem = remainingText(item);
      const rt = formatRuntime(rawItem.RunTimeTicks);
      if (rem) bits.push(rem);
      else if (rt) bits.push(rt);
      if (!showSeries && rawItem.Name) bits.push(rawItem.Name);
      return bits.filter(Boolean).join(' · ');
    }
    if (rawItem.ProductionYear) bits.push(String(rawItem.ProductionYear));
    const rem = remainingText(item);
    if (rem) bits.push(rem);
    else {
      const rt = formatRuntime(rawItem.RunTimeTicks);
      if (rt) bits.push(rt);
    }
    return bits.join(' · ');
  });

  function keyActivate(event, action) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      action();
    }
  }

  function open() {
    openDetail(rawItem);
  }

  function play(event) {
    event?.stopPropagation();
    if (isContainer) {
      openDetail(rawItem);
      return;
    }
    startPlayback(session, rawItem);
  }

  function fav(event) {
    event.stopPropagation();
    toggleFavorite(session, rawItem);
  }

  function watched(event) {
    event.stopPropagation();
    togglePlayed(session, rawItem);
  }

  function info(event) {
    event.stopPropagation();
    openDetail(rawItem);
  }

  function remove(event) {
    event.stopPropagation();
    onremove?.(rawItem);
  }

  function onCardLeave(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) {
      hovered = false;
    }
  }

  const pillBtn =
    'grid size-7 place-items-center rounded-full text-white/85 transition-colors outline-none hover:bg-white/15 hover:text-white focus-visible:ring-2 focus-visible:ring-ring';
</script>

{#if variant === 'poster'}
  <div
    class={cn(
      'group/card relative shrink-0',
      fluid ? 'grid-card-contain w-full' : 'card-contain w-[124px] sm:w-[148px] md:w-[156px] lg:w-[168px]'
    )}
    onmouseenter={onCardEnter}
    onmouseleave={onCardMouseLeave}
    onfocusin={() => {
      if (canHover()) hovered = true;
    }}
    onfocusout={onCardLeave}
  >
    <div
      role="button"
      tabindex="0"
      class="relative w-full cursor-pointer overflow-hidden rounded-md border border-border bg-muted transition-colors duration-150 outline-none hover:border-primary/80 focus-visible:ring-2 focus-visible:ring-ring"
      onclick={open}
      onkeydown={(event) => keyActivate(event, open)}
      title={rawItem.Name}
    >
      <div class="relative aspect-[2/3] w-full">
        {#if poster}
          <img
            src={poster}
            alt=""
            loading="lazy"
            decoding="async"
            class="block h-full w-full object-cover"
          />
        {:else}
          <div class="grid h-full w-full place-items-center bg-secondary">
            <Icon name="film" class="size-9 text-muted-foreground/50" />
          </div>
        {/if}

        {#if hovered}
          <div
            class="animate-fade-in absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-black/25"
          ></div>

          <button
            class="animate-fade-in absolute top-1/2 left-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-black/60 transition-transform duration-150 outline-none hover:scale-105 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring"
            onclick={play}
            title={isContainer ? 'Open' : 'Play'}
            aria-label={isContainer ? 'Open' : 'Play'}
          >
            <Icon name={isContainer ? 'chevron-right' : 'play'} class="size-4" />
          </button>

          <div
            class="animate-fade-in absolute bottom-2.5 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-white/15 bg-black/75 p-1 shadow-md shadow-black/50 backdrop-blur-md"
          >
            <button
              class={cn(pillBtn, favorite && 'text-primary hover:text-primary')}
              onclick={fav}
              title={favorite ? 'Remove from My List' : 'Add to My List'}
              aria-label={favorite ? 'Remove from My List' : 'Add to My List'}
            >
              <Icon name={favorite ? 'check' : 'plus'} class="size-3.5" />
            </button>
            {#if rawItem.Type !== 'Episode'}
              <button
                class={cn(pillBtn, played && 'text-primary hover:text-primary')}
                onclick={watched}
                title={played ? 'Mark as unwatched' : 'Mark as watched'}
                aria-label={played ? 'Mark as unwatched' : 'Mark as watched'}
              >
                <Icon name={played ? 'eye-off' : 'eye'} class="size-3.5" />
              </button>
            {/if}
          </div>
        {/if}

        {#if favorite}
          <span
            class="absolute top-1.5 left-1.5 grid size-6 place-items-center rounded-sm border border-white/15 bg-black/80 text-primary backdrop-blur-sm"
            title="In My List"
          >
            <Icon name="watchlist" class="size-3.5" />
          </span>
        {/if}

        {#if played && rawItem.Type !== 'Episode'}
          <span
            class="absolute top-1.5 right-1.5 grid size-6 place-items-center rounded-sm bg-background/90 text-primary"
            title="Watched"
          >
            <Icon name="check" class="size-3.5" strokeWidth={2.4} />
          </span>
        {/if}

        {#if pct > 0}
          <div class="absolute inset-x-0 bottom-0 h-1 bg-white/25">
            <div class="h-full bg-primary" style="width: {pct}%"></div>
          </div>
        {/if}
      </div>
    </div>

    <div class="mt-2 min-h-[2.25rem]">
      <p class="line-clamp-1 text-[13px] leading-snug font-medium" title={rawItem.Name}>
        {heading}
      </p>
      {#if posterSub}
        <p class="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{posterSub}</p>
      {/if}
    </div>
  </div>
{:else}
  <div
    class={cn(
      'group/card relative shrink-0',
      fluid ? 'grid-card-contain w-full' : 'card-contain w-[228px] sm:w-[272px] lg:w-[316px]'
    )}
    onmouseenter={onCardEnter}
    onmouseleave={onCardMouseLeave}
    onfocusin={() => {
      if (canHover()) hovered = true;
    }}
    onfocusout={onCardLeave}
  >
    <div
      role="button"
      tabindex="0"
      class="relative w-full cursor-pointer overflow-hidden rounded-md border border-border bg-muted transition-colors duration-150 outline-none hover:border-primary/80 focus-visible:ring-2 focus-visible:ring-ring"
      onclick={() =>
        playOnClick && !isContainer ? startPlayback(session, rawItem) : openDetail(rawItem)}
      onkeydown={(event) =>
        keyActivate(event, () =>
          playOnClick && !isContainer ? startPlayback(session, rawItem) : openDetail(rawItem)
        )}
      title={rawItem.Name}
    >
      <div class="relative aspect-video w-full">
        {#if landscape}
          <img
            src={landscape}
            alt=""
            loading="lazy"
            decoding="async"
            class="block h-full w-full object-cover"
          />
        {:else}
          <div class="grid h-full w-full place-items-center bg-secondary">
            <Icon name="film" class="size-8 text-muted-foreground/50" />
          </div>
        {/if}

        <div class="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/15"></div>

        {#if hovered}
          <span
            class="animate-fade-in pointer-events-none absolute top-1/2 left-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-black/60"
          >
            <Icon name="play" class="size-4" />
          </span>

          <div
            class="animate-fade-in absolute top-2 right-2 flex items-center gap-0.5 rounded-full border border-white/15 bg-black/75 p-1 shadow-md shadow-black/50 backdrop-blur-md"
          >
            <button
              class={cn(pillBtn, favorite && 'text-primary hover:text-primary')}
              onclick={fav}
              title={favorite ? 'Remove from My List' : 'Add to My List'}
              aria-label={favorite ? 'Remove from My List' : 'Add to My List'}
            >
              <Icon name={favorite ? 'check' : 'plus'} class="size-3.5" />
            </button>
            <button
              class={pillBtn}
              onclick={info}
              title="More info"
              aria-label="More info"
            >
              <Icon name="info" class="size-3.5" />
            </button>
            {#if onremove}
              <button
                class="grid size-7 place-items-center rounded-full text-white/85 transition-colors outline-none hover:bg-destructive hover:text-destructive-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onclick={remove}
                title={removeLabel}
                aria-label={removeLabel}
              >
                <Icon name="x" class="size-3.5" />
              </button>
            {/if}
          </div>
        {:else if isTouchDevice && (playOnClick || onremove)}
          <div
            class="absolute top-1.5 right-1.5 flex items-center gap-1 rounded-full border border-white/15 bg-black/70 p-0.5 backdrop-blur-sm"
          >
            {#if playOnClick}
              <button
                class="grid size-7 place-items-center rounded-full text-white/90 active:bg-white/20"
                onclick={info}
                title="More info"
                aria-label="More info"
              >
                <Icon name="info" class="size-3.5" />
              </button>
            {/if}
            {#if onremove}
              <button
                class="grid size-7 place-items-center rounded-full text-white/90 active:bg-destructive"
                onclick={remove}
                title={removeLabel}
                aria-label={removeLabel}
              >
                <Icon name="x" class="size-3.5" />
              </button>
            {/if}
          </div>
        {/if}

        {#if played && rawItem.Type !== 'Episode'}
          <span
            class="absolute top-2 left-2 grid size-6 place-items-center rounded-sm bg-background/90 text-primary"
            title="Watched"
          >
            <Icon name="check" class="size-3.5" strokeWidth={2.4} />
          </span>
        {/if}

        {#if remainingText(item)}
          <span
            class="absolute bottom-2.5 left-2.5 rounded-sm border border-foreground/15 bg-background/90 px-1.5 py-0.5 font-mono text-[10px] font-medium"
          >
            {remainingText(item)}
          </span>
        {/if}

        {#if pct > 0}
          <div class="absolute inset-x-0 bottom-0 h-1 bg-white/25">
            <div class="h-full bg-primary" style="width: {pct}%"></div>
          </div>
        {/if}
      </div>
    </div>

    <div class="mt-2 min-h-[2.25rem]">
      <p class="line-clamp-1 text-[13px] leading-snug font-medium">{heading}</p>
      {#if landscapeSub}
        <p class="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{landscapeSub}</p>
      {/if}
    </div>
  </div>
{/if}
