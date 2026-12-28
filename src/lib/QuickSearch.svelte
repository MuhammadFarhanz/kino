<script>
  import { ui, navigate } from './state.svelte.js';
  import Icon from './Icon.svelte';
  import Input from './ui/Input.svelte';

  let { placeholder = 'Search library…', onSurface = false } = $props();

  let open = $state(false);
  let draft = $state('');
  let inputEl = $state(null);
  let timer = null;

  function clearTimer() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function expand() {
    open = true;
    requestAnimationFrame(() => {
      inputEl?.focus();
      inputEl?.select();
    });
  }

  function collapse() {
    clearTimer();
    open = false;
    draft = '';
  }

  function commit(value) {
    clearTimer();
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return;
    open = false;
    draft = '';
    navigate({ name: 'search', q: trimmed });
  }

  function onInput(event) {
    const value = event.currentTarget.value;
    draft = value;
    clearTimer();
    if (value.trim()) {
      timer = setTimeout(() => {
        timer = null;
        if (draft.trim()) commit(draft);
      }, 500);
    }
  }

  function onKeydown(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit(draft);
      return;
    }
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (draft) {
        clearTimer();
        draft = '';
        inputEl?.focus();
      } else {
        collapse();
        inputEl?.blur();
      }
    }
  }

  function onBlur() {
    if (!draft.trim()) collapse();
  }

  let lastFocusTick = ui.focusSearchTick;
  $effect(() => {
    const tick = ui.focusSearchTick;
    if (tick === lastFocusTick) return;
    lastFocusTick = tick;
    expand();
  });

  $effect(() => () => clearTimer());
</script>

{#if open}
  <div class="relative flex w-52 items-center sm:w-64">
    <Icon
      name="search"
      class="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 {onSurface
        ? 'text-white/60'
        : 'text-muted-foreground'}"
    />
    <Input
      bind:ref={inputEl}
      value={draft}
      oninput={onInput}
      onkeydown={onKeydown}
      onblur={onBlur}
      type="text"
      {placeholder}
      autocomplete="off"
      spellcheck="false"
      aria-label={placeholder}
      class="h-8 pr-7 pl-8 text-xs {onSurface
        ? 'border-white/20 bg-black/75 text-white placeholder:text-white/50 focus-visible:border-white/35 focus-visible:ring-white/15'
        : 'border-border/80 bg-card shadow-sm focus-visible:border-ring/50 focus-visible:ring-ring/25'}"
    />
    {#if draft}
      <button
        type="button"
        class="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded-sm transition-colors {onSurface
          ? 'text-white/70 hover:bg-white/10 hover:text-white'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
        onmousedown={(e) => e.preventDefault()}
        onclick={() => {
          clearTimer();
          draft = '';
          inputEl?.focus();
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
    onclick={expand}
    title="Search (/)"
    aria-label="Search library"
    class="inline-flex size-8 items-center justify-center rounded-md border transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 {onSurface
      ? 'border-white/15 bg-black/60 text-white/85 hover:bg-white/15 hover:text-white'
      : 'border-border/80 bg-card text-muted-foreground hover:border-input hover:bg-accent hover:text-foreground'}"
  >
    <Icon name="search" class="size-4" />
  </button>
{/if}
