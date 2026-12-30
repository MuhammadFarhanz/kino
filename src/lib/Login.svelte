<script>
  import { login } from './api.js';
  import { hostOf } from './format.js';
  import { profileIdOf, serverTypeLabel } from './session.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';

  let {
    onlogin,
    profiles = [],
    onselectprofile = null,
    onremoveprofile = null,
    oncancel = null
  } = $props();

  const SERVER_TYPES = [
    { id: 'jellyfin', label: 'Jellyfin', placeholder: 'http://192.168.1.10:8096' },
    { id: 'emby', label: 'Emby', placeholder: 'http://192.168.1.10:8096' },
    { id: 'plex', label: 'Plex', placeholder: 'http://192.168.1.10:32400' },
    { id: 'm3u', label: 'M3U', placeholder: 'https://example.com/playlist.m3u8' }
  ];

  let serverType = $state(localStorage.getItem('jellyfin.lastServerType') ?? 'jellyfin');
  let server = $state(localStorage.getItem('jellyfin.lastServer') ?? '');
  let username = $state('');
  let password = $state('');
  let plexToken = $state('');
  let plexAuthMode = $state('token');
  let showPassword = $state(false);
  let loading = $state(false);
  let error = $state('');

  const activeServerMeta = $derived(
    SERVER_TYPES.find((t) => t.id === serverType) ?? SERVER_TYPES[0]
  );

  function selectServerType(id) {
    serverType = id;
    error = '';
  }

  async function submit(event) {
    event.preventDefault();
    error = '';
    if (!server.trim()) {
      error = serverType === 'm3u' ? 'Enter the playlist URL.' : 'Enter the server address.';
      return;
    }
    if ((serverType === 'jellyfin' || serverType === 'emby') && !username.trim()) {
      error = 'Enter the server address and username.';
      return;
    }
    if (serverType === 'plex') {
      if (plexAuthMode === 'token' && !plexToken.trim()) {
        error = 'Enter your X-Plex-Token (or switch to Plex.tv Account).';
        return;
      }
      if (plexAuthMode === 'account' && (!username.trim() || !password)) {
        error = 'Enter your Plex.tv email and password.';
        return;
      }
    }

    loading = true;
    try {
      const session = await login(server, username, password, {
        type: serverType,
        token: serverType === 'plex' && plexAuthMode === 'token' ? plexToken : ''
      });
      localStorage.setItem('jellyfin.lastServer', session.server);
      localStorage.setItem('jellyfin.lastServerType', serverType);
      onlogin(session);
    } catch (err) {
      const message = err?.message || '';
      const label = serverTypeLabel(serverType);
      error = /failed to fetch|load failed|networkerror/i.test(message)
        ? `Cannot reach the server. Check the address and that ${label} is running.`
        : message || 'Could not sign in. Check the server address.';
    } finally {
      loading = false;
    }
  }
</script>

<main class="relative grid min-h-[100dvh] place-items-center overflow-y-auto bg-background px-4 pt-[max(2.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
  <div class="w-full max-w-sm">
    <div class="mb-8 flex flex-col items-center text-center">
      <h1 class="font-display text-4xl tracking-wider">Kino</h1>
      <p class="mt-2 text-sm text-muted-foreground">
        {oncancel
          ? 'Add another profile or server.'
          : 'Connect to Jellyfin, Emby, Plex, or an M3U playlist to watch your library.'}
      </p>
    </div>

    {#if profiles.length > 0 && !oncancel && onselectprofile}
      <div class="mb-5 rounded-lg border bg-card p-4 text-card-foreground">
        <p class="label-silk mb-3 text-muted-foreground">Saved profiles</p>
        <div class="flex flex-col gap-2">
          {#each profiles as prof (profileIdOf(prof))}
            <div class="flex items-center gap-2 rounded-md border bg-background/60 p-2 transition-colors hover:border-primary/40">
              <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none"
                onclick={() => onselectprofile(profileIdOf(prof))}
              >
                <span class="grid size-8 shrink-0 place-items-center rounded-md bg-primary/15 text-xs font-semibold text-primary">
                  {(prof.userName || 'K').slice(0, 1).toUpperCase()}
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-medium">{prof.userName}</span>
                  <span class="block truncate text-[11px] text-muted-foreground">
                    {serverTypeLabel(prof.type)} · {hostOf(prof.server)}
                  </span>
                </span>
              </button>
              {#if onremoveprofile}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="shrink-0 text-muted-foreground hover:text-destructive"
                  onclick={() => onremoveprofile(profileIdOf(prof))}
                  aria-label={`Remove ${prof.userName}`}
                  title="Remove profile"
                >
                  <Icon name="x" class="size-3.5" />
                </Button>
              {/if}
            </div>
          {/each}
        </div>
      </div>
    {/if}

    <form
      class="rounded-lg border bg-card p-6 text-card-foreground"
      onsubmit={submit}
    >
      <div class="flex flex-col gap-4">
        <div class="grid grid-cols-4 gap-1 rounded-md border bg-muted/40 p-1" role="tablist" aria-label="Server type">
          {#each SERVER_TYPES as option (option.id)}
            <button
              type="button"
              role="tab"
              aria-selected={serverType === option.id}
              class="rounded-sm px-2 py-1.5 text-xs font-medium transition-colors {serverType === option.id
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground'}"
              onclick={() => selectServerType(option.id)}
            >
              {option.label}
            </button>
          {/each}
        </div>

        <label class="flex flex-col gap-1.5">
          <span class="label-silk text-muted-foreground">
            {serverType === 'm3u' ? 'Playlist URL' : 'Server address'}
          </span>
          <div class="relative">
            <Icon
              name="server"
              class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              class="pl-8"
              bind:value={server}
              placeholder={activeServerMeta.placeholder}
              autocomplete="url"
            />
          </div>
        </label>

        {#if serverType === 'plex'}
          <div class="flex gap-2 text-xs">
            <button
              type="button"
              class="flex-1 rounded-md border px-2.5 py-1.5 font-medium transition-colors {plexAuthMode === 'token'
                ? 'border-primary/50 bg-primary/10 text-foreground'
                : 'border-border text-muted-foreground hover:text-foreground'}"
              onclick={() => {
                plexAuthMode = 'token';
                error = '';
              }}
            >
              Plex Token
            </button>
            <button
              type="button"
              class="flex-1 rounded-md border px-2.5 py-1.5 font-medium transition-colors {plexAuthMode === 'account'
                ? 'border-primary/50 bg-primary/10 text-foreground'
                : 'border-border text-muted-foreground hover:text-foreground'}"
              onclick={() => {
                plexAuthMode = 'account';
                error = '';
              }}
            >
              Plex.tv Account
            </button>
          </div>

          {#if plexAuthMode === 'token'}
            <label class="flex flex-col gap-1.5">
              <span class="label-silk text-muted-foreground">X-Plex-Token</span>
              <div class="relative">
                <Input
                  class="pr-9"
                  type={showPassword ? 'text' : 'password'}
                  bind:value={plexToken}
                  placeholder="Your Plex token"
                  autocomplete="off"
                />
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                  onclick={() => (showPassword = !showPassword)}
                  aria-label={showPassword ? 'Hide token' : 'Show token'}
                  title={showPassword ? 'Hide token' : 'Show token'}
                >
                  <Icon name={showPassword ? 'eye-off' : 'eye'} class="size-3.5" />
                </Button>
              </div>
            </label>
          {:else}
            <label class="flex flex-col gap-1.5">
              <span class="label-silk text-muted-foreground">Plex email or username</span>
              <div class="relative">
                <Icon
                  name="user"
                  class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input class="pl-8" bind:value={username} placeholder="you@example.com" autocomplete="username" />
              </div>
            </label>

            <label class="flex flex-col gap-1.5">
              <span class="label-silk text-muted-foreground">Password</span>
              <div class="relative">
                <Input
                  class="pr-9"
                  type={showPassword ? 'text' : 'password'}
                  bind:value={password}
                  placeholder="Password"
                  autocomplete="current-password"
                />
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                  onclick={() => (showPassword = !showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  title={showPassword ? 'Hide password' : 'Show password'}
                >
                  <Icon name={showPassword ? 'eye-off' : 'eye'} class="size-3.5" />
                </Button>
              </div>
            </label>
          {/if}
        {:else if serverType === 'm3u'}
          <label class="flex flex-col gap-1.5">
            <span class="label-silk text-muted-foreground">Playlist name (optional)</span>
            <div class="relative">
              <Icon
                name="user"
                class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input class="pl-8" bind:value={username} placeholder="My Playlist" autocomplete="off" />
            </div>
          </label>
        {:else}
          <label class="flex flex-col gap-1.5">
            <span class="label-silk text-muted-foreground">Username</span>
            <div class="relative">
              <Icon
                name="user"
                class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input class="pl-8" bind:value={username} placeholder="Username" autocomplete="username" />
            </div>
          </label>

          <label class="flex flex-col gap-1.5">
            <span class="label-silk text-muted-foreground">Password</span>
            <div class="relative">
              <Input
                class="pr-9"
                type={showPassword ? 'text' : 'password'}
                bind:value={password}
                placeholder="Password"
                autocomplete="current-password"
              />
              <Button
                variant="ghost"
                size="icon-xs"
                class="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                onclick={() => (showPassword = !showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                title={showPassword ? 'Hide password' : 'Show password'}
              >
                <Icon name={showPassword ? 'eye-off' : 'eye'} class="size-3.5" />
              </Button>
            </div>
          </label>
        {/if}

        {#if error}
          <p
            class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
            role="alert"
          >
            {error}
          </p>
        {/if}

        <Button type="submit" class="mt-1 w-full" disabled={loading}>
          {#if loading}
            <Icon name="loader" class="size-4 animate-spin" />
            Connecting…
          {:else}
            {serverType === 'm3u' ? 'Load playlist' : 'Sign in'}
          {/if}
        </Button>

        {#if oncancel}
          <Button type="button" variant="ghost" class="w-full" onclick={oncancel}>
            Cancel
          </Button>
        {/if}
      </div>
    </form>

    <p class="mt-6 text-center text-xs text-muted-foreground">
      Self-hosted media client for Jellyfin, Emby, Plex &amp; M3U. Your data stays yours.
    </p>
  </div>
</main>
