<script>
  import { Dialog } from 'bits-ui';
  import Icon from '../Icon.svelte';
  import Button from '../ui/Button.svelte';
  import Switch from '../ui/Switch.svelte';

  let {
    open = false,
    shelfPrefs = [],
    shelfMetaById = {},
    onclose,
    ontoggle,
    onmove,
    onreorder,
    onreset
  } = $props();

  let draggingShelfId = $state('');
  let dragOverShelfId = $state('');
</script>

<Dialog.Root
  {open}
  onOpenChange={(next) => {
    if (!next) onclose?.();
  }}
>
  <Dialog.Portal>
    {#if open}
      <Dialog.Overlay class="animate-fade-in fixed inset-0 z-50 bg-black/80" />
      <Dialog.Content
        class="fixed top-1/2 left-1/2 z-[51] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-border bg-background shadow-2xl shadow-black/75 outline-none"
      >
        <Dialog.Title class="sr-only">Customize Discover Rows</Dialog.Title>
        <Dialog.Description class="sr-only">
          Drag rows or use the up and down arrows to reorder Discover shelves.
        </Dialog.Description>

        <div class="flex items-center justify-between gap-3 border-b border-border bg-card px-4 py-3">
          <div>
            <h3 class="text-sm font-semibold">Customize Discover Rows</h3>
            <p class="text-[11px] text-muted-foreground">
              Drag rows or use arrows to reorder. Changes apply immediately.
            </p>
          </div>
          <Button size="icon-xs" variant="ghost" onclick={() => onclose?.()} aria-label="Close">
            <Icon name="x" class="size-4" />
          </Button>
        </div>

        <div class="max-h-[64vh] space-y-1.5 overflow-y-auto p-3.5">
          {#each shelfPrefs as entry, idx (entry.id)}
            {@const meta = shelfMetaById[entry.id]}
            {@const isDragOver = dragOverShelfId === entry.id && draggingShelfId !== entry.id}
            <div
              role="listitem"
              draggable="true"
              ondragstart={() => (draggingShelfId = entry.id)}
              ondragover={(e) => {
                e.preventDefault();
                dragOverShelfId = entry.id;
              }}
              ondragleave={() => {
                if (dragOverShelfId === entry.id) dragOverShelfId = '';
              }}
              ondrop={(e) => {
                e.preventDefault();
                onreorder?.(draggingShelfId, entry.id);
                draggingShelfId = '';
                dragOverShelfId = '';
              }}
              ondragend={() => {
                draggingShelfId = '';
                dragOverShelfId = '';
              }}
              class="flex items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors {isDragOver
                ? 'border-primary bg-primary/10'
                : entry.enabled
                  ? 'border-border bg-card'
                  : 'border-border/50 bg-card/40 opacity-60'}"
            >
              <span
                class="flex shrink-0 cursor-grab items-center gap-1.5 text-muted-foreground active:cursor-grabbing"
                title="Drag to reorder"
              >
                <Icon name="menu" class="size-3.5 opacity-60" />
                <span class="w-4 text-center font-mono text-[10px] tabular-nums">{idx + 1}</span>
              </span>

              <div class="min-w-0 flex-1">
                <p class="truncate text-xs font-medium text-foreground">{meta?.title ?? entry.id}</p>
              </div>

              <div class="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onclick={() => onmove?.(entry.id, -1)}
                  disabled={idx === 0}
                  title="Move up"
                  aria-label="Move {meta?.title} up"
                  class="grid size-6 place-items-center rounded border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground disabled:opacity-25"
                >
                  <Icon name="chevron-up" class="size-3.5" />
                </button>
                <button
                  type="button"
                  onclick={() => onmove?.(entry.id, 1)}
                  disabled={idx >= shelfPrefs.length - 1}
                  title="Move down"
                  aria-label="Move {meta?.title} down"
                  class="grid size-6 place-items-center rounded border border-transparent text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground disabled:opacity-25"
                >
                  <Icon name="chevron-down" class="size-3.5" />
                </button>
                <Switch
                  checked={entry.enabled}
                  onchange={(v) => ontoggle?.(entry.id, v)}
                  aria-label="Toggle {meta?.title}"
                />
              </div>
            </div>
          {/each}
        </div>

        <div class="flex items-center justify-between gap-2 border-t border-border bg-card px-4 py-3">
          <Button size="sm" variant="ghost" onclick={() => onreset?.()}>
            Reset Defaults
          </Button>
          <Button size="sm" onclick={() => onclose?.()}>
            Done
          </Button>
        </div>
      </Dialog.Content>
    {/if}
  </Dialog.Portal>
</Dialog.Root>
