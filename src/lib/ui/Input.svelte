<script>
  import { cn } from '../utils.js';

  let { class: className = '', value = $bindable(''), ref = $bindable(null), ...rest } = $props();
</script>

<input
  bind:this={ref}
  bind:value
  class={cn(
    'flex h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-sm transition-[color,box-shadow] outline-none selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40',
    className
  )}
  {...rest}
/>
