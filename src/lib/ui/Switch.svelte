<script>
  import { cn } from '../utils.js';

  let { checked = $bindable(false), class: className = '', onchange, ...rest } = $props();

  function toggle() {
    checked = !checked;
    onchange?.(checked);
  }
</script>

<button
  type="button"
  role="switch"
  aria-checked={checked}
  onclick={toggle}
  class={cn(
    'inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
    checked ? 'bg-primary' : 'bg-input',
    className
  )}
  {...rest}
>
  <span
    class={cn(
      'pointer-events-none block size-4 rounded-full bg-foreground shadow-sm transition-transform',
      checked ? 'translate-x-4 bg-primary-foreground' : 'translate-x-0.5 bg-muted-foreground'
    )}
  ></span>
</button>
