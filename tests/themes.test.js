import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_THEME, paletteString, themeById, THEMES } from '../src/lib/themes.js';

describe('themes', () => {
  it('defines unique theme IDs and valid 6-digit hex palette entries', () => {
    const ids = THEMES.map((t) => t.id);
    assert.equal(new Set(ids).size, THEMES.length);
    assert.ok(ids.includes(DEFAULT_THEME));

    for (const theme of THEMES) {
      assert.match(theme.accent, /^#[0-9a-f]{6}$/i);
      for (const value of Object.values(theme.palette)) {
        assert.match(value, /^[0-9a-f]{6}$/i);
      }
    }
  });

  it('finds themes by ID and falls back to the first theme', () => {
    assert.equal(themeById('gold').id, 'gold');
    assert.equal(themeById('nonexistent').id, THEMES[0].id);
  });

  it('defaults to the Mono (OLED) theme', () => {
    assert.equal(DEFAULT_THEME, 'mono');
    assert.equal(themeById('mono').name, 'Mono');
    assert.equal(themeById('mono').palette.panel, '000000');
  });

  it('serializes palette to 8 comma-separated hex strings', () => {
    const serialized = paletteString(themeById('lime'));
    const parts = serialized.split(',');
    assert.equal(parts.length, 8);
    assert.equal(parts[0], 'b8ef64');
  });
});
