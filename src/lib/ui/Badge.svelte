<script>
  import { cn } from '../utils.js';

  let { variant = 'default', class: className = '', children } = $props();

  const variants = {
    default: 'border-transparent bg-primary text-primary-foreground',
    secondary: 'border-transparent bg-secondary text-secondary-foreground',
    outline: 'text-foreground',
    destructive: 'border-transparent bg-destructive/15 text-destructive'
  };
</script>

<span
  class={cn(
    'inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-sm border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap transition-colors [&>svg]:size-3',
    variants[variant] ?? variants.default,
    className
  )}
>
  {@render children?.()}
</span>
