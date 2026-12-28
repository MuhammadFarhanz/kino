// Theme palettes. The CSS variables live in app.css under
// :root[data-theme='<id>']. The player palette is passed to the native
// control bar (osc.lua) as comma-separated RRGGBB values.
export const THEMES = [
  {
    id: 'mono',
    name: 'Mono',
    accent: '#ffffff',
    palette: {
      accent: 'ffffff',
      accentHi: 'ffffff',
      panel: '000000',
      elevated: '0a0a0a',
      border: '1e1e1e',
      text: 'f7f7f7',
      dim: 'a8a8a8',
      muted: '767676'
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
    id: 'gold',
    name: 'Gold',
    accent: '#f5c85b',
    palette: {
      accent: 'f5c85b',
      accentHi: 'fae094',
      panel: '0c0a07',
      elevated: '16130e',
      border: '2e281e',
      text: 'f6f3ec',
      dim: 'c6bda9',
      muted: '918875'
    }
  },
  {
    id: 'coral',
    name: 'Coral',
    accent: '#ff8566',
    palette: {
      accent: 'ff8566',
      accentHi: 'ffb39e',
      panel: '0e0908',
      elevated: '181110',
      border: '322320',
      text: 'f7f1ef',
      dim: 'cbb8b3',
      muted: '96827d'
    }
  },
  {
    id: 'mint',
    name: 'Mint',
    accent: '#6ef2b8',
    palette: {
      accent: '6ef2b8',
      accentHi: 'a6f8d4',
      panel: '070e0b',
      elevated: '0f1a15',
      border: '20352c',
      text: 'eff6f3',
      dim: 'b0c9be',
      muted: '7e988d'
    }
  },
  {
    id: 'arctic',
    name: 'Arctic',
    accent: '#8be0ff',
    palette: {
      accent: '8be0ff',
      accentHi: 'bfeeff',
      panel: '070b0e',
      elevated: '0f161c',
      border: '202f3b',
      text: 'eff5f8',
      dim: 'aec4d1',
      muted: '7d93a1'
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
