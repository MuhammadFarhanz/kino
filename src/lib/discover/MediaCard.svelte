<script>
  import { isWanted, matchInLibrary, toggleWanted } from '../arr/store.svelte.js';
  import Icon from '../Icon.svelte';
  import Badge from '../ui/Badge.svelte';
  import PosterArt from '../PosterArt.svelte';

  let {
    media,
    showTypeBadge = false,
    showWantedToggle = false,
    onselect
  } = $props();

  const inLib = $derived(Boolean(matchInLibrary(media)));
  const monitored = $derived(isWanted(media?.id));
</script>

<div
  class="group relative flex flex-col overflow-hidden rounded-md border border-border/70 bg-card transition-all hover:-translate-y-0.5 hover:border-primary/50"
>
  <button
    type="button"
    onclick={() => onselect?.(media)}
    class="flex flex-1 flex-col text-left"
  >
    <div class="relative aspect-[2/3] w-full overflow-hidden bg-secondary">
      <PosterArt
        src={media.poster}
        title={media.title}
        year={media.year}
        type={media.type}
        isAnime={media.isAnime}
        class="transition-transform duration-300 group-hover:scale-105"
      />
      <div class="absolute top-1 left-1 flex flex-wrap gap-1">
        {#if inLib}
          <Badge class="border border-white/15 bg-black/80 px-1.5 py-0 text-[9px] text-white/95 backdrop-blur-sm">
            <span class="mr-1 inline-block size-1.5 rounded-full bg-success"></span>Library
          </Badge>
        {:else if monitored}
          <Badge class="bg-primary/90 px-1 py-0 text-[9px] text-primary-foreground">Wanted</Badge>
        {/if}
      </div>
      {#if showTypeBadge}
        <Badge
          variant="secondary"
          class="absolute right-1 bottom-1 bg-black/75 px-1 py-0 text-[9px] text-white backdrop-blur-sm"
        >
          {media.isAnime ? 'Anime' : media.type === 'series' ? 'TV' : 'Movie'}
        </Badge>
      {/if}
    </div>
    <div class="p-1.5">
      <p class="truncate text-[11px] font-semibold text-foreground">{media.title}</p>
      <p class="mt-0.5 text-[10px] text-muted-foreground">
        {media.year || '—'}{media.rating ? ` · ★ ${media.rating}` : ''}
      </p>
    </div>
  </button>

  {#if showWantedToggle}
    <button
      type="button"
      onclick={(e) => {
        e.stopPropagation();
        toggleWanted(media);
      }}
      title={monitored ? 'Remove from Wanted' : 'Monitor / Add to Wanted'}
      aria-label={monitored ? 'Remove from Wanted' : 'Add to Wanted'}
      class="absolute top-1 right-1 grid size-7 place-items-center rounded border border-white/15 bg-black/75 text-white opacity-90 backdrop-blur-sm transition-opacity hover:bg-primary hover:text-primary-foreground sm:size-6 sm:opacity-0 sm:group-hover:opacity-100 {monitored
        ? 'sm:opacity-100'
        : ''}"
    >
      <Icon name={monitored ? 'check' : 'radar'} class="size-3" />
    </button>
  {/if}
</div>
