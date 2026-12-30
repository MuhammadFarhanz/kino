<script>
  import { ui, navigate, requestSearchFocus } from './state.svelte.js';
  import { arr } from './arr/store.svelte.js';
  import { cn } from './utils.js';
  import Icon from './Icon.svelte';

  const activeDownloads = $derived(arr.torrents.filter((t) => t.isDownloading).length);

  const items = [
    { key: 'home', label: 'Home', icon: 'house', route: { name: 'home' } },
    { key: 'library', label: 'Libraries', icon: 'layers', drawer: true },
    { key: 'discover', label: 'Discover', icon: 'compass', route: { name: 'discover' } },
    { key: 'search', label: 'Search', icon: 'search', route: { name: 'search', q: '' } },
    { key: 'mylist', label: 'My List', icon: 'watchlist', route: { name: 'mylist' } }
  ];

  function isActive(item) {
    if (item.drawer) return ui.route.name === 'library' || ui.sidebarOpen;
    return ui.route.name === item.route?.name;
  }

  function handleTap(item) {
    if (item.drawer) {
      ui.sidebarOpen = !ui.sidebarOpen;
      return;
    }
    ui.sidebarOpen = false;
    navigate({ ...item.route }, { reset: true });
    if (item.key === 'search') {
      setTimeout(requestSearchFocus, 50);
    }
  }
</script>

<nav
  class="z-20 shrink-0 border-t border-border/80 bg-background/95 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] backdrop-blur-md md:hidden"
  aria-label="Mobile navigation"
>
  <div class="grid grid-cols-5 px-[max(0.25rem,env(safe-area-inset-left))]">
    {#each items as item (item.key)}
      {@const active = isActive(item)}
      <button
        type="button"
        onclick={() => handleTap(item)}
        aria-current={active && !item.drawer ? 'page' : undefined}
        class={cn(
          'relative flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1 text-[10px] font-medium transition-colors outline-none active:scale-95',
          active ? 'text-primary' : 'text-muted-foreground'
        )}
      >
        <span class="relative">
          <Icon name={item.icon} class="size-5" />
          {#if item.key === 'discover' && activeDownloads > 0}
            <span
              class="absolute -top-1 -right-2 grid min-w-4 place-items-center rounded-full bg-primary px-1 font-mono text-[9px] font-semibold leading-tight text-primary-foreground tabular-nums"
            >
              {activeDownloads}
            </span>
          {/if}
        </span>
        <span class="max-w-full truncate leading-none">{item.label}</span>
      </button>
    {/each}
  </div>
</nav>
