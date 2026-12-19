<script>
  import { DropdownMenu } from 'bits-ui';
  import { cn } from '../utils.js';
  import Icon from '../Icon.svelte';

  let { items = [], triggerClass = '', align = 'end', children } = $props();

  let open = $state(false);

  function pick(item) {
    open = false;
    item.onSelect?.();
  }
</script>

<DropdownMenu.Root bind:open>
  <DropdownMenu.Trigger
    class={cn(
      'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50',
      triggerClass
    )}
  >
    {@render children?.()}
  </DropdownMenu.Trigger>
  <DropdownMenu.Portal>
    <DropdownMenu.Content
      {align}
      sideOffset={6}
      class="z-[95] min-w-[11.5rem] origin-[var(--bits-dropdown-menu-content-transform-origin)] rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg shadow-black/50 outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
    >
      {#each items as item, index (index)}
        {#if item.separator}
          <DropdownMenu.Separator class="-mx-1 my-1 h-px bg-border" />
        {:else}
          <DropdownMenu.Item
            onSelect={() => pick(item)}
            disabled={item.disabled}
            class={cn(
              'relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] outline-none select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
              item.destructive &&
                'text-destructive data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive'
            )}
          >
            {#if item.icon}
              <Icon name={item.icon} class="size-4" />
            {/if}
            <span class="min-w-0 flex-1 truncate">{item.label}</span>
            {#if item.checked}
              <Icon name="check" class="size-3.5" />
            {/if}
          </DropdownMenu.Item>
        {/if}
      {/each}
    </DropdownMenu.Content>
  </DropdownMenu.Portal>
</DropdownMenu.Root>
