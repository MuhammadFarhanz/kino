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
    requestSearchFocus
  } from './state.svelte.js';
  import { player, initPlayback, startPlayback, stopPlayback } from './playback.svelte.js';
  import { startSocket, stopSocket, playerCommand, playstateToCommand } from './socket.js';
  import Sidebar from './Sidebar.svelte';
  import TopBar from './TopBar.svelte';
  import Icon from './Icon.svelte';
  import Home from './Home.svelte';
  import Browse from './Browse.svelte';
  import Search from './Search.svelte';
  import MyList from './MyList.svelte';
  import Person from './Person.svelte';
  import Settings from './Settings.svelte';
  import DetailModal from './DetailModal.svelte';

  let { session, onlogout } = $props();

  let mainEl = $state(null);

  let refreshTimer = null;
  function scheduleRefresh() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      ui.refresh++;
    }, 1500);
  }

  // Live server messages: refresh the interface on library changes, and drive
  // the player on remote-control commands aimed at this device.
  function onSocketMessage(type, data) {
    switch (type) {
      case 'Sessions':
      case 'UserDataChanged':
      case 'LibraryChanged':
      case 'RefreshProgress':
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
    const key = `views:${s.userId}`;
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

  function onKey(event) {
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);

    if (event.key === 'Escape') {
      if (ui.detail) {
        closeDetail();
        event.preventDefault();
        return;
      }
      if (player.embedded || player.starting) {
        stopPlayback();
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
      ((event.key === '/' && !typing) ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'))
    ) {
      event.preventDefault();
      if (ui.route.name !== 'search') navigate({ name: 'search', q: '' });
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

    window.addEventListener('keydown', onKey);
    return () => {
      disposed = true;
      window.removeEventListener('keydown', onKey);
      cleanupPlayback();
      stopSocket();
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  });

  // Each route starts at the top of its scroll area.
  $effect(() => {
    const key = ui.route.name === 'library' ? `library:${ui.route.id}` : ui.route.name;
    void key;
    if (mainEl) mainEl.scrollTop = 0;
  });
</script>

<div
  class="flex h-screen w-full overflow-hidden bg-background text-foreground {ui.prefs.reduceMotion
    ? 'reduce-motion'
    : ''}"
>
  {#if ui.sidebarOpen}
    <button
      class="fixed inset-0 z-30 bg-black/60 backdrop-blur-[2px] md:hidden"
      onclick={() => (ui.sidebarOpen = false)}
      aria-label="Close navigation"
    ></button>
  {/if}

  <Sidebar drawerOnly={(ui.prefs.navLayout ?? 'sidebar') === 'navbar'} {session} {onlogout} />

  <div class="relative flex min-w-0 flex-1 flex-col">
    <TopBar
      {session}
      {onlogout}
      overlay={ui.route.name === 'home'}
      mobileOnly={(ui.prefs.navLayout ?? 'sidebar') !== 'navbar'}
    />

    {#if (ui.prefs.navLayout ?? 'sidebar') !== 'navbar' && ui.route.name !== 'search'}
      <button
        type="button"
        onclick={() => {
          navigate({ name: 'search', q: '' });
          setTimeout(requestSearchFocus, 30);
        }}
        title="Search (/)"
        aria-label="Search library"
        class="absolute top-3.5 right-5 z-30 hidden size-9 items-center justify-center rounded-md border backdrop-blur-md transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:inline-flex {ui.route.name === 'home'
          ? 'border-white/15 bg-black/40 text-white/85 hover:bg-white/15 hover:text-white'
          : 'border-border/80 bg-card/85 text-muted-foreground hover:border-input hover:bg-accent hover:text-foreground'}"
      >
        <Icon name="search" class="size-4" />
      </button>
    {/if}

    <main id="main-scroll" bind:this={mainEl} class="relative min-h-0 flex-1 overflow-y-auto">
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
      {:else if ui.route.name === 'person'}
        {#key ui.route.id}
          <Person {session} route={ui.route} />
        {/key}
      {:else if ui.route.name === 'settings'}
        <Settings {session} {onlogout} />
      {:else}
        <Home {session} />
      {/if}
    </main>
  </div>

  <DetailModal {session} />
</div>
