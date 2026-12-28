<script>
  import { cn } from '../utils.js';

  let {
    variant = 'default',
    size = 'default',
    class: className = '',
    type = 'button',
    children,
    ...rest
  } = $props();

  const variants = {
    default: 'bg-primary text-primary-foreground hover:bg-primary/90',
    destructive: 'bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90',
    outline: 'border border-input bg-transparent hover:bg-accent hover:text-accent-foreground',
    secondary: 'bg-secondary text-secondary-foreground hover:bg-accent',
    ghost: 'hover:bg-accent hover:text-accent-foreground',
    link: 'text-primary underline-offset-4 hover:underline'
  };

  const sizes = {
    default: 'h-9 px-4 py-2',
    sm: 'h-8 gap-1.5 px-3 text-xs',
    lg: 'h-10 px-6',
    icon: 'size-9',
    'icon-sm': 'size-8',
    'icon-xs': 'size-7'
  };
</script>

<button
  {type}
  class={cn(
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-semibold whitespace-nowrap transition-all outline-none active:translate-y-px focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    variants[variant] ?? variants.default,
    sizes[size] ?? sizes.default,
    className
  )}
  {...rest}
>
  {@render children?.()}
</button>
