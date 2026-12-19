<script>
  import { cn } from '../utils.js';

  let { items = [], value = $bindable(''), onValueChange, class: className = '' } = $props();

  function select(next) {
    value = next;
    onValueChange?.(next);
  }
</script>

<div
  class={cn(
    'inline-flex h-9 w-fit items-center justify-center rounded-md border border-border bg-card p-[3px] text-muted-foreground',
    className
  )}
  role="tablist"
>
  {#each items as item (item.value)}
    <button
      type="button"
      role="tab"
      aria-selected={value === item.value}
      class={cn(
        'inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-sm border border-transparent px-3 py-1 text-xs font-semibold whitespace-nowrap transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
        value === item.value
          ? 'bg-foreground text-background'
          : 'text-muted-foreground hover:text-foreground'
      )}
      onclick={() => select(item.value)}
    >
      {item.label}
      {#if item.count != null}
        <span class="text-[10px] text-muted-foreground tabular-nums">{item.count}</span>
      {/if}
    </button>
  {/each}
</div>
