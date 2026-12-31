<script>
  import { onMount } from 'svelte';
  import Login from './lib/Login.svelte';
  import ProfilePicker from './lib/ProfilePicker.svelte';
  import Shell from './lib/Shell.svelte';
  import Icon from './lib/Icon.svelte';
  import PlayerOverlay from './lib/PlayerOverlay.svelte';
  import PlayerHud from './lib/PlayerHud.svelte';
  import WebPlayer from './lib/WebPlayer.svelte';
  import { useWebPlayer } from './lib/tauri.js';
  import {
    loadSession,
    loadProfiles,
    loadServerProfiles,
    upsertProfile,
    createLocalProfile,
    updateProfile,
    switchProfile,
    removeProfile,
    clearSession,
    profileIdOf
  } from './lib/session.js';
  import {
    ui,
    back,
    navigate,
    closeDetail,
    dismissToast,
    notify,
    resetSessionState,
    loadProfilePrefs,
    setActiveProfile
  } from './lib/state.svelte.js';
  import { player, stopPlayback, handleWebPlayerBack } from './lib/playback.svelte.js';
  import { stopSocket } from './lib/socket.js';
  import { DEFAULT_THEME } from './lib/themes.js';
  import UpdateBanner from './lib/UpdateBanner.svelte';
  import { initUpdates } from './lib/updates.svelte.js';

  onMount(() => {
    initUpdates();
    window.__kinoHandleBack = () => {
      if (player.web && handleWebPlayerBack()) return true;
      if (player.starting) {
        stopPlayback();
        return true;
      }
      if (ui.detail) {
        closeDetail();
        return true;
      }
      if (document.querySelector('[role="dialog"]')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return true;
      }
      if (showProfilePicker) {
        showProfilePicker = false;
        return true;
      }
      if (ui.sidebarOpen) {
        ui.sidebarOpen = false;
        return true;
      }
      if (back()) return true;
      if (ui.route.name !== 'home') {
        navigate({ name: 'home' }, { reset: true });
        return true;
      }
      return false;
    };
    return () => {
      delete window.__kinoHandleBack;
    };
  });

  let profiles = $state(loadProfiles());
  let session = $state(loadSession());
  let showProfilePicker = $state(Boolean(session && loadServerProfiles(session).length > 1));
  let changingServer = $state(false);

  if (session) {
    setActiveProfile(session);
    loadProfilePrefs(profileIdOf(session));
  }

  const hideShell = $derived(player.starting || (player.embedded && !player.standalone));

  function activateProfile(nextSession, nextProfiles, announce = false) {
    stopPlayback();
    stopSocket();
    resetSessionState();
    setActiveProfile(nextSession);
    loadProfilePrefs(profileIdOf(nextSession));
    session = nextSession;
    profiles = nextProfiles;
    showProfilePicker = false;
    changingServer = false;
    if (announce) {
      notify(`Switched to ${nextSession.userName || 'profile'}`, 'info');
    }
  }

  function handleLogin(next) {
    const res = upsertProfile(next);
    activateProfile(res.session, res.profiles, false);
  }

  function handleSelectProfile(profileId, { verified = false } = {}) {
    if (session && profileIdOf(session) === profileId) {
      showProfilePicker = false;
      return;
    }
    const target = loadProfiles().find((p) => profileIdOf(p) === profileId);
    if (!target) return;
    if (target.pin && !verified) {
      showProfilePicker = true;
      return;
    }
    const switched = switchProfile(profileId);
    if (!switched) return;
    activateProfile(switched, loadProfiles(), true);
  }

  function handleCreateLocalProfile({ name, color, pin }) {
    if (!session) return;
    const res = createLocalProfile(session, { name, color, pin });
    activateProfile(res.session, res.profiles, true);
  }

  function handleUpdateProfile(profileId, patch) {
    const res = updateProfile(profileId, patch);
    if (!res) return;
    profiles = res.profiles;
    if (session && profileIdOf(session) === profileId) {
      session = res.profile;
      setActiveProfile(session);
    }
    notify(`Updated profile “${res.profile.userName}”`, 'success');
  }

  function handleRemoveProfile(profileId) {
    const wasActive = session && profileIdOf(session) === profileId;
    profiles = removeProfile(profileId);
    if (wasActive) {
      stopPlayback();
      stopSocket();
      resetSessionState();
      if (profiles.length > 0) {
        const next = switchProfile(profileIdOf(profiles[0]));
        setActiveProfile(next);
        loadProfilePrefs(profileIdOf(next));
        session = next;
      } else {
        setActiveProfile(null);
        session = null;
        showProfilePicker = false;
      }
    }
  }

  function handleOpenProfilePicker() {
    showProfilePicker = true;
    changingServer = false;
  }

  function handleChangeServer() {
    stopPlayback();
    stopSocket();
    resetSessionState();
    clearSession();
    session = null;
    showProfilePicker = false;
    changingServer = true;
  }

  $effect(() => {
    document.documentElement.dataset.theme = ui.prefs.theme ?? DEFAULT_THEME;
  });
</script>

{#if session && !showProfilePicker && !changingServer}
  {#key profileIdOf(session)}
    <div class:hidden={hideShell}>
      <Shell
        {session}
        {profiles}
        onlogout={handleChangeServer}
        onswitchprofile={handleSelectProfile}
        onopenprofiles={handleOpenProfilePicker}
        onremoveprofile={handleRemoveProfile}
      />
    </div>
  {/key}
{:else if session && showProfilePicker}
  <ProfilePicker
    baseSession={session}
    activeProfileId={profileIdOf(session)}
    {profiles}
    onselect={handleSelectProfile}
    oncreatelocal={handleCreateLocalProfile}
    onupdateprofile={handleUpdateProfile}
    onloginuser={handleLogin}
    onremove={handleRemoveProfile}
    onchangeserver={handleChangeServer}
    oncancel={() => (showProfilePicker = false)}
  />
{:else}
  <Login
    onlogin={handleLogin}
    {profiles}
    onselectprofile={handleSelectProfile}
    onremoveprofile={handleRemoveProfile}
  />
{/if}

{#if player.starting}
  <PlayerOverlay />
{/if}

{#if useWebPlayer}
  <WebPlayer />
{:else}
  <PlayerHud inline={true} />
{/if}

<UpdateBanner />

<!-- Toasts -->
<div
  class="pointer-events-none fixed right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[100] flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2 md:bottom-4"
  aria-live="polite"
>
  {#each ui.toasts as toast (toast.id)}
    <div
      class="animate-toast-in pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-popover px-3.5 py-3 text-[13px] leading-snug text-popover-foreground shadow-lg shadow-black/40"
      role="status"
    >
      <span class="mt-0.5 shrink-0">
        {#if toast.tone === 'success'}
          <Icon name="circle-check" class="size-4 text-success" />
        {:else if toast.tone === 'error'}
          <Icon name="circle-x" class="size-4 text-destructive" />
        {:else}
          <Icon name="info" class="size-4 text-muted-foreground" />
        {/if}
      </span>
      <p class="min-w-0 flex-1">{toast.message}</p>
      <button
        class="grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground"
        onclick={() => dismissToast(toast.id)}
        aria-label="Dismiss notification"
      >
        <Icon name="x" class="size-3.5" />
      </button>
    </div>
  {/each}
</div>
