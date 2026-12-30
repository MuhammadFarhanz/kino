<script>
  import { onMount } from 'svelte';
  import { getViews, getItem } from './api.js';
  import { cacheGet, cachePut } from './cache.js';
  import {
    ui,
    library,
    navigate,
    back,
    closeDetail,
    notify,
    requestSearchFocus
  } from './state.svelte.js';
  import { invoke, isTauri, isMobile } from './tauri.js';
    import { player, initPlayback, startPlayback, stopPlayback } from './playback.svelte.js';
  import { profileIdOf } from './session.js';
  import { startSocket, stopSocket, playerCommand, playstateToCommand } from './socket.js';
  import Sidebar from './Sidebar.svelte';
  import TopBar from './TopBar.svelte';
  import MobileNav from './MobileNav.svelte';
  import Icon from './Icon.svelte';
  import Input from './ui/Input.svelte';
  import Home from './Home.svelte';
  import Browse from './Browse.svelte';
  import Search from './Search.svelte';
  import MyList from './MyList.svelte';
  import Discover from './Discover.svelte';
  import Person from './Person.svelte';
  import Settings from './Settings.svelte';
  import DetailModal from './DetailModal.svelte';
  import { arr, isQbtConfigured, refreshTorrents } from './arr/store.svelte.js';

  let {
    session,
    profiles = [],
    onlogout,
    onswitchprofile = null,
    onopenprofiles = null,
    onremoveprofile = null
  } = $props();

  let mainEl = $state(null);
  let quickSearchOpen = $state(false);
  let quickSearchDraft = $state('');
  let quickSearchInput = $state(null);
  let quickSearchTimer = null;

  const isSidebarLayout = $derived((ui.prefs.navLayout ?? 'sidebar') !== 'navbar');

  function clearQuickSearchTimer() {
    if (quickSearchTimer) {
      clearTimeout(quickSearchTimer);
      quickSearchTimer = null;
    }
  }

  function closeQuickSearch() {
    clearQuickSearchTimer();
    quickSearchOpen = false;
    quickSearchDraft = '';
  }

  function openQuickSearch() {
    quickSearchOpen = true;
    requestAnimationFrame(() => {
      quickSearchInput?.focus();
      quickSearchInput?.select();
    });
  }

  function commitQuickSearch(value) {
    clearQuickSearchTimer();
    const trimmed = value.trim();
    if (!trimmed) return;
    quickSearchOpen = false;
    quickSearchDraft = '';
    navigate({ name: 'search', q: trimmed });
  }

  function onQuickSearchInput(event) {
    const value = event.currentTarget.value;
    quickSearchDraft = value;
    clearQuickSearchTimer();
    if (value.trim()) {
      quickSearchTimer = setTimeout(() => {
        quickSearchTimer = null;
        if (ui.route.name !== 'search' && quickSearchDraft.trim()) {
          commitQuickSearch(quickSearchDraft);
        }
      }, 500);
    }
  }

  function onQuickSearchKeydown(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitQuickSearch(quickSearchDraft);
      return;
    }
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (quickSearchDraft) {
        clearQuickSearchTimer();
        quickSearchDraft = '';
        quickSearchInput?.focus();
      } else {
        closeQuickSearch();
        quickSearchInput?.blur();
      }
    }
  }

  function onQuickSearchBlur() {
    if (!quickSearchDraft.trim()) {
      closeQuickSearch();
    }
  }

  let lastFocusSearchTick = ui.focusSearchTick;
  $effect(() => {
    const tick = ui.focusSearchTick;
    if (tick === lastFocusSearchTick) return;
    lastFocusSearchTick = tick;
    if (isSidebarLayout && ui.route.name !== 'search' && window.innerWidth >= 768) {
      openQuickSearch();
    }
  });

  $effect(() => {
    const routeKey = `${ui.route.name}:${ui.route.id ?? ''}`;
    void routeKey;
    void isSidebarLayout;
    closeQuickSearch();
  });

  let refreshTimer = null;
  function scheduleRefresh() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      ui.refresh++;
    }, 2000);
  }

  // Live server messages: refresh the interface on library changes, and drive
  // the player on remote-control commands aimed at this device.
  function onSocketMessage(type, data) {
    switch (type) {
      case 'UserDataChanged':
      case 'LibraryChanged':
        scheduleRefresh();
        break;
      case 'Play':
        // Another client told us to start playing an item.
        if (data && Array.isArray(data.ItemIds) && data.ItemIds[0]) {
          getItem(session, data.ItemIds[0]).then((item) => {
            if (item) startPlayback(session, item);
          });
        }
        break;
      case 'Playstate':
        if (!player.embedded) return;
        if (data && data.Command) {
          const cmd = playstateToCommand(data.Command, data.SeekPositionTicks);
          if (cmd) playerCommand(cmd);
        }
        break;
      case 'GeneralCommand':
        if (!player.embedded || !data) return;
        if (data.Name === 'VolumeDown') playerCommand('add volume -5');
        else if (data.Name === 'VolumeUp') playerCommand('add volume 5');
        else if (data.Name === 'Mute') playerCommand('cycle mute');
        else if (data.Name === 'ToggleMute') playerCommand('cycle mute');
        break;
      default:
        break;
    }
  }

  async function loadViews() {
    const s = session;
    library.loading = true;
    library.error = '';
    const key = `views:${profileIdOf(s)}`;
    const saved = await cacheGet(key);
    if (saved?.Items?.length) library.views = saved.Items;
    try {
      const data = await getViews(s);
      library.views = data?.Items ?? [];
      cachePut(key, data, 60 * 30);
    } catch (err) {
      if (library.views.length === 0) {
        library.error = `Could not load libraries: ${err?.message ?? err}`;
      }
    } finally {
      library.loading = false;
    }
  }

  function visibleFocusable() {
    const nodes = document.querySelectorAll(
      'button:not([disabled]), [role="button"][tabindex], a[href], [tabindex="0"]'
    );
    const list = [];
    for (const el of nodes) {
      if (el.tabIndex < 0) continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      // A hidden drawer sidebar sits off-screen to the left; ignore it.
      if (el.closest('aside') && rect.right <= 0) continue;
      list.push({ el, rect });
    }
    return list;
  }

  function moveFocus(direction) {
    const active = document.activeElement;
    const activeRect =
      active && active !== document.body && typeof active.getBoundingClientRect === 'function'
        ? active.getBoundingClientRect()
        : null;

    if (!activeRect || (activeRect.width < 2 && activeRect.height < 2)) {
      const first =
        document.querySelector('#main-scroll button:not([disabled]), #main-scroll [role="button"]') ??
        visibleFocusable()[0]?.el;
      if (!first) return false;
      first.focus({ preventScroll: true });
      first.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return true;
    }

    const acx = activeRect.left + activeRect.width / 2;
    const acy = activeRect.top + activeRect.height / 2;
    let best = null;
    let bestScore = Infinity;

    for (const { el, rect } of visibleFocusable()) {
      if (el === active) continue;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let primary;
      let secondary;
      if (direction === 'right') {
        primary = cx - acx;
        secondary = Math.abs(cy - acy);
      } else if (direction === 'left') {
        primary = acx - cx;
        secondary = Math.abs(cy - acy);
      } else if (direction === 'down') {
        primary = cy - acy;
        secondary = Math.abs(cx - acx);
      } else {
        primary = acy - cy;
        secondary = Math.abs(cx - acx);
      }
      if (primary <= 4) continue;

      let overlap;
      if (direction === 'left' || direction === 'right') {
        overlap = Math.max(0, Math.min(activeRect.bottom, rect.bottom) - Math.max(activeRect.top, rect.top));
      } else {
        overlap = Math.max(0, Math.min(activeRect.right, rect.right) - Math.max(activeRect.left, rect.left));
      }
      const score = primary + secondary * (overlap > 0 ? 1.2 : 3.5);
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }

    if (!best) return false;
    best.focus({ preventScroll: true });
    best.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: ui.prefs.reduceMotion ? 'auto' : 'smooth'
    });
    return true;
  }

  let takingScreenshot = false;

  async function takeScreenshot() {
    if (!isTauri || takingScreenshot) return;
    takingScreenshot = true;
    const isFullPage = (ui.route.name === 'home' || ui.route.name === 'discover') && !ui.detail;
    const scroller = document.getElementById('main-scroll');
    const shellRoot = scroller?.parentElement?.parentElement ?? null;
    const prevScrollTop = scroller?.scrollTop ?? 0;

    const saved = [];
    const setStyle = (el, prop, val) => {
      if (!el) return;
      saved.push([el, prop, el.style[prop]]);
      el.style[prop] = val;
    };

    try {
      if (isFullPage && scroller) {
        // Force lazy images eager so full-page snapshot captures all rows.
        for (const img of scroller.querySelectorAll('img')) {
          img.loading = 'eager';
        }
        const h = `${scroller.scrollHeight}px`;
        setStyle(document.documentElement, 'height', h);
        setStyle(document.body, 'height', h);
        setStyle(shellRoot, 'height', h);
        setStyle(shellRoot, 'overflow', 'visible');
        setStyle(scroller, 'height', h);
        setStyle(scroller, 'overflow', 'visible');
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await new Promise((r) => setTimeout(r, 250));
      }

      const routeTag = ui.detail ? 'detail' : ui.route.name || 'page';
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filename = `kino-${routeTag}${isFullPage ? '-full' : ''}-${ts}.png`;
      const path = await invoke('capture_screenshot', { filename, fullPage: isFullPage });
      notify(`Saved screenshot: ${path.split('/').slice(-2).join('/')}`, 'success');
    } catch (err) {
      notify(`Screenshot failed: ${err?.message ?? err}`, 'error');
    } finally {
      for (let i = saved.length - 1; i >= 0; i--) {
        const [el, prop, val] = saved[i];
        el.style[prop] = val;
      }
      if (scroller) scroller.scrollTop = prevScrollTop;
      takingScreenshot = false;
    }
  }

  function onKey(event) {
    if (
      !player.embedded &&
      !player.starting &&
      (event.ctrlKey || event.metaKey) &&
      event.shiftKey &&
      event.key.toLowerCase() === 's'
    ) {
      event.preventDefault();
      takeScreenshot();
      return;
    }
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    if (event.key === 'Escape') {
      if (event.defaultPrevented) return;
      if (ui.detail) {
        closeDetail();
        event.preventDefault();
        return;
      }
      if (player.starting && !player.embedded) {
        stopPlayback();
        return;
      }
      if (player.embedded) {
        return;
      }
      if (ui.sidebarOpen) {
        ui.sidebarOpen = false;
        return;
      }
      if (ui.history.length > 0) {
        back();
        return;
      }
    }

    if (
      !ui.detail &&
      !player.embedded &&
      !player.starting &&
      !typing &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      const dirs = {
        ArrowLeft: 'left',
        ArrowRight: 'right',
        ArrowUp: 'up',
        ArrowDown: 'down'
      };
      const direction = dirs[event.key];
      if (direction && moveFocus(direction)) {
        event.preventDefault();
        return;
      }
    }

    if (
      !ui.detail &&
      !player.embedded &&
      !player.starting &&
      ((event.key === '/' && !typing) ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'))
    ) {
      event.preventDefault();
      requestSearchFocus();
    }
  }

  onMount(() => {
    loadViews();
    let disposed = false;
    let cleanupPlayback = () => {};
    initPlayback(session).then((off) => {
      if (disposed) off?.();
      else cleanupPlayback = off ?? (() => {});
    });

    startSocket(session, onSocketMessage);

    // Handle Android hardware / gesture back button cleanly inside the app.
    const onPopState = () => {
      if (player.embedded || player.starting) {
        stopPlayback();
        window.history.pushState({ kino: true }, '');
        return;
      }
      if (ui.detail) {
        closeDetail();
        window.history.pushState({ kino: true }, '');
        return;
      }
      if (ui.sidebarOpen) {
        ui.sidebarOpen = false;
        window.history.pushState({ kino: true }, '');
        return;
      }
      if (ui.history.length > 0) {
        back();
        window.history.pushState({ kino: true }, '');
      }
    };
    if (isMobile) {
      window.history.pushState({ kino: true }, '');
      window.addEventListener('popstate', onPopState);
    }

    window.addEventListener('keydown', onKey);
    return () => {
      disposed = true;
      window.removeEventListener('keydown', onKey);
      if (isMobile) window.removeEventListener('popstate', onPopState);
      cleanupPlayback();
      stopSocket();
      if (refreshTimer) clearTimeout(refreshTimer);
      clearQuickSearchTimer();
    };
  });

  // Gentle background qBittorrent monitor: keeps active download count fresh and
  // auto-triggers Jellyfin/Emby/Plex library scans when downloads complete.
  $effect(() => {
    const activeSession = session;
    const configured = Boolean(arr.config.url?.trim());
    if (!configured || !isQbtConfigured()) return;
    refreshTorrents({ silent: true, session: activeSession });
    const timer = setInterval(() => {
      refreshTorrents({ silent: true, session: activeSession });
    }, 15_000);
    return () => clearInterval(timer);
  });

  // Each route starts at the top of its scroll area.
  $effect(() => {
    const key = ui.route.name === 'library' ? `library:${ui.route.id}` : ui.route.name;
    void key;
    if (mainEl) mainEl.scrollTop = 0;
  });
</script>

<div
  class="flex h-[100dvh] w-full overflow-hidden bg-background text-foreground {ui.prefs.reduceMotion
    ? 'reduce-motion'
    : ''}"
>
  {#if ui.sidebarOpen}
    <button
      class="fixed inset-0 z-30 bg-black/65 md:hidden"
      onclick={() => (ui.sidebarOpen = false)}
      aria-label="Close navigation"
    ></button>
  {/if}

  <Sidebar
    drawerOnly={(ui.prefs.navLayout ?? 'sidebar') === 'navbar'}
    {session}
    {profiles}
    {onlogout}
    {onswitchprofile}
    {onopenprofiles}
  />

  <div class="relative flex min-w-0 flex-1 flex-col">
    <TopBar
      {session}
      {profiles}
      {onlogout}
      {onswitchprofile}
      {onopenprofiles}
      overlay={ui.route.name === 'home' && isSidebarLayout}
      mobileOnly={isSidebarLayout}
    />

    {#if isSidebarLayout && ui.route.name === 'home'}
      <div class="absolute top-3.5 right-5 z-30 hidden items-center md:flex">
        {#if quickSearchOpen}
          <div class="relative flex w-60 items-center lg:w-72">
            <Icon
              name="search"
              class="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 {ui.route.name === 'home'
                ? 'text-white/60'
                : 'text-muted-foreground'}"
            />
            <Input
              bind:ref={quickSearchInput}
              value={quickSearchDraft}
              oninput={onQuickSearchInput}
              onkeydown={onQuickSearchKeydown}
              onblur={onQuickSearchBlur}
              type="text"
              placeholder="Search library…"
              autocomplete="off"
              spellcheck="false"
              aria-label="Search your library"
              class="h-9 pr-8 pl-8 text-xs md:text-xs {ui.route.name === 'home'
                ? 'border-white/20 bg-black/75 text-white placeholder:text-white/50 focus-visible:border-white/35 focus-visible:ring-white/15'
                : 'border-border/80 bg-card/95 shadow-sm focus-visible:border-ring/50 focus-visible:ring-ring/25'}"
            />
            {#if quickSearchDraft}
              <button
                type="button"
                class="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-sm transition-colors {ui.route.name === 'home'
                  ? 'text-white/70 hover:bg-white/10 hover:text-white'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
                onmousedown={(e) => e.preventDefault()}
                onclick={() => {
                  clearQuickSearchTimer();
                  quickSearchDraft = '';
                  quickSearchInput?.focus();
                }}
                aria-label="Clear search"
              >
                <Icon name="x" class="size-3.5" />
              </button>
            {/if}
          </div>
        {:else}
          <button
            type="button"
            onclick={openQuickSearch}
            title="Search (/)"
            aria-label="Search library"
            class="inline-flex size-9 items-center justify-center rounded-md border transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 {ui.route.name === 'home'
              ? 'border-white/15 bg-black/60 text-white/85 hover:bg-white/15 hover:text-white'
              : 'border-border/80 bg-card/95 text-muted-foreground hover:border-input hover:bg-accent hover:text-foreground'}"
          >
            <Icon name="search" class="size-4" />
          </button>
        {/if}
      </div>
    {/if}

    <main
      id="main-scroll"
      bind:this={mainEl}
      class="relative min-h-0 flex-1 overflow-y-auto md:pb-[env(safe-area-inset-bottom)]"
    >
      {#if ui.route.name === 'home'}
        <Home {session} />
      {:else if ui.route.name === 'library'}
        {#key ui.route.id}
          <Browse {session} view={ui.route} />
        {/key}
      {:else if ui.route.name === 'search'}
        <Search {session} />
      {:else if ui.route.name === 'mylist'}
        <MyList {session} />
      {:else if ui.route.name === 'discover'}
        <Discover {session} />
      {:else if ui.route.name === 'person'}
        {#key ui.route.id}
          <Person {session} route={ui.route} />
        {/key}
      {:else if ui.route.name === 'settings'}
        <Settings
          {session}
          {profiles}
          {onlogout}
          {onswitchprofile}
          {onopenprofiles}
          {onremoveprofile}
        />
      {:else}
        <Home {session} />
      {/if}
    </main>

    <MobileNav />
  </div>

  <DetailModal {session} />
</div>
