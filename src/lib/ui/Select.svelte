<script>
  import { cn } from '../utils.js';
  import Icon from '../Icon.svelte';

  let {
    value = $bindable(''),
    options = [],
    placeholder = '',
    onValueChange,
    class: className = '',
    'aria-label': ariaLabel = '',
    ...rest
  } = $props();

  function handleChange(event) {
    const next = event.currentTarget.value;
    value = next;
    onValueChange?.(next);
  }
</script>

<div class={cn('relative inline-flex', className)}>
  <select
    bind:value
    onchange={handleChange}
    aria-label={ariaLabel}
    class="h-8 w-full cursor-pointer appearance-none rounded-md border border-input bg-card pr-8 pl-2.5 text-xs font-semibold text-foreground transition-colors outline-none hover:bg-accent/50 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
    {...rest}
  >
    {#if placeholder !== ''}
      <option value="">{placeholder}</option>
    {/if}
    {#each options as option (option.value)}
      <option value={option.value}>{option.label}</option>
    {/each}
  </select>
  <Icon
    name="chevron-down"
    class="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-muted-foreground"
  />
</div>
