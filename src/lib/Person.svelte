<script>
  import { getItems } from './api.js';
  import { withUserData } from './state.svelte.js';
  import Icon from './Icon.svelte';
  import MediaCard from './MediaCard.svelte';

  let { session, route } = $props();

  let items = $state([]);
  let loading = $state(true);
  let error = $state('');
  let loadSeq = 0;

  const avatar = $derived(
    route.imageTag
      ? `${session.server}/Items/${route.id}/Images/Primary?tag=${route.imageTag}&maxWidth=320&quality=80`
      : null
  );
  const rendered = $derived(items.map(withUserData));
  const initial = $derived((route.personName ?? '?').slice(0, 1).toUpperCase());

  async function load() {
    const seq = ++loadSeq;
    loading = true;
    error = '';
    try {
      const data = await getItems(session, '', {
        personIds: route.id,
        includeItemTypes: 'Movie,Series',
        recursive: true,
        sortBy: 'PremiereDate',
        sortOrder: 'Descending',
        limit: 80,
        fields: 'PrimaryImageAspectRatio,Overview,SeriesInfo,Genres'
      });
      if (seq !== loadSeq) return;
      items = data?.Items ?? [];
    } catch (err) {
      if (seq !== loadSeq) return;
      error = `Could not load titles: ${err?.message ?? err}`;
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  $effect(() => {
    const id = route.id;
    if (!session || !id) return;
    void id;
    load();
  });
</script>

<div class="mx-auto max-w-[1440px] px-5 py-5 pb-16 md:px-8 md:py-6">
  <div class="mb-6 flex items-center gap-4">
    <div class="grid size-20 shrink-0 place-items-center overflow-hidden rounded-lg border bg-card text-2xl font-semibold text-muted-foreground">
      {#if avatar}
        <img src={avatar} alt="" class="h-full w-full object-cover" />
      {:else}
        {initial}
      {/if}
    </div>
    <div class="min-w-0">
      <p class="label-silk text-primary">Person</p>
      <h2 class="mt-1.5 truncate font-display text-3xl sm:text-4xl">{route.personName}</h2>
      {#if !loading && !error}
        <p class="mt-1 text-xs text-muted-foreground">
          {rendered.length} {rendered.length === 1 ? 'title' : 'titles'}
        </p>
      {/if}
    </div>
  </div>

  {#if loading && items.length === 0}
    <div class="grid grid-cols-2 gap-x-3 gap-y-4 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10">
      {#each Array(8) as _, i (i)}
        <div>
          <div class="skeleton aspect-[2/3] w-full rounded-md"></div>
          <div class="skeleton mt-2 h-3.5 w-3/4 rounded-sm"></div>
        </div>
      {/each}
    </div>
  {:else if error && items.length === 0}
    <div class="mx-auto mt-16 max-w-sm rounded-lg border border-destructive/30 bg-card p-6 text-center">
      <Icon name="circle-x" class="mx-auto size-8 text-destructive" />
      <p class="mt-3 text-sm text-muted-foreground">{error}</p>
    </div>
  {:else if rendered.length === 0}
    <div class="grid place-items-center py-24 text-center">
      <div class="max-w-sm">
        <div class="mx-auto grid size-12 place-items-center rounded-lg border bg-card text-muted-foreground">
          <Icon name="user" class="size-5" />
        </div>
        <p class="mt-4 text-sm font-medium">No titles found</p>
        <p class="mt-1 text-xs leading-relaxed text-muted-foreground">
          Nothing in your libraries lists this person yet.
        </p>
      </div>
    </div>
  {:else}
    <div class="grid grid-cols-2 gap-x-3 gap-y-4 min-[420px]:grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 2xl:grid-cols-10">
      {#each rendered as item (item.Id)}
        <MediaCard {session} item={item} fluid />
      {/each}
    </div>
  {/if}
</div>
