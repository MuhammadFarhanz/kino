<script>
  import { isWanted, matchInLibrary, toggleWanted } from '../arr/store.svelte.js';
  import Icon from '../Icon.svelte';
  import Button from '../ui/Button.svelte';
  import Badge from '../ui/Badge.svelte';
  import PosterArt from '../PosterArt.svelte';

  let {
    item,
    grabbing = false,
    canShuffle = false,
    ongrab,
    onselect,
    onshuffle
  } = $props();

  const inLib = $derived(Boolean(matchInLibrary(item)));
  const wanted = $derived(isWanted(item?.id));
</script>

{#if item}
  <section class="relative overflow-hidden rounded-lg border border-border/80 bg-card">
    <div class="absolute inset-0 opacity-40">
      <PosterArt
        src={item.backdrop || item.poster}
        title={item.title}
        year={item.year}
        type={item.type}
        isAnime={item.isAnime}
        variant="backdrop"
      />
    </div>
    <div
      class="absolute inset-0 bg-gradient-to-r from-background via-background/85 to-background/30"
    ></div>

    <div class="relative z-10 flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex min-w-0 flex-1 items-center gap-3">
        <div class="relative hidden h-20 w-14 shrink-0 overflow-hidden rounded border border-border/60 shadow sm:block">
          <PosterArt
            src={item.poster}
            title={item.title}
            year={item.year}
            type={item.type}
            isAnime={item.isAnime}
          />
        </div>
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <Badge variant="default" class="px-1.5 py-0 text-[9px]">Spotlight</Badge>
            <Badge variant="secondary" class="px-1.5 py-0 text-[9px]">
              {item.isAnime ? 'Anime' : item.type === 'series' ? 'TV Series' : 'Movie'}
            </Badge>
            {#if item.year}
              <span class="text-[11px] text-muted-foreground">{item.year}</span>
            {/if}
            {#if item.rating}
              <span class="inline-flex items-center gap-0.5 text-[11px] font-semibold text-warning">
                <Icon name="star" class="size-2.5" />
                {item.rating}
              </span>
            {/if}
            {#if inLib}
              <Badge class="border border-success/25 bg-success/10 px-1.5 py-0 text-[9px] text-success">In Library</Badge>
            {/if}
          </div>

          <h2 class="truncate text-base font-bold tracking-tight sm:text-lg">
            {item.title}
          </h2>

          {#if item.overview}
            <p class="line-clamp-1 max-w-2xl text-xs text-muted-foreground">
              {item.overview}
            </p>
          {/if}
        </div>
      </div>

      <div class="flex shrink-0 flex-wrap items-center gap-1.5">
        <Button size="sm" disabled={grabbing} onclick={() => ongrab?.()}>
          {#if grabbing}
            <Icon name="loader" class="size-3.5 animate-spin" />
          {/if}
          {item.type === 'series' && !item.isAnime
            ? 'Episodes'
            : grabbing
              ? 'Grabbing…'
              : 'Auto-Grab'}
        </Button>
        <Button size="sm" variant="outline" onclick={() => onselect?.(item)}>
          Releases
        </Button>
        <Button
          size="icon-sm"
          variant={wanted ? 'secondary' : 'outline'}
          title={wanted ? 'Monitored' : 'Monitor / Wanted'}
          onclick={() => toggleWanted(item)}
        >
          <Icon name={wanted ? 'check' : 'radar'} class="size-3.5" />
        </Button>
        {#if canShuffle}
          <Button
            size="icon-sm"
            variant="ghost"
            title="Next spotlight pick"
            onclick={() => onshuffle?.()}
          >
            <Icon name="shuffle" class="size-3.5" />
          </Button>
        {/if}
      </div>
    </div>
  </section>
{/if}
