<script>
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';
  import { isAndroid } from './tauri.js';
  import {
    updates,
    installUpdate,
    restartApp,
    dismissUpdate,
    openReleasePage
  } from './updates.svelte.js';

  const visible = $derived(
    ['available', 'downloading', 'installing', 'ready'].includes(updates.status) &&
      updates.version &&
      updates.dismissedVersion !== updates.version
  );

  const percent = $derived(
    typeof updates.progress === 'number' ? Math.max(0, Math.min(100, updates.progress)) : null
  );
</script>

{#if visible}
  <div
    class="fixed top-[calc(1rem+env(safe-area-inset-top))] left-1/2 z-[120] flex w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 items-start gap-3 rounded-xl border bg-popover px-4 py-3 text-popover-foreground shadow-xl shadow-black/40"
    role="status"
  >
    <span class="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
      <Icon name="download" class="size-4" />
    </span>
    <div class="min-w-0 flex-1">
      {#if updates.status === 'available'}
        <p class="text-sm font-semibold">Kino {updates.version} is available</p>
        <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          {updates.canAutoInstall
            ? 'Update in place without downloading from the release page.'
            : 'Download the new release from GitHub.'}
        </p>
      {:else if updates.status === 'downloading'}
        <p class="text-sm font-semibold">Downloading Kino {updates.version}…</p>
        <p class="mt-0.5 text-xs text-muted-foreground">
          {percent != null ? `${percent}%` : 'Downloading update…'}
        </p>
      {:else if updates.status === 'installing'}
        <p class="text-sm font-semibold">Installing Kino {updates.version}…</p>
        <p class="mt-0.5 text-xs text-muted-foreground">This only takes a moment.</p>
      {:else if updates.status === 'ready'}
        <p class="text-sm font-semibold">
          {isAndroid ? `Kino ${updates.version} is ready to install` : `Kino ${updates.version} is installed`}
        </p>
        <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          {isAndroid
            ? 'Confirm the install prompt to finish updating.'
            : 'Restart Kino to use the new version.'}
        </p>
      {/if}

      {#if updates.status === 'downloading' || updates.status === 'installing'}
        <div class="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          {#if percent != null}
            <div
              class="h-full rounded-full bg-primary transition-[width] duration-300"
              style="width: {percent}%"
            ></div>
          {:else}
            <div class="h-full w-1/3 animate-pulse rounded-full bg-primary/70"></div>
          {/if}
        </div>
      {/if}

      {#if updates.error}
        <p class="mt-1.5 text-xs text-destructive">{updates.error}</p>
      {/if}

      <div class="mt-2.5 flex flex-wrap items-center gap-2">
        {#if updates.status === 'available'}
          <Button size="sm" onclick={installUpdate}>
            {updates.canAutoInstall ? (updates.error ? 'Retry' : 'Update') : 'Download'}
          </Button>
          {#if updates.canAutoInstall && updates.error}
            <Button size="sm" variant="outline" onclick={() => openReleasePage()}>
              <Icon name="external-link" class="size-3.5" />
              GitHub
            </Button>
          {/if}
          <Button size="sm" variant="ghost" onclick={dismissUpdate}>Later</Button>
        {:else if updates.status === 'ready'}
          {#if isAndroid}
            <Button size="sm" onclick={installUpdate}>Install</Button>
          {:else}
            <Button size="sm" onclick={restartApp}>Restart</Button>
          {/if}
          <Button size="sm" variant="ghost" onclick={dismissUpdate}>Later</Button>
        {/if}
      </div>
    </div>
    {#if updates.status === 'available' || updates.status === 'ready'}
      <button
        type="button"
        class="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground"
        onclick={dismissUpdate}
        aria-label="Dismiss update"
      >
        <Icon name="x" class="size-3.5" />
      </button>
    {/if}
  </div>
{/if}
