import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  episodeCode,
  episodeLabel,
  formatRuntime,
  formatSeconds,
  hostOf,
  itemMeta,
  progressPercent,
  remainingText,
  seasonCountText
} from '../src/lib/format.js';

const MINUTE_TICKS = 600_000_000;

describe('formatRuntime', () => {
  it('returns empty string for zero or missing ticks', () => {
    assert.equal(formatRuntime(0), '');
    assert.equal(formatRuntime(null), '');
    assert.equal(formatRuntime(undefined), '');
    assert.equal(formatRuntime(100_000_000), '');
  });

  it('formats minutes under an hour', () => {
    assert.equal(formatRuntime(45 * MINUTE_TICKS), '45m');
  });

  it('formats exact hours and hours with minutes', () => {
    assert.equal(formatRuntime(120 * MINUTE_TICKS), '2h');
    assert.equal(formatRuntime(135 * MINUTE_TICKS), '2h 15m');
  });
});

describe('formatSeconds', () => {
  it('handles zero, negative, and missing values', () => {
    assert.equal(formatSeconds(0), '0:00');
    assert.equal(formatSeconds(-5), '0:00');
    assert.equal(formatSeconds(null), '0:00');
  });

  it('formats mm:ss and h:mm:ss with padding', () => {
    assert.equal(formatSeconds(5), '0:05');
    assert.equal(formatSeconds(65.9), '1:05');
    assert.equal(formatSeconds(3661), '1:01:01');
  });
});

describe('progressPercent', () => {
  it('returns 0 when playback position or runtime is missing', () => {
    assert.equal(progressPercent(null), 0);
    assert.equal(progressPercent({ RunTimeTicks: 100 }), 0);
    assert.equal(progressPercent({ UserData: { PlaybackPositionTicks: 50 } }), 0);
  });

  it('clamps progress between 2 and 100', () => {
    assert.equal(
      progressPercent({ RunTimeTicks: 1000, UserData: { PlaybackPositionTicks: 1 } }),
      2
    );
    assert.equal(
      progressPercent({ RunTimeTicks: 1000, UserData: { PlaybackPositionTicks: 500 } }),
      50
    );
    assert.equal(
      progressPercent({ RunTimeTicks: 1000, UserData: { PlaybackPositionTicks: 1500 } }),
      100
    );
  });
});

describe('remainingText', () => {
  it('returns remaining runtime when in progress', () => {
    const item = {
      RunTimeTicks: 90 * MINUTE_TICKS,
      UserData: { PlaybackPositionTicks: 30 * MINUTE_TICKS }
    };
    assert.equal(remainingText(item), '1h left');
  });

  it('returns empty string when not started or finished', () => {
    assert.equal(remainingText({ RunTimeTicks: 90 * MINUTE_TICKS }), '');
    assert.equal(
      remainingText({
        RunTimeTicks: 90 * MINUTE_TICKS,
        UserData: { PlaybackPositionTicks: 90 * MINUTE_TICKS }
      }),
      ''
    );
  });
});

describe('episodeCode and episodeLabel', () => {
  it('formats episode codes and defaults missing numbers to 1', () => {
    assert.equal(episodeCode({ Type: 'Movie' }), '');
    assert.equal(episodeCode({ Type: 'Episode' }), 'S1 E1');
    assert.equal(episodeCode({ Type: 'Episode', ParentIndexNumber: 2, IndexNumber: 7 }), 'S2 E7');
  });

  it('returns year for movies and episode code for episodes', () => {
    assert.equal(episodeLabel({ Type: 'Movie', ProductionYear: 2024 }), '2024');
    assert.equal(episodeLabel({ Type: 'Movie' }), '');
    assert.equal(episodeLabel({ Type: 'Episode', ParentIndexNumber: 3, IndexNumber: 4 }), 'S3 E4');
  });
});

describe('itemMeta', () => {
  it('joins movie metadata', () => {
    const meta = itemMeta({
      Type: 'Movie',
      ProductionYear: 2023,
      RunTimeTicks: 112 * MINUTE_TICKS,
      CommunityRating: 8.45
    });
    assert.equal(meta, '2023  •  1h 52m  •  ★ 8.4');
  });

  it('includes series name and episode code for episodes', () => {
    const meta = itemMeta({
      Type: 'Episode',
      SeriesName: 'Severance',
      ParentIndexNumber: 1,
      IndexNumber: 2,
      RunTimeTicks: 50 * MINUTE_TICKS
    });
    assert.equal(meta, 'Severance · S1 E2  •  50m');
  });

  it('returns empty string for null item', () => {
    assert.equal(itemMeta(null), '');
  });
});

describe('seasonCountText and hostOf', () => {
  it('pluralizes season counts', () => {
    assert.equal(seasonCountText(0), '');
    assert.equal(seasonCountText(1), '1 Season');
    assert.equal(seasonCountText(4), '4 Seasons');
  });

  it('strips scheme and trailing slashes from server URLs', () => {
    assert.equal(hostOf('https://media.example.com///'), 'media.example.com');
    assert.equal(hostOf('http://192.168.1.10:8096/'), '192.168.1.10:8096');
    assert.equal(hostOf(null), '');
  });
});
