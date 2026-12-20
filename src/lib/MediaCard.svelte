<script>
  import { imageUrl, thumbUrl } from './api.js';
  import { withUserData, openDetail, toggleFavorite, togglePlayed } from './state.svelte.js';
  import { startPlayback } from './playback.svelte.js';
  import { episodeCode, formatRuntime, progressPercent, remainingText } from './format.js';
  import { cn } from './utils.js';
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

  function onCardEnter() {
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

  const circleBtn =
    'grid size-8 place-items-center rounded-md transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50';
</script>

{#if variant === 'poster'}
  <div
    class={cn(
      'group/card relative shrink-0',
      fluid ? 'grid-card-contain w-full' : 'card-contain w-[142px] sm:w-[156px] lg:w-[168px]'
    )}
    onmouseenter={onCardEnter}
    onmouseleave={onCardMouseLeave}
    onfocusin={() => (hovered = true)}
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
            class="animate-fade-in absolute inset-0 bg-gradient-to-t from-black/80 via-black/5 to-black/20"
          ></div>

          <div
            class="animate-fade-in absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 p-2.5"
          >
            <button
              class="{circleBtn} size-9 bg-primary text-primary-foreground hover:bg-primary/90"
              onclick={play}
              title={isContainer ? 'Open' : 'Play'}
              aria-label={isContainer ? 'Open' : 'Play'}
            >
              <Icon name={isContainer ? 'chevron-right' : 'play'} class="size-4" />
            </button>
            <button
              class="{circleBtn} bg-secondary/95 text-secondary-foreground hover:bg-secondary"
              onclick={fav}
              title={favorite ? 'Remove from My List' : 'Add to My List'}
              aria-label={favorite ? 'Remove from My List' : 'Add to My List'}
            >
              <Icon name={favorite ? 'bookmark-check' : 'bookmark'} class="size-4" />
            </button>
            {#if rawItem.Type !== 'Episode'}
              <button
                class="{circleBtn} bg-secondary/95 text-secondary-foreground hover:bg-secondary"
                onclick={watched}
                title={played ? 'Mark as unwatched' : 'Mark as watched'}
                aria-label={played ? 'Mark as unwatched' : 'Mark as watched'}
              >
                <Icon name={played ? 'rotate-ccw' : 'check'} class="size-4" />
              </button>
            {/if}
          </div>
        {/if}

        {#if favorite}
          <span
            class="absolute top-1.5 left-1.5 grid size-6 place-items-center rounded-sm border bg-background/90"
            title="In My List"
          >
            <Icon name="bookmark" class="size-3.5" />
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
      fluid ? 'grid-card-contain w-full' : 'card-contain w-[252px] sm:w-[288px] lg:w-[316px]'
    )}
    onmouseenter={onCardEnter}
    onmouseleave={onCardMouseLeave}
    onfocusin={() => (hovered = true)}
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
            class="paper-disc animate-fade-in pointer-events-none absolute top-1/2 left-1/2 grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full"
          >
            <Icon name="play" class="size-[18px]" />
          </span>

          <div class="animate-fade-in absolute top-2 right-2 flex items-center gap-1.5">
            <button
              class="{circleBtn} bg-background/90 text-foreground hover:bg-background"
              onclick={fav}
              title={favorite ? 'Remove from My List' : 'Add to My List'}
              aria-label={favorite ? 'Remove from My List' : 'Add to My List'}
            >
              <Icon name={favorite ? 'bookmark-check' : 'bookmark'} class="size-4" />
            </button>
            <button
              class="{circleBtn} bg-background/90 text-foreground hover:bg-background"
              onclick={info}
              title="More info"
              aria-label="More info"
            >
              <Icon name="info" class="size-4" />
            </button>
            {#if onremove}
              <button
                class="{circleBtn} bg-background/90 text-foreground hover:bg-destructive hover:text-destructive-foreground"
                onclick={remove}
                title={removeLabel}
                aria-label={removeLabel}
              >
                <Icon name="x" class="size-4" />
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
