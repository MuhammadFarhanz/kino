<script>
  import { login } from './api.js';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import Input from './ui/Input.svelte';

  let { onlogin } = $props();

  let server = $state(localStorage.getItem('jellyfin.lastServer') ?? '');
  let username = $state('');
  let password = $state('');
  let showPassword = $state(false);
  let loading = $state(false);
  let error = $state('');

  async function submit(event) {
    event.preventDefault();
    error = '';
    if (!server.trim() || !username.trim()) {
      error = 'Enter the server address and username.';
      return;
    }
    loading = true;
    try {
      const session = await login(server, username, password);
      localStorage.setItem('jellyfin.lastServer', session.server);
      onlogin(session);
    } catch (err) {
      const message = err?.message || '';
      error = /failed to fetch|load failed|networkerror/i.test(message)
        ? 'Cannot reach the server. Check the address and that Jellyfin is running.'
        : message || 'Could not sign in. Check the server address.';
    } finally {
      loading = false;
    }
  }
</script>

<main class="relative grid min-h-screen place-items-center overflow-y-auto bg-background px-4 py-10">
  <div class="w-full max-w-sm">
    <div class="mb-8 flex flex-col items-center text-center">
      <div class="grid size-12 place-items-center rounded-md border-2 border-primary bg-background text-primary">
        <Icon name="play" class="size-5" />
      </div>
      <h1 class="mt-5 font-display text-3xl">Kino</h1>
      <p class="mt-1.5 text-sm text-muted-foreground">
        Sign in to your Jellyfin server to browse and watch your library.
      </p>
    </div>

    <form
      class="rounded-lg border bg-card p-6 text-card-foreground"
      onsubmit={submit}
    >
      <div class="flex flex-col gap-4">
        <label class="flex flex-col gap-1.5">
          <span class="label-silk text-muted-foreground">Server address</span>
          <div class="relative">
            <Icon
              name="server"
              class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              class="pl-8"
              bind:value={server}
              placeholder="http://192.168.1.10:8096"
              autocomplete="url"
            />
          </div>
        </label>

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
            Signing in…
          {:else}
            Sign in
          {/if}
        </Button>
      </div>
    </form>

    <p class="mt-6 text-center text-xs text-muted-foreground">
      Self-hosted with Jellyfin. Your data stays on your server.
    </p>
  </div>
</main>
