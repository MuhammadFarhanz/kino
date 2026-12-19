<script>
  import { player, stopPlayback } from './playback.svelte.js';
  import { episodeCode, formatRuntime } from './format.js';

  const item = $derived(player.item);
  const backdrop = $derived(player.backdrop);
  const eyebrow = $derived.by(() => {
    if (!item) return 'Starting playback';
    const parts = ['Starting playback'];
    if (item.Type === 'Episode') {
      const code = episodeCode(item);
      if (item.SeriesName) parts.push(`${item.SeriesName} · ${code}`);
      else if (code) parts.push(code);
    } else if (item.ProductionYear) {
      parts.push(String(item.ProductionYear));
    }
    const rt = formatRuntime(item.RunTimeTicks);
    if (rt) parts.push(rt);
    return parts.join('  ·  ');
  });
</script>

{#if player.starting && item}
  <div
    class="animate-fade-in fixed inset-0 z-[70] flex items-center justify-center overflow-hidden bg-background"
    role="status"
    aria-live="polite"
  >
    {#if backdrop}
      <img
        src={backdrop}
        alt=""
        class="pointer-events-none absolute inset-0 size-full scale-105 object-cover opacity-20 blur-xl"
      />
      <div
        class="pointer-events-none absolute inset-0"
        style="background: radial-gradient(circle at 50% 45%, color-mix(in srgb, var(--background) 40%, transparent) 0%, var(--background) 78%);"
      ></div>
    {/if}

    <div
      class="relative flex w-full max-w-lg flex-col items-center border-y border-border/80 px-8 py-11 text-center"
    >
      <div class="relative size-9">
        <div class="absolute inset-0 rounded-full border-[2.5px] border-foreground/12"></div>
        <div
          class="absolute inset-0 animate-spin rounded-full border-[2.5px] border-transparent border-t-primary"
        ></div>
      </div>

      <p class="label-silk mt-6 text-primary/90">{eyebrow}</p>
      <h2 class="display-title mt-3 text-4xl text-foreground sm:text-5xl">{item.Name}</h2>

      <div class="mt-7 h-[2.5px] w-48 overflow-hidden rounded-full bg-foreground/10">
        <div class="player-scan-bar h-full w-1/3 rounded-full bg-primary"></div>
      </div>

      <button
        type="button"
        onclick={stopPlayback}
        class="mt-6 inline-flex items-center gap-2 rounded-md border border-border bg-card/70 px-3 py-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
      >
        <kbd class="rounded-sm bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-foreground">
          ESC
        </kbd>
        <span>Cancel playback</span>
      </button>
    </div>
  </div>
{/if}

<style>
  @keyframes player-scan {
    0% {
      transform: translateX(-110%);
    }
    50% {
      transform: translateX(210%);
    }
    100% {
      transform: translateX(-110%);
    }
  }
  .player-scan-bar {
    animation: player-scan 1.9s ease-in-out infinite;
  }
</style>
