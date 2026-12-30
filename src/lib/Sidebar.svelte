<script>
  import { DropdownMenu } from 'bits-ui';
  import {
    library,
    ui,
    navigate,
    back,
    requestSearchFocus,
    savePrefs,
    notify
  } from './state.svelte.js';
  import { THEMES, themeById } from './themes.js';
  import { hostOf } from './format.js';
  import { profileIdOf, serverTypeLabel } from './session.js';
  import { cn } from './utils.js';
  import { arr } from './arr/store.svelte.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';

  let {
    drawerOnly = false,
    session = null,
    profiles = [],
    onlogout = null,
    onswitchprofile = null,
    onopenprofiles = null
  } = $props();

  let refreshing = $state(false);
  let themeMenuOpen = $state(false);
  let userMenuOpen = $state(false);

  const collapsed = $derived(!drawerOnly && ui.sidebarCollapsed);
  const settingsActive = $derived(ui.route.name === 'settings');
  const currentTheme = $derived(themeById(ui.prefs.theme));
  const initial = $derived((session?.userName ?? '?').slice(0, 1).toUpperCase());

  const mainNav = [
    { key: 'home', label: 'Home', icon: 'house', route: { name: 'home' } },
    { key: 'discover', label: 'Discover', icon: 'compass', route: { name: 'discover' } },
    { key: 'search', label: 'Search', icon: 'search', route: { name: 'search', q: '' }, kbd: '/' },
    { key: 'mylist', label: 'My List', icon: 'watchlist', route: { name: 'mylist' } }
  ];

  const activeDownloads = $derived(arr.torrents.filter((t) => t.isDownloading).length);

  function iconFor(type) {
    if (type === 'movies') return 'film';
    if (type === 'tvshows') return 'tv';
    if (type === 'boxsets') return 'layers';
    if (type === 'music') return 'audio';
    return 'folder';
  }

  function isActive(route) {
    if (route.name !== ui.route.name) return false;
    if (route.name === 'library') return route.id === ui.route.id;
    return true;
  }

  function go(route) {
    navigate({ ...route }, { reset: true });
    if (route.name === 'search') setTimeout(requestSearchFocus, 30);
  }

  function openView(view) {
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

  const navItem = (active) =>
    cn(
      'group relative flex h-11 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-sidebar-ring/50 md:h-9',
      active
        ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
        : 'text-muted-foreground hover:bg-sidebar-accent/55 hover:text-sidebar-foreground',
      collapsed && 'md:justify-center md:px-0'
    );
</script>

<aside
  class={cn(
    'fixed inset-y-0 left-0 z-40 flex w-[min(17.5rem,82vw)] shrink-0 flex-col border-r border-sidebar-border bg-sidebar pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-sidebar-foreground transition-[width,transform] duration-200 ease-out md:w-60',
    drawerOnly
      ? 'md:hidden'
      : cn('md:static md:translate-x-0', collapsed ? 'md:w-14' : 'md:w-56'),
    ui.sidebarOpen ? 'translate-x-0' : '-translate-x-full'
  )}
  aria-label="Primary navigation"
>
  <!-- Header: brand mark + collapse toggle -->
  <div
    class={cn(
      'flex h-14 shrink-0 items-center px-3',
      collapsed ? 'md:justify-center md:px-0' : 'justify-between'
    )}
  >
    <button
      type="button"
      onclick={() => go({ name: 'home' })}
      class={cn(
        'flex items-center rounded-md px-1 py-1 text-left transition-opacity outline-none hover:opacity-85 focus-visible:ring-[3px] focus-visible:ring-sidebar-ring/50',
        collapsed && 'md:hidden'
      )}
      aria-label="Kino Home"
    >
      <span class="font-display text-xl tracking-wider text-foreground">Kino</span>
    </button>

    {#if !drawerOnly}
      <Button
        variant="ghost"
        size="icon-sm"
        class="hidden size-8 text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-foreground md:inline-flex"
        onclick={() => (ui.sidebarCollapsed = !ui.sidebarCollapsed)}
        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      >
        <Icon name={collapsed ? 'panel-left' : 'panel-left-close'} class="size-4" />
      </Button>
    {/if}
    <Button
      variant="ghost"
      size="icon-sm"
      class="size-9 text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-foreground md:hidden"
      onclick={() => (ui.sidebarOpen = false)}
      aria-label="Close navigation"
    >
      <Icon name="x" class="size-4" />
    </Button>
  </div>

  <!-- Navigation body -->
  <div class="no-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-4">
    {#if !drawerOnly && ui.history.length > 0}
      <button
        type="button"
        class={cn(navItem(false), 'mb-1 hidden md:flex')}
        onclick={back}
        title="Back (Esc)"
        aria-label="Back"
      >
        <Icon name="arrow-left" class="size-4 shrink-0 text-muted-foreground group-hover:text-sidebar-foreground" />
        <span class={cn('min-w-0 flex-1 truncate text-left', collapsed && 'md:hidden')}>Back</span>
      </button>
    {/if}

    <!-- Primary -->
    <nav class="flex flex-col gap-0.5" aria-label="Browse">
      {#each mainNav as item (item.key)}
        {@const active = isActive(item.route)}
        <button
          type="button"
          class={navItem(active)}
          onclick={() => go(item.route)}
          title={item.label}
          aria-current={active ? 'page' : undefined}
        >
          {#if active}
            <span class="absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-r bg-primary"></span>
          {/if}
          <Icon
            name={item.icon}
            class={cn(
              'size-4 shrink-0 transition-colors',
              active ? 'text-primary' : 'text-muted-foreground group-hover:text-sidebar-foreground'
            )}
          />
          <span class={cn('min-w-0 flex-1 truncate text-left', collapsed && 'md:hidden')}>
            {item.label}
          </span>
          {#if item.key === 'discover' && activeDownloads > 0 && !collapsed}
            <span
              class="rounded-full bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] leading-none text-primary tabular-nums"
            >
              {activeDownloads}
            </span>
          {:else if item.kbd && !collapsed}
            <kbd
              class="rounded-sm border border-sidebar-border bg-background/60 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground"
            >
              {item.kbd}
            </kbd>
          {/if}
        </button>
      {/each}
    </nav>

    <!-- Libraries -->
    <div class="mt-4">
      {#if !collapsed}
        <div class="mb-1.5 flex items-center justify-between px-2.5">
          <p class="label-silk text-muted-foreground/70">Libraries</p>
          {#if library.views.length > 0}
            <span
              class="rounded-sm bg-sidebar-accent/70 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground tabular-nums"
            >
              {library.views.length}
            </span>
          {/if}
        </div>
      {:else}
        <div class="mx-auto my-2.5 hidden h-px w-6 bg-sidebar-border md:block"></div>
      {/if}

      <nav class="flex flex-col gap-0.5" aria-label="Libraries">
        {#if library.error && library.views.length === 0}
          <p class={cn('px-2.5 py-1 text-[11px] leading-snug text-destructive', collapsed && 'md:hidden')}>
            {library.error}
          </p>
        {/if}
        {#if library.loading && library.views.length === 0}
          {#each Array(3) as _, i (i)}
            <div class="mx-1 my-1 h-8 animate-pulse rounded-md bg-sidebar-accent/60"></div>
          {/each}
        {/if}
        {#each library.views as view (view.Id)}
          {@const active = ui.route.name === 'library' && ui.route.id === view.Id}
          <button
            type="button"
            class={navItem(active)}
            onclick={() => openView(view)}
            title={view.Name}
            aria-current={active ? 'page' : undefined}
          >
            {#if active}
              <span class="absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-r bg-primary"></span>
            {/if}
            <Icon
              name={iconFor(view.CollectionType)}
              class={cn(
                'size-4 shrink-0 transition-colors',
                active ? 'text-primary' : 'text-muted-foreground group-hover:text-sidebar-foreground'
              )}
            />
            <span class={cn('min-w-0 flex-1 truncate text-left', collapsed && 'md:hidden')}>
              {view.Name}
            </span>
          </button>
        {/each}
      </nav>
    </div>
  </div>

  <!-- Footer utilities: Refresh, Theme, Settings, Account -->
  <div class="flex shrink-0 flex-col gap-0.5 border-t border-sidebar-border p-2">
    {#if !drawerOnly}
      <!-- Refresh -->
      <button
        type="button"
        class={navItem(false)}
        onclick={() => {
          ui.sidebarOpen = false;
          triggerRefresh();
        }}
        title="Refresh library"
        aria-label="Refresh library"
      >
        <Icon
          name="refresh"
          class={cn(
            'size-4 shrink-0 transition-colors',
            refreshing ? 'animate-spin text-primary' : 'text-muted-foreground group-hover:text-sidebar-foreground'
          )}
        />
        <span class={cn('min-w-0 flex-1 truncate text-left', collapsed && 'md:hidden')}>
          Refresh
        </span>
      </button>

      <!-- Theme Switcher -->
      <DropdownMenu.Root bind:open={themeMenuOpen}>
        <DropdownMenu.Trigger
          class={navItem(themeMenuOpen)}
          title="Theme: {currentTheme.name}"
          aria-label="Switch color theme"
        >
          <span class="relative grid size-4 shrink-0 place-items-center">
            <Icon name="palette" class="size-4 text-muted-foreground group-hover:text-sidebar-foreground" />
            <span
              class="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-1 ring-sidebar"
              style="background-color: {currentTheme.accent}"
            ></span>
          </span>
          <span class={cn('min-w-0 flex-1 truncate text-left', collapsed && 'md:hidden')}>
            {currentTheme.name}
          </span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            side="right"
            align="end"
            sideOffset={8}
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
    {/if}

    <!-- Switch Profile (Netflix-style) -->
    {#if session && onopenprofiles}
      <button
        type="button"
        class={navItem(false)}
        onclick={() => {
          ui.sidebarOpen = false;
          onopenprofiles();
        }}
        title="Switch Profile"
        aria-label="Switch Profile"
      >
        <Icon
          name="user"
          class="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-sidebar-foreground"
        />
        <span class={cn('min-w-0 flex-1 truncate text-left', collapsed && 'md:hidden')}>
          Profiles
        </span>
      </button>
    {/if}

    <!-- Settings -->
    <button
      type="button"
      class={navItem(settingsActive)}
      onclick={() => go({ name: 'settings' })}
      title="Settings"
      aria-current={settingsActive ? 'page' : undefined}
    >
      {#if settingsActive}
        <span class="absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-r bg-primary"></span>
      {/if}
      <Icon
        name="settings"
        class={cn(
          'size-4 shrink-0 transition-colors',
          settingsActive ? 'text-primary' : 'text-muted-foreground group-hover:text-sidebar-foreground'
        )}
      />
      <span class={cn('min-w-0 flex-1 truncate text-left', collapsed && 'md:hidden')}>
        Settings
      </span>
    </button>

    <!-- Account -->
    {#if !drawerOnly && session}
      <DropdownMenu.Root bind:open={userMenuOpen}>
        <DropdownMenu.Trigger
          class={navItem(userMenuOpen)}
          title={session.userName}
          aria-label="Account menu"
        >
          <span
            class="grid size-5 shrink-0 place-items-center rounded-sm bg-primary/20 text-[11px] font-semibold text-primary"
          >
            {initial}
          </span>
          <span class={cn('min-w-0 flex-1 truncate text-left', collapsed && 'md:hidden')}>
            {session.userName}
          </span>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            side="right"
            align="end"
            sideOffset={8}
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
              onSelect={() => go({ name: 'settings' })}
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
</aside>
