<script>
  import { Popover } from 'bits-ui';
  import Icon from '../Icon.svelte';
  import Select from '../ui/Select.svelte';

  let {
    genres = [],
    selectedGenres = [],
    matchMode = 'all',
    minRating = '0',
    eraFilter = 'any',
    sortBy = 'popular',
    onToggleGenre,
    onClearGenres,
    onMatchModeChange,
    onRatingChange,
    onEraChange,
    onSortChange,
    onClearAll
  } = $props();

  let open = $state(false);

  const RATING_OPTIONS = [
    { value: '0', label: 'Any rating' },
    { value: '6', label: 'Rating 6.0+' },
    { value: '7', label: 'Rating 7.0+' },
    { value: '7.5', label: 'Rating 7.5+' },
    { value: '8', label: 'Rating 8.0+' }
  ];

  const ERA_OPTIONS = [
    { value: 'any', label: 'Any year' },
    { value: '2025+', label: '2025+' },
    { value: '2020s', label: '2020s' },
    { value: '2010s', label: '2010s' },
    { value: '2000s', label: '2000s' },
    { value: 'classic', label: 'Before 2000' }
  ];

  const SORT_OPTIONS = [
    { value: 'popular', label: 'Popular' },
    { value: 'rating', label: 'Top Rated' },
    { value: 'newest', label: 'Newest' }
  ];

  const hasActiveFilters = $derived(
    selectedGenres.length > 0 ||
      Number(minRating) > 0 ||
      eraFilter !== 'any' ||
      sortBy !== 'popular'
  );

  const sortedGenres = $derived(
    [...genres].sort((a, b) => a.localeCompare(b))
  );

  const genreTriggerLabel = $derived.by(() => {
    if (selectedGenres.length === 0) return 'All genres';
    if (selectedGenres.length === 1) return selectedGenres[0];
    if (selectedGenres.length === 2) return `${selectedGenres[0]}, ${selectedGenres[1]}`;
    return `${selectedGenres[0]} +${selectedGenres.length - 1}`;
  });
</script>

<div class="flex flex-wrap items-center gap-2">
  <!-- Genres floating popover -->
  <Popover.Root bind:open>
    <Popover.Trigger
      class="inline-flex h-8 min-w-[8.5rem] items-center justify-between gap-2 rounded-md border px-2.5 text-xs font-semibold transition-colors outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 {selectedGenres.length > 0
        ? 'border-primary/70 bg-primary/10 text-foreground hover:bg-primary/15'
        : 'border-input bg-card text-foreground hover:bg-accent/50'}"
    >
      <span class="truncate">{genreTriggerLabel}</span>
      <Icon
        name="chevron-down"
        class="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 {open ? 'rotate-180' : ''}"
      />
    </Popover.Trigger>

    <Popover.Portal>
      <Popover.Content
        align="start"
        sideOffset={6}
        class="z-[95] w-56 origin-[var(--bits-popover-content-transform-origin)] rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-lg shadow-black/50 outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
      >
        <div class="mb-1.5 flex items-center justify-between gap-2 border-b border-border/70 px-1.5 pb-1.5">
          <span class="text-[11px] font-semibold text-muted-foreground">
            {selectedGenres.length > 0 ? `${selectedGenres.length} selected` : 'Genres (A–Z)'}
          </span>

          <div class="flex items-center gap-2">
            {#if selectedGenres.length > 1}
              <div class="inline-flex rounded-sm border border-border bg-background p-0.5 text-[10px]">
                <button
                  type="button"
                  onclick={() => onMatchModeChange?.('all')}
                  class="rounded-xs px-1.5 py-0.5 font-semibold transition-colors {matchMode === 'all'
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground'}"
                >
                  All
                </button>
                <button
                  type="button"
                  onclick={() => onMatchModeChange?.('any')}
                  class="rounded-xs px-1.5 py-0.5 font-semibold transition-colors {matchMode === 'any'
                    ? 'bg-secondary text-foreground'
                    : 'text-muted-foreground hover:text-foreground'}"
                >
                  Any
                </button>
              </div>
            {/if}

            {#if selectedGenres.length > 0}
              <button
                type="button"
                onclick={() => onClearGenres?.()}
                class="text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                Clear
              </button>
            {/if}
          </div>
        </div>

        <div class="flex max-h-72 flex-col gap-0.5 overflow-y-auto pr-0.5">
          {#each sortedGenres as g (g)}
            {@const active = selectedGenres.includes(g)}
            <button
              type="button"
              onclick={() => onToggleGenre?.(g)}
              aria-pressed={active}
              class="flex h-8 w-full shrink-0 items-center justify-between gap-2 rounded-sm px-2 text-left text-xs transition-colors {active
                ? 'bg-primary font-semibold text-primary-foreground'
                : 'font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground'}"
            >
              <span class="truncate">{g}</span>
              {#if active}
                <Icon name="check" class="size-3.5 shrink-0" strokeWidth={2.4} />
              {/if}
            </button>
          {/each}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>

  <!-- Rating -->
  <Select
    value={minRating}
    options={RATING_OPTIONS}
    onValueChange={(next) => onRatingChange?.(next)}
    aria-label="Minimum rating"
    class="min-w-[7.25rem]"
  />

  <!-- Year / Era -->
  <Select
    value={eraFilter}
    options={ERA_OPTIONS}
    onValueChange={(next) => onEraChange?.(next)}
    aria-label="Release year"
    class="min-w-[6.75rem]"
  />

  <!-- Sort -->
  <Select
    value={sortBy}
    options={SORT_OPTIONS}
    onValueChange={(next) => onSortChange?.(next)}
    aria-label="Sort by"
    class="min-w-[6.75rem]"
  />

  {#if hasActiveFilters}
    <button
      type="button"
      onclick={() => onClearAll?.()}
      class="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <Icon name="x" class="size-3.5" />
      <span>Reset</span>
    </button>
  {/if}
</div>
