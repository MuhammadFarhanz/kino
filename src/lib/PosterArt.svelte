<script>
  import Icon from './Icon.svelte';

  let {
    src = '',
    title = '',
    year = null,
    type = 'movie',
    isAnime = false,
    variant = 'poster', // 'poster' | 'backdrop'
    class: className = ''
  } = $props();

  let failed = $state(false);
  let loaded = $state(false);

  $effect(() => {
    void src;
    failed = false;
    loaded = false;
  });

  // Deterministic cinema-grade dark palettes hashed from the title
  const PALETTES = [
    ['#1e1b4b', '#312e81', '#6366f1'], // deep indigo
    ['#2e1065', '#581c87', '#a855f7'], // midnight violet
    ['#042f2e', '#115e59', '#14b8a6'], // cinema teal
    ['#450a0a', '#7f1d1d', '#ef4444'], // noir crimson
    ['#172554', '#1e3a8a', '#3b82f6'], // cobalt blue
    ['#422006', '#78350f', '#f59e0b'], // warm amber
    ['#052e16', '#14532d', '#22c55e'], // emerald dark
    ['#3b0764', '#701a75', '#d946ef']  // neon magenta
  ];

  const palette = $derived.by(() => {
    const str = String(title || 'Kino');
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return PALETTES[Math.abs(h) % PALETTES.length];
  });

  const monogram = $derived(
    String(title || '?')
      .replace(/^(the|a|an)\s+/i, '')
      .trim()
      .slice(0, 2)
      .toUpperCase()
  );

  const kindTag = $derived(isAnime ? 'ANIME' : type === 'series' ? 'SERIES' : 'FILM');
  const showImage = $derived(Boolean(src) && !failed);
</script>

{#if showImage}
  <img
    {src}
    alt={variant === 'backdrop' ? '' : title}
    loading="lazy"
    decoding="async"
    onload={() => (loaded = true)}
    onerror={() => (failed = true)}
    class="h-full w-full object-cover transition-opacity duration-300 {loaded
      ? 'opacity-100'
      : 'opacity-0'} {className}"
  />
  {#if !loaded}
    <div
      class="absolute inset-0"
      style="background: linear-gradient(145deg, {palette[0]}, {palette[1]});"
    ></div>
  {/if}
{:else if variant === 'backdrop'}
  <!-- Generative cinematic gradient banner -->
  <div
    class="relative h-full w-full overflow-hidden {className}"
    style="background: radial-gradient(circle at 80% 25%, {palette[2]}44 0%, transparent 55%), radial-gradient(circle at 15% 85%, {palette[1]}cc 0%, transparent 60%), linear-gradient(135deg, {palette[0]} 0%, #09090b 100%);"
  >
    <div
      class="pointer-events-none absolute -top-12 right-10 size-56 rounded-full blur-3xl opacity-35"
      style="background: {palette[2]};"
    ></div>
    <div
      class="pointer-events-none absolute inset-0 opacity-[0.07]"
      style="background-image: repeating-linear-gradient(135deg, #fff 0 1px, transparent 1px 14px);"
    ></div>
  </div>
{:else}
  <!-- Minimalist Criterion / A24-style generative poster fallback -->
  <div
    class="relative flex h-full w-full flex-col justify-between overflow-hidden p-2.5 select-none {className}"
    style="background: radial-gradient(circle at 85% 15%, {palette[2]}55 0%, transparent 55%), linear-gradient(160deg, {palette[1]} 0%, {palette[0]} 55%, #09090b 100%);"
  >
    <!-- Subtle diagonal cinema beam -->
    <div
      class="pointer-events-none absolute inset-0 opacity-[0.08]"
      style="background-image: repeating-linear-gradient(135deg, #fff 0 1px, transparent 1px 10px);"
    ></div>

    <!-- Big watermark monogram -->
    <span
      class="pointer-events-none absolute -right-1 bottom-4 font-display text-6xl leading-none tracking-tighter text-white/[0.08]"
    >
      {monogram}
    </span>

    <div class="relative z-10 flex items-center justify-between">
      <span
        class="rounded border border-white/15 bg-black/30 px-1.5 py-0.5 font-mono text-[8px] font-semibold tracking-widest text-white/80 backdrop-blur-xs"
      >
        {kindTag}
      </span>
      <Icon
        name={isAnime ? 'sparkles' : type === 'series' ? 'tv' : 'film'}
        class="size-3 text-white/40"
      />
    </div>

    <div class="relative z-10 space-y-1">
      <div class="h-0.5 w-6 rounded-full opacity-80" style="background: {palette[2]};"></div>
      <p class="line-clamp-3 font-display text-sm leading-tight tracking-wide text-white drop-shadow">
        {title || 'Untitled'}
      </p>
      {#if year}
        <p class="font-mono text-[9px] text-white/65">{year}</p>
      {/if}
    </div>
  </div>
{/if}
