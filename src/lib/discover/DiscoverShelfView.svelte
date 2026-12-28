<script>
  import Icon from '../Icon.svelte';
  import Button from '../ui/Button.svelte';
  import MediaCard from './MediaCard.svelte';

  let {
    shelf,
    items = [],
    loadingMore = false,
    hasMore = true,
    onclose,
    onloadmore,
    onselect
  } = $props();

  let sentinelEl = $state(null);

  $effect(() => {
    const el = sentinelEl;
    const active = Boolean(shelf && hasMore);
    if (!el || !active || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          onloadmore?.();
        }
      },
      { rootMargin: '320px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  });
</script>

<section class="space-y-4">
  <div class="flex items-center justify-between gap-3">
    <div class="flex items-center gap-2.5">
      <Button size="sm" variant="outline" onclick={() => onclose?.()}>
        <Icon name="arrow-left" class="size-3.5" />
        Back
      </Button>
      <div class="flex items-center gap-2">
        <h2 class="text-base font-bold tracking-tight">{shelf.title}</h2>
        <span class="text-xs text-muted-foreground tabular-nums">({items.length})</span>
      </div>
    </div>
  </div>

  <div class="grid grid-cols-3 gap-2.5 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10">
    {#each items as media (`open:${media.id}`)}
      <MediaCard {media} showWantedToggle {onselect} />
    {/each}
  </div>

  <div bind:this={sentinelEl} class="flex items-center justify-center py-4">
    {#if loadingMore}
      <div class="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon name="loader" class="size-4 animate-spin text-primary" />
        Loading more…
      </div>
    {:else if hasMore}
      <Button size="sm" variant="outline" onclick={() => onloadmore?.()}>
        Load more
      </Button>
    {:else}
      <p class="text-xs text-muted-foreground">End of catalog</p>
    {/if}
  </div>
</section>
