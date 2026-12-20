// Theme palettes. The CSS variables live in app.css under
// :root[data-theme='<id>']. The player palette is passed to the native
// control bar (osc.lua) as comma-separated RRGGBB values.
export const THEMES = [
  {
    id: 'mono',
    name: 'Mono',
    accent: '#f0f0ec',
    palette: {
      accent: 'f0f0ec',
      accentHi: 'ffffff',
      panel: '0b0c0c',
      elevated: '151616',
      border: '2a2b2b',
      text: 'f4f4f2',
      dim: 'bcbcb8',
      muted: '909292'
    }
  },
  {
    id: 'lime',
    name: 'Lime',
    accent: '#b8ef64',
    palette: {
      accent: 'b8ef64',
      accentHi: 'd9f69a',
      panel: '090e0b',
      elevated: '121913',
      border: '263128',
      text: 'f3f5ef',
      dim: 'bac9b8',
      muted: '889988'
    }
  },
  {
    id: 'amber',
    name: 'Amber',
    accent: '#ffb340',
    palette: {
      accent: 'ffb340',
      accentHi: 'ffd28a',
      panel: '0d0a07',
      elevated: '19130c',
      border: '33261a',
      text: 'f7f2ea',
      dim: 'cbbba5',
      muted: '94856f'
    }
  },
  {
    id: 'cyan',
    name: 'Cyan',
    accent: '#5cd6ff',
    palette: {
      accent: '5cd6ff',
      accentHi: 'a8e8ff',
      panel: '060b0f',
      elevated: '0d161d',
      border: '1d303d',
      text: 'edf5fa',
      dim: 'a8c2d1',
      muted: '7690a0'
    }
  },
  {
    id: 'rose',
    name: 'Rose',
    accent: '#ff6b9c',
    palette: {
      accent: 'ff6b9c',
      accentHi: 'ffb3ce',
      panel: '0e070a',
      elevated: '1a0f14',
      border: '361d29',
      text: 'f9eef2',
      dim: 'd3b4c2',
      muted: '9c7f8c'
    }
  },
  {
    id: 'violet',
    name: 'Violet',
    accent: '#a78bfa',
    palette: {
      accent: 'a78bfa',
      accentHi: 'd4c4ff',
      panel: '0a0812',
      elevated: '14101f',
      border: '2a2340',
      text: 'f2effa',
      dim: 'bdb4d6',
      muted: '8d84a6'
    }
  }
];

export const DEFAULT_THEME = 'mono';

export function themeById(id) {
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0];
}

export function paletteString(theme) {
  const p = theme.palette;
  return [p.accent, p.accentHi, p.panel, p.elevated, p.border, p.text, p.dim, p.muted].join(',');
}
