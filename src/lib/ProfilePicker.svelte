<script>
  import { onMount } from 'svelte';
  import { getPublicUsers, login } from './api.js';
  import { hostOf } from './format.js';
  import {
    PROFILE_COLORS,
    profileColorFor,
    profileIdOf,
    serverKeyOf,
    serverTypeLabel,
    verifyProfilePin
  } from './session.js';
  import { clearProfileWatchHistory, getProfileStats } from './profileData.js';
  import { notify } from './state.svelte.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';

  let {
    baseSession,
    activeProfileId = '',
    profiles = [],
    onselect,
    oncreatelocal,
    onupdateprofile = null,
    onloginuser,
    onremove,
    onchangeserver,
    oncancel = null
  } = $props();

  let publicUsers = $state([]);
  let managing = $state(false);
  let adding = $state(false);
  let editingProfile = $state(null);
  let editName = $state('');
  let editColor = $state('emerald');
  let editPin = $state('');
  let editStats = $state(null);

  let pinPromptProfile = $state(null);
  let pinInput = $state('');

  let newName = $state('');
  let newColor = $state('blue');
  let newPin = $state('');
  let useServerAccount = $state(false);
  let newPassword = $state('');
  let promptUser = $state(null);
  let promptPassword = $state('');
  let busy = $state(false);
  let error = $state('');

  const isMediaBrowser = $derived(
    (baseSession?.type || 'jellyfin') === 'jellyfin' || baseSession?.type === 'emby'
  );

  // Profiles belonging strictly to this server.
  const serverProfiles = $derived(
    profiles.filter((p) => serverKeyOf(p) === serverKeyOf(baseSession))
  );

  // Server users from /Users/Public that aren't already saved in serverProfiles.
  const unsavedUsers = $derived.by(() => {
    const savedUserIds = new Set(
      serverProfiles.filter((p) => !p.isLocalProfile).map((p) => String(p.userId))
    );
    return publicUsers.filter((u) => !savedUserIds.has(String(u.id)));
  });

  onMount(async () => {
    if (baseSession && isMediaBrowser) {
      publicUsers = await getPublicUsers(baseSession);
    }
  });

  function openEditProfile(prof, idx) {
    error = '';
    editingProfile = prof;
    editName = prof.userName || '';
    editColor = profileColorFor(prof, idx).id;
    editPin = prof.pin || '';
    editStats = prof.isLocalProfile ? getProfileStats(profileIdOf(prof)) : null;
  }

  function handleProfileClick(prof, idx) {
    error = '';
    if (managing) {
      openEditProfile(prof, idx);
      return;
    }
    const pid = profileIdOf(prof);
    if (prof.pin && pid !== activeProfileId) {
      pinPromptProfile = prof;
      pinInput = '';
      return;
    }
    onselect(pid, { verified: true });
  }

  function submitProfilePin(event) {
    event.preventDefault();
    if (!pinPromptProfile) return;
    if (!verifyProfilePin(pinPromptProfile, pinInput)) {
      error = 'Incorrect PIN.';
      pinInput = '';
      return;
    }
    const pid = profileIdOf(pinPromptProfile);
    pinPromptProfile = null;
    pinInput = '';
    error = '';
    onselect(pid, { verified: true });
  }

  function submitEditProfile(event) {
    event.preventDefault();
    if (!editingProfile || !onupdateprofile) return;
    error = '';
    try {
      onupdateprofile(profileIdOf(editingProfile), {
        name: editName,
        avatarColor: editColor,
        pin: editPin
      });
      editingProfile = null;
    } catch (err) {
      error = err?.message || 'Could not update profile.';
    }
  }

  function handleClearEditingHistory() {
    if (!editingProfile?.isLocalProfile) return;
    const pid = profileIdOf(editingProfile);
    clearProfileWatchHistory(pid);
    editStats = getProfileStats(pid);
    notify(`Cleared watch history for ${editingProfile.userName}`, 'success');
  }

  function handleDeleteEditingProfile() {
    if (!editingProfile || serverProfiles.length <= 1) return;
    const pid = profileIdOf(editingProfile);
    editingProfile = null;
    onremove(pid);
  }

  async function selectPublicUser(user) {
    error = '';
    if (!user.hasPassword) {
      busy = true;
      try {
        const next = await login(baseSession.server, user.name, '', {
          type: baseSession.type || 'jellyfin'
        });
        onloginuser({ ...next, avatarUrl: user.avatarUrl || null });
      } catch (err) {
        error = err?.message || 'Could not sign in as this user.';
      } finally {
        busy = false;
      }
      return;
    }
    promptUser = user;
    promptPassword = '';
  }

  async function submitPublicUserPassword(event) {
    event.preventDefault();
    if (!promptUser) return;
    error = '';
    busy = true;
    try {
      const next = await login(baseSession.server, promptUser.name, promptPassword, {
        type: baseSession.type || 'jellyfin'
      });
      const avatarUrl = promptUser.avatarUrl || null;
      promptUser = null;
      promptPassword = '';
      onloginuser({ ...next, avatarUrl });
    } catch (err) {
      error = err?.message || 'Wrong password.';
    } finally {
      busy = false;
    }
  }

  async function submitAddProfile(event) {
    event.preventDefault();
    error = '';
    const trimmed = newName.trim();
    if (!trimmed) {
      error = 'Enter a profile name.';
      return;
    }
    if (useServerAccount && isMediaBrowser) {
      busy = true;
      try {
        const next = await login(baseSession.server, trimmed, newPassword, {
          type: baseSession.type || 'jellyfin'
        });
        adding = false;
        newName = '';
        newPassword = '';
        newPin = '';
        useServerAccount = false;
        onloginuser({ ...next, avatarColor: newColor });
      } catch (err) {
        error = err?.message || 'Could not sign in as this user.';
      } finally {
        busy = false;
      }
      return;
    }
    try {
      oncreatelocal({ name: trimmed, color: newColor, pin: newPin || null });
      adding = false;
      newName = '';
      newPassword = '';
      newPin = '';
    } catch (err) {
      error = err?.message || 'Could not create profile.';
    }
  }
</script>

<main class="relative flex min-h-[100dvh] flex-col items-center justify-center overflow-y-auto bg-background px-6 pt-[max(3rem,env(safe-area-inset-top))] pb-[max(3rem,env(safe-area-inset-bottom))] text-foreground">
  {#if oncancel && !adding && !promptUser && !editingProfile && !pinPromptProfile}
    <div class="absolute top-[max(1.25rem,env(safe-area-inset-top))] right-[max(1.25rem,env(safe-area-inset-right))]">
      <Button variant="ghost" size="sm" onclick={oncancel}>
        <Icon name="x" class="size-4" />
        Back
      </Button>
    </div>
  {/if}

  {#if pinPromptProfile}
    <!-- 4-digit PIN lock prompt -->
    {@const palette = profileColorFor(pinPromptProfile)}
    <div class="w-full max-w-xs text-center">
      <div class="mx-auto mb-4 size-24 overflow-hidden rounded-lg border border-border bg-gradient-to-br {palette.bg}">
        {#if pinPromptProfile.avatarUrl}
          <img src={pinPromptProfile.avatarUrl} alt={pinPromptProfile.userName} class="size-full object-cover" />
        {:else}
          <div class="grid size-full place-items-center font-display text-4xl text-white">
            {(pinPromptProfile.userName || 'K').slice(0, 1).toUpperCase()}
          </div>
        {/if}
      </div>
      <h1 class="font-display text-2xl tracking-wide">{pinPromptProfile.userName}</h1>
      <p class="mt-1 text-xs text-muted-foreground">Enter your 4-digit profile PIN</p>

      <form class="mt-6 flex flex-col gap-3 text-left" onsubmit={submitProfilePin}>
        <Input
          type="password"
          inputmode="numeric"
          maxlength={4}
          bind:value={pinInput}
          placeholder="••••"
          class="text-center font-mono text-lg tracking-[0.5em]"
          autocomplete="off"
          autofocus
        />
        {#if error}
          <p class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        {/if}
        <div class="mt-1 flex gap-2">
          <Button
            type="button"
            variant="outline"
            class="flex-1"
            onclick={() => {
              pinPromptProfile = null;
              pinInput = '';
              error = '';
            }}
          >
            Back
          </Button>
          <Button type="submit" class="flex-1" disabled={pinInput.length < 4}>
            Unlock
          </Button>
        </div>
      </form>
    </div>
  {:else if promptUser}
    <!-- Password prompt for another user on the SAME server -->
    <div class="w-full max-w-xs text-center">
      <div class="mx-auto mb-4 size-24 overflow-hidden rounded-lg border border-border bg-gradient-to-br from-sky-500 to-blue-700">
        {#if promptUser.avatarUrl}
          <img src={promptUser.avatarUrl} alt={promptUser.name} class="size-full object-cover" />
        {:else}
          <div class="grid size-full place-items-center font-display text-4xl text-white">
            {promptUser.name.slice(0, 1).toUpperCase()}
          </div>
        {/if}
      </div>
      <h1 class="font-display text-2xl tracking-wide">{promptUser.name}</h1>
      <p class="mt-1 text-xs text-muted-foreground">
        Enter password for {hostOf(baseSession.server)}
      </p>

      <form class="mt-6 flex flex-col gap-3 text-left" onsubmit={submitPublicUserPassword}>
        <Input
          type="password"
          bind:value={promptPassword}
          placeholder="Password"
          autocomplete="current-password"
          autofocus
        />
        {#if error}
          <p class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        {/if}
        <div class="mt-1 flex gap-2">
          <Button
            type="button"
            variant="outline"
            class="flex-1"
            onclick={() => {
              promptUser = null;
              error = '';
            }}
          >
            Back
          </Button>
          <Button type="submit" class="flex-1" disabled={busy}>
            {#if busy}
              <Icon name="loader" class="size-4 animate-spin" />
            {:else}
              Continue
            {/if}
          </Button>
        </div>
      </form>
    </div>
  {:else if editingProfile}
    <!-- Edit Profile screen (Netflix Manage Profiles) -->
    <div class="w-full max-w-sm">
      <h1 class="text-center font-display text-3xl tracking-wide">Edit Profile</h1>
      <p class="mt-1.5 text-center text-xs text-muted-foreground">
        {editingProfile.isLocalProfile
          ? 'Local profile with its own Continue Watching, My List, and settings'
          : `${serverTypeLabel(editingProfile.type)} account · ${hostOf(editingProfile.server)}`}
      </p>

      <form
        class="mt-6 rounded-lg border bg-card p-6 text-card-foreground"
        onsubmit={submitEditProfile}
      >
        <div class="flex flex-col items-center gap-5">
          <div
            class="grid size-24 place-items-center overflow-hidden rounded-lg bg-gradient-to-br {profileColorFor({ avatarColor: editColor }).bg} font-display text-4xl text-white shadow-md"
          >
            {#if editingProfile.avatarUrl}
              <img src={editingProfile.avatarUrl} alt={editName} class="size-full object-cover" />
            {:else}
              {(editName.trim() || 'P').slice(0, 1).toUpperCase()}
            {/if}
          </div>

          <div class="flex items-center gap-2.5">
            {#each PROFILE_COLORS as c (c.id)}
              <button
                type="button"
                class="size-7 rounded-full bg-gradient-to-br {c.bg} transition-transform {editColor === c.id
                  ? 'scale-110 ring-2 ring-foreground ring-offset-2 ring-offset-card'
                  : 'opacity-70 hover:opacity-100'}"
                onclick={() => (editColor = c.id)}
                aria-label={`Color ${c.id}`}
              ></button>
            {/each}
          </div>
        </div>

        <div class="mt-5 flex flex-col gap-3.5">
          <label class="flex flex-col gap-1.5">
            <span class="label-silk text-muted-foreground">Profile name</span>
            <Input
              bind:value={editName}
              placeholder="Profile name"
              autocomplete="off"
              autofocus
            />
          </label>

          <label class="flex flex-col gap-1.5">
            <span class="label-silk text-muted-foreground">Profile PIN (optional, 4 digits)</span>
            <Input
              type="password"
              inputmode="numeric"
              maxlength={4}
              bind:value={editPin}
              placeholder="Leave blank for no PIN"
              autocomplete="off"
            />
          </label>

          {#if editStats}
            <div class="flex items-center justify-between rounded-md border bg-secondary/40 px-3 py-2 text-xs">
              <span class="text-muted-foreground">
                {editStats.watchingCount} in Continue Watching · {editStats.favoriteCount} in My List
              </span>
              {#if editStats.watchingCount > 0}
                <button
                  type="button"
                  onclick={handleClearEditingHistory}
                  class="shrink-0 font-medium text-primary hover:underline"
                >
                  Clear history
                </button>
              {/if}
            </div>
          {/if}

          {#if error}
            <p class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          {/if}

          <div class="mt-1 flex gap-2">
            <Button
              type="button"
              variant="outline"
              class="flex-1"
              onclick={() => {
                editingProfile = null;
                error = '';
              }}
            >
              Cancel
            </Button>
            <Button type="submit" class="flex-1">
              Save
            </Button>
          </div>

          {#if serverProfiles.length > 1}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="mt-1 text-destructive hover:bg-destructive/10 hover:text-destructive"
              onclick={handleDeleteEditingProfile}
            >
              <Icon name="trash" class="size-3.5" />
              Delete Profile
            </Button>
          {/if}
        </div>
      </form>
    </div>
  {:else if adding}
    <!-- Add Profile card (same server, Netflix style) -->
    <div class="w-full max-w-sm">
      <h1 class="text-center font-display text-3xl tracking-wide">Add Profile</h1>
      <p class="mt-1.5 text-center text-xs text-muted-foreground">
        {useServerAccount
          ? `Sign in to another account on ${hostOf(baseSession.server)}`
          : `Each profile gets its own Continue Watching, My List, and preferences`}
      </p>

      <form
        class="mt-6 rounded-lg border bg-card p-6 text-card-foreground"
        onsubmit={submitAddProfile}
      >
        <div class="flex flex-col items-center gap-5">
          <!-- Live avatar preview -->
          <div
            class="grid size-24 place-items-center rounded-lg bg-gradient-to-br {profileColorFor({ avatarColor: newColor }).bg} font-display text-4xl text-white shadow-md"
          >
            {(newName.trim() || 'P').slice(0, 1).toUpperCase()}
          </div>

          <!-- Color swatches -->
          <div class="flex items-center gap-2.5">
            {#each PROFILE_COLORS as c (c.id)}
              <button
                type="button"
                class="size-7 rounded-full bg-gradient-to-br {c.bg} transition-transform {newColor === c.id
                  ? 'scale-110 ring-2 ring-foreground ring-offset-2 ring-offset-card'
                  : 'opacity-70 hover:opacity-100'}"
                onclick={() => (newColor = c.id)}
                aria-label={`Color ${c.id}`}
              ></button>
            {/each}
          </div>
        </div>

        <div class="mt-5 flex flex-col gap-3.5">
          <label class="flex flex-col gap-1.5">
            <span class="label-silk text-muted-foreground">
              {useServerAccount ? 'Server username' : 'Profile name'}
            </span>
            <Input
              bind:value={newName}
              placeholder={useServerAccount ? 'Username on this server' : 'e.g. Kids, Guest, Alex'}
              autocomplete="off"
              autofocus
            />
          </label>

          {#if !useServerAccount}
            <label class="flex flex-col gap-1.5">
              <span class="label-silk text-muted-foreground">Profile PIN (optional, 4 digits)</span>
              <Input
                type="password"
                inputmode="numeric"
                maxlength={4}
                bind:value={newPin}
                placeholder="Leave blank for no PIN"
                autocomplete="off"
              />
            </label>
          {/if}

          {#if isMediaBrowser}
            <label class="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                bind:checked={useServerAccount}
                class="size-3.5 rounded border-border accent-primary"
              />
              <span>Sign in as a different user account on this server</span>
            </label>
          {/if}

          {#if useServerAccount && isMediaBrowser}
            <label class="flex flex-col gap-1.5">
              <span class="label-silk text-muted-foreground">Password (if required)</span>
              <Input
                type="password"
                bind:value={newPassword}
                placeholder="Password"
                autocomplete="current-password"
              />
            </label>
          {/if}

          {#if error}
            <p class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          {/if}

          <div class="mt-1 flex gap-2">
            <Button
              type="button"
              variant="outline"
              class="flex-1"
              onclick={() => {
                adding = false;
                error = '';
              }}
            >
              Cancel
            </Button>
            <Button type="submit" class="flex-1" disabled={busy}>
              {#if busy}
                <Icon name="loader" class="size-4 animate-spin" />
              {:else}
                Save Profile
              {/if}
            </Button>
          </div>
        </div>
      </form>
    </div>
  {:else}
    <!-- Netflix-style "Who's watching?" grid -->
    <div class="w-full max-w-3xl text-center">
      <h1 class="font-display text-4xl tracking-wide sm:text-5xl">
        {managing ? 'Manage Profiles' : "Who's watching?"}
      </h1>
      <p class="mt-2 text-xs text-muted-foreground">
        {managing
          ? 'Select a profile to edit its name, color, PIN, or watch history'
          : `${serverTypeLabel(baseSession.type)} · ${hostOf(baseSession.server)}`}
      </p>

      {#if error}
        <p class="mx-auto mt-4 max-w-sm rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      {/if}

      <div class="mt-10 flex flex-wrap items-start justify-center gap-6 sm:gap-8">
        <!-- Saved profiles on this server -->
        {#each serverProfiles as prof, idx (profileIdOf(prof))}
          {@const pid = profileIdOf(prof)}
          {@const isActive = pid === activeProfileId}
          {@const palette = profileColorFor(prof, idx)}
          <div class="group relative flex w-28 flex-col items-center sm:w-32">
            <button
              type="button"
              disabled={busy}
              onclick={() => handleProfileClick(prof, idx)}
              class="relative size-28 overflow-hidden rounded-lg border-2 transition-all duration-150 outline-none focus-visible:ring-[3px] focus-visible:ring-ring sm:size-32 {isActive
                ? 'border-foreground'
                : 'border-transparent group-hover:scale-105 group-hover:border-foreground/80'}"
            >
              {#if prof.avatarUrl}
                <img src={prof.avatarUrl} alt={prof.userName} class="size-full object-cover" />
              {:else}
                <div
                  class="grid size-full place-items-center bg-gradient-to-br {palette.bg} font-display text-4xl text-white sm:text-5xl"
                >
                  {(prof.userName || 'K').slice(0, 1).toUpperCase()}
                </div>
              {/if}
              {#if managing}
                <span class="absolute inset-0 grid place-items-center bg-black/55">
                  <span class="grid size-10 place-items-center rounded-full border border-white/60 bg-black/40 text-white">
                    <Icon name="settings" class="size-4" />
                  </span>
                </span>
              {:else if prof.pin}
                <span
                  class="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white/90"
                  title="PIN protected"
                >
                  PIN
                </span>
              {/if}
            </button>

            <span class="mt-2.5 w-full truncate text-sm font-medium text-muted-foreground transition-colors group-hover:text-foreground">
              {prof.userName}
            </span>
          </div>
        {/each}

        <!-- Other public users on the same Jellyfin / Emby server -->
        {#if !managing}
          {#each unsavedUsers as user, idx (user.id)}
            {@const palette = profileColorFor(null, serverProfiles.length + idx)}
            <div class="group relative flex w-28 flex-col items-center sm:w-32">
              <button
                type="button"
                disabled={busy}
                onclick={() => selectPublicUser(user)}
                class="relative size-28 overflow-hidden rounded-lg border-2 border-transparent transition-all duration-150 outline-none group-hover:scale-105 group-hover:border-foreground/80 focus-visible:ring-[3px] focus-visible:ring-ring sm:size-32"
              >
                {#if user.avatarUrl}
                  <img src={user.avatarUrl} alt={user.name} class="size-full object-cover" />
                {:else}
                  <div
                    class="grid size-full place-items-center bg-gradient-to-br {palette.bg} font-display text-4xl text-white sm:text-5xl"
                  >
                    {user.name.slice(0, 1).toUpperCase()}
                  </div>
                {/if}
                {#if user.hasPassword}
                  <span
                    class="absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white/90"
                    title="Password required"
                  >
                    PIN
                  </span>
                {/if}
              </button>
              <span class="mt-2.5 w-full truncate text-sm font-medium text-muted-foreground transition-colors group-hover:text-foreground">
                {user.name}
              </span>
            </div>
          {/each}

          <!-- + Add Profile tile -->
          <div class="group flex w-28 flex-col items-center sm:w-32">
            <button
              type="button"
              onclick={() => {
                adding = true;
                error = '';
              }}
              class="grid size-28 place-items-center rounded-lg border-2 border-dashed border-border bg-card/40 text-muted-foreground transition-all duration-150 outline-none group-hover:scale-105 group-hover:border-foreground/70 group-hover:bg-card group-hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring sm:size-32"
              aria-label="Add Profile"
            >
              <span class="text-4xl leading-none font-light">+</span>
            </button>
            <span class="mt-2.5 text-sm font-medium text-muted-foreground transition-colors group-hover:text-foreground">
              Add Profile
            </span>
          </div>
        {/if}
      </div>

      <div class="mt-10 flex flex-wrap items-center justify-center gap-3">
        <Button variant="outline" size="sm" onclick={() => (managing = !managing)}>
          {managing ? 'Done' : 'Manage Profiles'}
        </Button>
        <Button variant="ghost" size="sm" class="text-muted-foreground" onclick={onchangeserver}>
          <Icon name="server" class="size-3.5" />
          Change server
        </Button>
      </div>
    </div>
  {/if}
</main>
