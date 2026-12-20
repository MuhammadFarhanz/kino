<script>
  import Login from './lib/Login.svelte';
  import Shell from './lib/Shell.svelte';
  import Icon from './lib/Icon.svelte';
  import PlayerOverlay from './lib/PlayerOverlay.svelte';
  import PlayerHud from './lib/PlayerHud.svelte';
  import { loadSession, saveSession, clearSession } from './lib/session.js';
  import { ui, dismissToast } from './lib/state.svelte.js';
  import { player } from './lib/playback.svelte.js';
  import { DEFAULT_THEME } from './lib/themes.js';

  let session = $state(loadSession());

  const hideShell = $derived(player.starting || (player.embedded && !player.standalone));

  function handleLogin(next) {
    session = next;
    saveSession(next);
  }

  function handleLogout() {
    clearSession();
    session = null;
  }

  $effect(() => {
    document.documentElement.dataset.theme = ui.prefs.theme ?? DEFAULT_THEME;
  });
</script>

{#if session}
  <div class:hidden={hideShell}>
    <Shell {session} onlogout={handleLogout} />
  </div>
{:else}
  <Login onlogin={handleLogin} />
{/if}

{#if player.starting}
  <PlayerOverlay />
{/if}

<PlayerHud inline={true} />

<!-- Toasts -->
<div
  class="pointer-events-none fixed right-4 bottom-4 z-[100] flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2"
  aria-live="polite"
>
  {#each ui.toasts as toast (toast.id)}
    <div
      class="animate-toast-in pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-popover px-3.5 py-3 text-[13px] leading-snug text-popover-foreground shadow-lg shadow-black/40"
      role="status"
    >
      <span class="mt-0.5 shrink-0">
        {#if toast.tone === 'success'}
          <Icon name="circle-check" class="size-4 text-emerald-400" />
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
