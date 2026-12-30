<script>
  import {
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    ArrowUpDown,
    AudioLines,
    Captions,
    Check,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    CircleCheck,
    CircleX,
    Clapperboard,
    Clock,
    Compass,
    Database,
    Download,
    Ellipsis,
    ExternalLink,
    Eye,
    EyeOff,
    Folder,
    Folders,
    Gauge,
    Grid2x2,
    HardDrive,
    History,
    House,
    Info,
    Keyboard,
    Layers,
    Library,
    List,
    LoaderCircle,
    Lock,
    LockOpen,
    LogOut,
    Magnet,
    Maximize,
    Menu,
    Minimize,
    Minus,
    MonitorPlay,
    Palette,
    PanelLeft,
    PanelLeftClose,
    PanelTop,
    Pause,
    Plug,
    Plus,
    Radar,
    RefreshCw,
    RotateCcw,
    RotateCw,
    Search,
    Server,
    Settings,
    Shuffle,
    SkipForward,
    SlidersHorizontal,
    Sparkles,
    Star,
    Sun,
    Trash2,
    Tv,
    User,
    Volume2,
    VolumeX,
    X,
    Zap
  } from '@lucide/svelte';

  let { name, class: className = 'size-4', strokeWidth = 1.75 } = $props();

  const ICONS = {
    home: House,
    house: House,
    tv: Tv,
    collection: Library,
    library: Library,
    layers: Layers,
    folders: Folders,
    folder: Folder,
    search: Search,
    settings: Settings,
    logout: LogOut,
    pause: Pause,
    plus: Plus,
    minus: Minus,
    check: Check,
    info: Info,
    'chevron-left': ChevronLeft,
    'chevron-right': ChevronRight,
    'chevron-down': ChevronDown,
    'chevron-up': ChevronUp,
    'arrow-left': ArrowLeft,
    'arrow-down': ArrowDown,
    'arrow-up': ArrowUp,
    'arrow-up-down': ArrowUpDown,
    compass: Compass,
    download: Download,
    'external-link': ExternalLink,
    'hard-drive': HardDrive,
    magnet: Magnet,
    plug: Plug,
    radar: Radar,
    zap: Zap,
    x: X,
    volume: Volume2,
    'volume-x': VolumeX,
    maximize: Maximize,
    minimize: Minimize,
    'rotate-ccw': RotateCcw,
    rotate: RotateCw,
    lock: Lock,
    unlock: LockOpen,
    sun: Sun,
    next: SkipForward,
    'skip-forward': SkipForward,
    cc: Captions,
    captions: Captions,
    audio: AudioLines,
    speed: Gauge,
    gauge: Gauge,
    clock: Clock,
    star: Star,
    trash: Trash2,
    refresh: RefreshCw,
    grid: Grid2x2,
    list: List,
    menu: Menu,
    sidebar: PanelLeft,
    'panel-left': PanelLeft,
    'panel-left-close': PanelLeftClose,
    'panel-top': PanelTop,
    sparkles: Sparkles,
    sliders: SlidersHorizontal,
    shuffle: Shuffle,
    user: User,
    server: Server,
    eye: Eye,
    'eye-off': EyeOff,
    ellipsis: Ellipsis,
    'circle-check': CircleCheck,
    'circle-x': CircleX,
    database: Database,
    keyboard: Keyboard,
    palette: Palette,
    'monitor-play': MonitorPlay,
    history: History,
    clapperboard: Clapperboard,
    loader: LoaderCircle
  };

  const IconComponent = $derived(ICONS[name] ?? Info);
</script>

{#if name === 'film'}
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width={strokeWidth}
    stroke-linecap="round"
    stroke-linejoin="round"
    class={className}
    aria-hidden="true"
  >
    <rect x="3" y="4" width="18" height="16" rx="2.25" />
    <path d="M3 9h18" />
    <path d="M8.5 4 6.75 9" />
    <path d="M14.5 4 12.75 9" />
    <path d="M10.5 12.1 14.9 14.5 10.5 16.9Z" fill="currentColor" stroke="none" />
  </svg>
{:else if name === 'play'}
  <svg viewBox="0 0 24 24" fill="currentColor" class={className} aria-hidden="true">
    <path
      d="M7.15 4.82a1.35 1.35 0 0 1 2.04-1.16l10.65 6.45a1.35 1.35 0 0 1 0 2.32L9.19 18.88a1.35 1.35 0 0 1-2.04-1.16V4.82Z"
    />
  </svg>
{:else if name === 'watchlist'}
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width={strokeWidth}
    stroke-linecap="round"
    stroke-linejoin="round"
    class={className}
    aria-hidden="true"
  >
    <path
      d="M19.5 12.57 12 20l-7.5-7.43a5 5 0 0 1 7.07-7.07L12 5.93l.43-.43a5 5 0 0 1 7.07 7.07Z"
    />
  </svg>
{:else if name === 'bookmark'}
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width={strokeWidth}
    stroke-linecap="round"
    stroke-linejoin="round"
    class={className}
    aria-hidden="true"
  >
    <path
      d="M6 4.75A2 2 0 0 1 8 2.75h8a2 2 0 0 1 2 2v15.8a.55.55 0 0 1-.87.45L12 17.35 6.87 21a.55.55 0 0 1-.87-.45V4.75Z"
    />
  </svg>
{:else if name === 'bookmark-check'}
  <svg viewBox="0 0 24 24" fill="currentColor" class={className} aria-hidden="true">
    <path
      d="M8 2.25A2.5 2.5 0 0 0 5.5 4.75v15.8a1.05 1.05 0 0 0 1.66.85L12 17.96l4.84 3.44a1.05 1.05 0 0 0 1.66-.85V4.75A2.5 2.5 0 0 0 16 2.25H8Z"
    />
  </svg>
{:else}
  <IconComponent class={className} strokeWidth={strokeWidth}></IconComponent>
{/if}
