<script>
  import { DropdownMenu } from 'bits-ui';
  import { library, ui, navigate, back, savePrefs, notify } from './state.svelte.js';
  import { THEMES, themeById } from './themes.js';
  import { hostOf } from './format.js';
  import { profileIdOf, serverTypeLabel } from './session.js';
  import { cn } from './utils.js';
  import { arr } from './arr/store.svelte.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';

  let {
    session,
    profiles = [],
    onlogout,
    onswitchprofile = null,
    onopenprofiles = null,
    overlay = false,
    mobileOnly = false
  } = $props();

  let input = $state(null);
  let searchOpen = $state(false);
  let draft = $state('');
  let searchTimer = null;
  let refreshing = $state(false);
  let themeMenuOpen = $state(false);
  let userMenuOpen = $state(false);
  let moreLibsOpen = $state(false);

  const isNavbar = $derived((ui.prefs.navLayout ?? 'sidebar') === 'navbar');
  const routeQ = $derived(ui.route.name === 'search' ? (ui.route.q ?? '') : '');
  const onSearchRoute = $derived(ui.route.name === 'search');
  const searchExpanded = $derived(searchOpen || onSearchRoute || draft.length > 0);
  const currentTheme = $derived(themeById(ui.prefs.theme));
  const initial = $derived((session?.userName ?? '?').slice(0, 1).toUpperCase());

  const MAX_NAV_LIBS = 4;
  const visibleLibs = $derived(library.views.slice(0, MAX_NAV_LIBS));
  const overflowLibs = $derived(library.views.slice(MAX_NAV_LIBS));
  const overflowActive = $derived(
    ui.route.name === 'library' && overflowLibs.some((v) => v.Id === ui.route.id)
  );

  function iconFor(type) {
    if (type === 'movies') return 'film';
    if (type === 'tvshows') return 'tv';
    if (type === 'boxsets') return 'layers';
    if (type === 'music') return 'audio';
    return 'folder';
  }

  function openView(view) {
    moreLibsOpen = false;
    navigate(
      {
        name: 'library',
        id: view.Id,
        title: view.Name,
        collectionType: view.CollectionType
      },
      { reset: true }
    );
  }

  const activeDownloads = $derived(arr.torrents.filter((t) => t.isDownloading).length);

  const routeMeta = $derived.by(() => {
    if (ui.route.name === 'library') {
      return {
        title: ui.route.title ?? 'Library',
        icon: iconFor(ui.route.collectionType)
      };
    }
    if (ui.route.name === 'mylist') return { title: 'My List', icon: 'watchlist' };
    if (ui.route.name === 'discover') return { title: 'Discover', icon: 'compass' };
    if (ui.route.name === 'settings') return { title: 'Settings', icon: 'settings' };
    if (ui.route.name === 'person') return { title: ui.route.personName ?? 'Person', icon: 'user' };
    if (ui.route.name === 'search') return { title: 'Search', icon: 'search' };
    return { title: 'Home', icon: 'house' };
  });

  $effect(() => {
    if (onSearchRoute) {
      draft = routeQ;
    } else if (!searchOpen) {
      draft = '';
    }
  });

  $effect(() => {
    return () => {
      if (searchTimer) clearTimeout(searchTimer);
    };
  });

  let lastFocusSearchTick = ui.focusSearchTick;
  $effect(() => {
    const tick = ui.focusSearchTick;
    if (tick === lastFocusSearchTick) return;
    lastFocusSearchTick = tick;
    if (input && input.offsetParent !== null) {
      searchOpen = true;
      input.focus();
      input.select();
    }
  });

  function commitSearch(value) {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    const trimmed = value.trim();
    if (ui.route.name === 'search') {
      ui.route = { ...ui.route, q: value };
    } else if (trimmed) {
      navigate({ name: 'search', q: trimmed });
    }
  }

  function onSearchInput(event) {
    const value = event.currentTarget.value;
    draft = value;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (ui.route.name === 'search') {
      ui.route = { ...ui.route, q: value };
      return;
    }
    if (value.trim()) {
      searchTimer = setTimeout(() => {
        searchTimer = null;
        if (ui.route.name !== 'search' && draft.trim()) {
          navigate({ name: 'search', q: draft.trim() });
        }
      }, 500);
    }
  }

  function clearSearch() {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    draft = '';
    if (ui.route.name === 'search') {
      ui.route = { ...ui.route, q: '' };
    }
    input?.focus();
  }

  function onSearchKeydown(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitSearch(draft);
      return;
    }
    if (event.key === 'Escape') {
      if (draft) {
        event.stopPropagation();
        clearSearch();
      } else if (!onSearchRoute) {
        event.stopPropagation();
        searchOpen = false;
        input?.blur();
      }
    }
  }

  function onSearchBlur() {
    if (!draft.trim() && !onSearchRoute) {
      if (searchTimer) {
        clearTimeout(searchTimer);
        searchTimer = null;
      }
      draft = '';
      searchOpen = false;
    }
  }

  function triggerRefresh() {
    if (refreshing) return;
    refreshing = true;
    ui.refresh++;
    notify('Refreshing library…', 'info');
    setTimeout(() => {
      refreshing = false;
    }, 650);
  }

  function selectTheme(id) {
    ui.prefs.theme = id;
    savePrefs();
    themeMenuOpen = false;
  }

  const iconBtnClass = (active = false) =>
    cn(
      'relative inline-flex size-9 shrink-0 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:size-8',
      overlay
        ? active
          ? 'bg-white/15 text-primary'
          : 'text-white/80 hover:bg-white/10 hover:text-white'
        : active
          ? 'bg-accent text-primary'
          : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
    );

  const navLinkClass = (active = false) =>
    cn(
      'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
      overlay
        ? active
          ? 'bg-white/15 font-medium text-white'
          : 'text-white/75 hover:bg-white/10 hover:text-white'
        : active
          ? 'bg-accent font-medium text-foreground'
          : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
    );
</script>

<header
  class={cn(
    'flex min-h-14 shrink-0 items-center gap-2 border-b pt-[env(safe-area-inset-top)] pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))] sm:px-5',
    mobileOnly && 'md:hidden',
    overlay
      ? 'absolute inset-x-0 top-0 z-30 border-transparent bg-gradient-to-b from-black/80 via-black/35 to-transparent'
      : 'border-border/70 bg-background/95'
  )}
>
  <!-- Left: mobile drawer, back, navbar links (navbar mode) or route title (sidebar mode) -->
  <div class="flex min-w-0 items-center gap-1.5">
    <Button
      variant="ghost"
      size="icon-sm"
      class={cn('size-9 md:hidden', overlay && 'text-white/80 hover:bg-white/10 hover:text-white')}
      onclick={() => (ui.sidebarOpen = !ui.sidebarOpen)}
      aria-label="Open navigation"
      title="Open navigation"
    >
      <Icon name="menu" class="size-5" />
    </Button>

    {#if ui.history.length > 0}
      <button
        type="button"
        class={iconBtnClass(false)}
        onclick={back}
        aria-label="Back"
        title="Back (Esc)"
      >
        <Icon name="arrow-left" class="size-4" />
      </button>
    {/if}

    {#if isNavbar}
      <!-- Brand mark -->
      <button
        type="button"
        onclick={() => navigate({ name: 'home' }, { reset: true })}
        class="mr-2 hidden items-center rounded-md px-1.5 py-1 transition-opacity outline-none hover:opacity-85 focus-visible:ring-[3px] focus-visible:ring-ring/50 md:inline-flex"
        aria-label="Kino Home"
      >
        <span
          class={cn(
            'font-display text-xl tracking-wider',
            overlay ? 'text-white' : 'text-foreground'
          )}
        >
          Kino
        </span>
      </button>

      <!-- Horizontal primary navigation -->
      <nav class="hidden min-w-0 items-center gap-0.5 md:flex" aria-label="Primary navigation">
        <button
          type="button"
          class={navLinkClass(ui.route.name === 'home')}
          onclick={() => navigate({ name: 'home' }, { reset: true })}
          aria-current={ui.route.name === 'home' ? 'page' : undefined}
        >
          Home
        </button>

        <button
          type="button"
          class={navLinkClass(ui.route.name === 'discover')}
          onclick={() => navigate({ name: 'discover' }, { reset: true })}
          aria-current={ui.route.name === 'discover' ? 'page' : undefined}
        >
          Discover
          {#if activeDownloads > 0}
            <span
              class="ml-1 rounded-full bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] leading-none text-primary"
            >
              {activeDownloads}
            </span>
          {/if}
        </button>

        {#each visibleLibs as view (view.Id)}
          {@const active = ui.route.name === 'library' && ui.route.id === view.Id}
          <button
            type="button"
            class={navLinkClass(active)}
            onclick={() => openView(view)}
            aria-current={active ? 'page' : undefined}
          >
            <span class="max-w-[8.5rem] truncate">{view.Name}</span>
          </button>
        {/each}

        {#if overflowLibs.length > 0}
          <DropdownMenu.Root bind:open={moreLibsOpen}>
            <DropdownMenu.Trigger
              class={navLinkClass(overflowActive || moreLibsOpen)}
              aria-label="More libraries"
            >
              <span>More</span>
              <Icon name="chevron-down" class="size-3.5 opacity-75" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="start"
                sideOffset={6}
                class="z-[95] min-w-[11.5rem] origin-[var(--bits-dropdown-menu-content-transform-origin)] rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg shadow-black/50 outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
              >
                <div class="label-silk px-2 py-1.5 text-muted-foreground">Libraries</div>
                {#each overflowLibs as view (view.Id)}
                  {@const active = ui.route.name === 'library' && ui.route.id === view.Id}
                  <DropdownMenu.Item
                    onSelect={() => openView(view)}
                    class="relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
                  >
                    <Icon
                      name={iconFor(view.CollectionType)}
                      class={cn('size-4', active ? 'text-primary' : 'text-muted-foreground')}
                    />
                    <span class="min-w-0 flex-1 truncate">{view.Name}</span>
                    {#if active}
                      <Icon name="check" class="size-3.5 text-primary" />
                    {/if}
                  </DropdownMenu.Item>
                {/each}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        {/if}

        <button
          type="button"
          class={navLinkClass(ui.route.name === 'mylist')}
          onclick={() => navigate({ name: 'mylist' }, { reset: true })}
          aria-current={ui.route.name === 'mylist' ? 'page' : undefined}
        >
          My List
        </button>
      </nav>

      <!-- Mobile route label when not on home -->
      {#if ui.route.name !== 'home'}
        <div class="flex min-w-0 items-center gap-1.5 px-1 md:hidden">
          <Icon name={routeMeta.icon} class="size-3.5 shrink-0 text-primary" />
          <p
            class={cn(
              'min-w-0 truncate text-[13px] font-medium tracking-tight',
              overlay ? 'text-white/90' : 'text-foreground/90'
            )}
          >
            {routeMeta.title}
          </p>
        </div>
      {/if}
    {:else if ui.route.name !== 'home'}
      <div class="flex min-w-0 items-center gap-1.5 px-1">
        <Icon name={routeMeta.icon} class="size-3.5 shrink-0 text-primary" />
        <p
          class={cn(
            'min-w-0 truncate text-[13px] font-medium tracking-tight',
            overlay ? 'text-white/90' : 'text-foreground/90'
          )}
        >
          {routeMeta.title}
        </p>
      </div>
    {/if}
  </div>

  <!-- Right: search bar + utilities + account menu -->
  <div class="ml-auto flex min-w-0 items-center gap-1 sm:gap-1.5">
    <!-- Search -->
    <div
      class={cn(
        'relative flex items-center transition-[width] duration-200 ease-out',
        searchExpanded
          ? 'w-[min(14rem,46vw)] sm:w-64 lg:w-72'
          : isNavbar
            ? 'w-8 sm:w-44 lg:w-52'
            : 'w-8 sm:w-48 lg:w-56'
      )}
    >
      <Icon
        name="search"
        class={cn(
          'pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2',
          overlay ? 'text-white/60' : 'text-muted-foreground'
        )}
      />
      <Input
        bind:ref={input}
        value={draft}
        oninput={onSearchInput}
        onkeydown={onSearchKeydown}
        onfocus={() => (searchOpen = true)}
        onblur={onSearchBlur}
        type="text"
        placeholder="Search library…"
        autocomplete="off"
        spellcheck="false"
        aria-label="Search your library"
        class={cn(
          'h-8 pr-8 pl-8 text-xs transition-[background-color,border-color,box-shadow,opacity] duration-200 md:text-xs',
          overlay
            ? 'border-white/15 bg-black/55 text-white placeholder:text-white/50 focus-visible:border-white/30 focus-visible:ring-white/15'
            : 'border-border/60 bg-secondary/60 focus-visible:border-ring/50 focus-visible:ring-ring/25',
          !searchExpanded && 'cursor-pointer pr-2 placeholder:text-transparent sm:pr-8 sm:placeholder:text-muted-foreground/80',
          !searchExpanded && overlay && 'sm:placeholder:text-white/50'
        )}
      />
      {#if draft}
        <Button
          variant="ghost"
          size="icon-xs"
          class={cn(
            'absolute top-1/2 right-1 -translate-y-1/2',
            overlay && 'text-white/70 hover:bg-white/10 hover:text-white'
          )}
          onclick={clearSearch}
          aria-label="Clear search"
        >
          <Icon name="x" class="size-3.5" />
        </Button>
      {:else}
        <kbd
          class={cn(
            'pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded-sm border px-1.5 py-0.5 font-mono text-[10px] leading-none sm:block',
            overlay
              ? 'border-white/15 bg-black/30 text-white/55'
              : 'border-border/60 bg-muted text-muted-foreground'
          )}
        >
          /
        </kbd>
      {/if}
    </div>

    <div
      class={cn(
        'mx-0.5 hidden h-4 w-px sm:block',
        overlay ? 'bg-white/15' : 'bg-border/70'
      )}
    ></div>

    <!-- Refresh -->
    <button
      type="button"
      class={cn(iconBtnClass(false), 'hidden sm:inline-flex')}
      onclick={triggerRefresh}
      aria-label="Refresh library"
      title="Refresh library"
    >
      <Icon name="refresh" class={cn('size-4', refreshing && 'animate-spin text-primary')} />
    </button>

    <!-- Quick Theme Switcher -->
    <DropdownMenu.Root bind:open={themeMenuOpen}>
      <DropdownMenu.Trigger
        class={cn(iconBtnClass(themeMenuOpen), 'hidden sm:inline-flex')}
        aria-label="Switch color theme"
        title="Theme: {currentTheme.name}"
      >
        <Icon name="palette" class="size-4" />
        <span
          class="absolute right-1.5 bottom-1.5 size-1.5 rounded-full ring-1 ring-background"
          style="background-color: {currentTheme.accent}"
        ></span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          class="z-[95] min-w-[10.5rem] origin-[var(--bits-dropdown-menu-content-transform-origin)] rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg shadow-black/50 outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div class="label-silk px-2 py-1.5 text-muted-foreground">Theme</div>
          {#each THEMES as theme (theme.id)}
            {@const active = theme.id === currentTheme.id}
            <DropdownMenu.Item
              onSelect={() => selectTheme(theme.id)}
              class="relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <span
                class="size-3 shrink-0 rounded-full border border-white/20"
                style="background: linear-gradient(135deg, #{theme.palette.panel} 48%, {theme.accent} 48%)"
              ></span>
              <span class="min-w-0 flex-1 truncate">{theme.name}</span>
              {#if active}
                <Icon name="check" class="size-3.5 text-primary" />
              {/if}
            </DropdownMenu.Item>
          {/each}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>

    <!-- Settings (shown in TopBar when in navbar mode; sidebar rail has its own bottom anchor) -->
    {#if isNavbar}
      <button
        type="button"
        class={cn(iconBtnClass(ui.route.name === 'settings'), 'hidden sm:inline-flex')}
        onclick={() => navigate({ name: 'settings' }, { reset: true })}
        aria-label="Settings"
        title="Settings"
        aria-current={ui.route.name === 'settings' ? 'page' : undefined}
      >
        <Icon name="settings" class="size-4" />
      </button>
    {/if}

    <!-- Switch Profile (Netflix-style) -->
    {#if session && onopenprofiles}
      <button
        type="button"
        class={cn(iconBtnClass(false), 'hidden sm:inline-flex')}
        onclick={onopenprofiles}
        aria-label="Switch Profile"
        title="Switch Profile"
      >
        <Icon name="user" class="size-4" />
      </button>
    {/if}

    <!-- User Account Menu -->
    {#if session}
      <DropdownMenu.Root bind:open={userMenuOpen}>
        <DropdownMenu.Trigger
          class={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-1.5 transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            overlay
              ? 'border-white/15 bg-black/55 text-white hover:bg-white/15'
              : 'border-border/70 bg-secondary/70 text-foreground hover:bg-accent'
          )}
          aria-label="Account menu"
          title={session.userName}
        >
          <span
            class="grid size-5 place-items-center rounded-sm bg-primary/20 text-[11px] font-semibold text-primary"
          >
            {initial}
          </span>
          <Icon name="chevron-down" class="hidden size-3 opacity-70 sm:block" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={6}
            class="z-[95] min-w-[13rem] origin-[var(--bits-dropdown-menu-content-transform-origin)] rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg shadow-black/50 outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
          >
            <div class="px-2 py-1.5">
              <p class="truncate text-xs font-medium">{session.userName}</p>
              <p class="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
                <Icon name="server" class="size-3 shrink-0" />
                <span class="truncate">{serverTypeLabel(session.type)} · {hostOf(session.server)}</span>
              </p>
            </div>
            {#if profiles.length > 1 && onswitchprofile}
              <DropdownMenu.Separator class="-mx-1 my-1 h-px bg-border" />
              <div class="px-2 py-1 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
                Switch profile
              </div>
              {#each profiles as prof (profileIdOf(prof))}
                {@const isCurrent = profileIdOf(prof) === profileIdOf(session)}
                <DropdownMenu.Item
                  onSelect={() => onswitchprofile(profileIdOf(prof))}
                  class="relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
                >
                  <span class="grid size-5 shrink-0 place-items-center rounded-sm bg-primary/15 text-[10px] font-semibold text-primary">
                    {(prof.userName || 'K').slice(0, 1).toUpperCase()}
                  </span>
                  <span class="min-w-0 flex-1 truncate">
                    <span class="block truncate text-xs font-medium">{prof.userName}</span>
                    <span class="block truncate text-[10px] text-muted-foreground">
                      {serverTypeLabel(prof.type)} · {hostOf(prof.server)}
                    </span>
                  </span>
                  {#if isCurrent}
                    <Icon name="check" class="size-3.5 shrink-0 text-primary" />
                  {/if}
                </DropdownMenu.Item>
              {/each}
            {/if}
            {#if onopenprofiles}
              <DropdownMenu.Separator class="-mx-1 my-1 h-px bg-border" />
              <DropdownMenu.Item
                onSelect={onopenprofiles}
                class="relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
              >
                <Icon name="user" class="size-4" />
                <span>Switch Profile</span>
              </DropdownMenu.Item>
            {/if}
            <DropdownMenu.Separator class="-mx-1 my-1 h-px bg-border" />
            <DropdownMenu.Item
              onSelect={() => navigate({ name: 'mylist' }, { reset: true })}
              class="relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <Icon name="watchlist" class="size-4" />
              <span>My List</span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() => navigate({ name: 'settings' }, { reset: true })}
              class="relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground"
            >
              <Icon name="settings" class="size-4" />
              <span>Settings</span>
            </DropdownMenu.Item>
            {#if onlogout}
              <DropdownMenu.Separator class="-mx-1 my-1 h-px bg-border" />
              <DropdownMenu.Item
                onSelect={onlogout}
                class="relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] text-destructive outline-none select-none data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive"
              >
                <Icon name="logout" class="size-4" />
                <span>Sign out</span>
              </DropdownMenu.Item>
            {/if}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    {/if}
  </div>
</header>
