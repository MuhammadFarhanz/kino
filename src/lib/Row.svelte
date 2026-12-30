<script>
  import { onMount } from 'svelte';
  import Icon from './Icon.svelte';
  import Button from './ui/Button.svelte';

  let { title, subtitle = '', count = null, action = null, children } = $props();

  let scroller = $state(null);
  let canLeft = $state(false);
  let canRight = $state(false);

  let rafId = 0;

  function update() {
    if (!scroller) return;
    const nextLeft = scroller.scrollLeft > 4;
    const nextRight = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 4;
    if (canLeft !== nextLeft) canLeft = nextLeft;
    if (canRight !== nextRight) canRight = nextRight;
  }

  function scheduleUpdate() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      update();
    });
  }

  function scrollBy(direction) {
    if (!scroller) return;
    scroller.scrollBy({
      left: direction * Math.max(240, scroller.clientWidth * 0.82),
      behavior: 'smooth'
    });
  }

  onMount(() => {
    update();
    const observer = new MutationObserver(scheduleUpdate);
    observer.observe(scroller, { childList: true });
    const resize = new ResizeObserver(scheduleUpdate);
    resize.observe(scroller);
    const timer = setTimeout(update, 300);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      resize.disconnect();
      clearTimeout(timer);
    };
  });
</script>

<section class="row-contain group/row relative">
  <div class="mb-2 flex items-center justify-between gap-3">
    <div class="flex min-w-0 items-baseline gap-2">
      <h2 class="truncate text-[15px] font-semibold tracking-tight">{title}</h2>
      {#if count != null}
        <span class="font-mono text-[11px] text-muted-foreground tabular-nums">{count}</span>
      {/if}
      {#if subtitle}
        <span class="hidden truncate text-xs text-muted-foreground sm:inline">{subtitle}</span>
      {/if}
    </div>
    <div class="flex shrink-0 items-center gap-1">
      {#if action}
        <Button variant="ghost" size="sm" onclick={action.onclick}>{action.label}</Button>
      {/if}
      {#if canLeft || canRight}
        <Button
          variant="ghost"
          size="icon-sm"
          class="hidden size-7 sm:inline-flex"
          onclick={() => scrollBy(-1)}
          disabled={!canLeft}
          aria-label="Scroll left"
        >
          <Icon name="chevron-left" class="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          class="hidden size-7 sm:inline-flex"
          onclick={() => scrollBy(1)}
          disabled={!canRight}
          aria-label="Scroll right"
        >
          <Icon name="chevron-right" class="size-4" />
        </Button>
      {/if}
    </div>
  </div>

  <div
    bind:this={scroller}
    class="row-scroll -mx-2 flex gap-3 overflow-x-auto overscroll-x-contain px-2 pt-1.5 pb-3 sm:gap-4"
    onscroll={scheduleUpdate}
  >
    {@render children()}
  </div>
</section>
