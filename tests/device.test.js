import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deviceProfile, MAX_BITRATE } from '../src/lib/device.js';

describe('deviceProfile', () => {
  it('returns a direct-play profile for Kino', () => {
    const profile = deviceProfile();
    assert.equal(profile.Name, 'Kino');
    assert.equal(profile.MaxStreamingBitrate, MAX_BITRATE);
    assert.equal(profile.MaxStaticBitrate, MAX_BITRATE);
    assert.deepEqual(profile.TranscodingProfiles, []);
    assert.equal(profile.DirectPlayProfiles.length, 1);

    const direct = profile.DirectPlayProfiles[0];
    assert.equal(direct.Type, 'Video');
    assert.match(direct.Container, /\bmkv\b/);
    assert.match(direct.Container, /\bmp4\b/);
    assert.match(direct.VideoCodec, /\bh264\b/);
    assert.match(direct.VideoCodec, /\bhevc\b/);
    assert.match(direct.VideoCodec, /\bav1\b/);
    assert.match(direct.AudioCodec, /\baac\b/);
    assert.match(direct.AudioCodec, /\bopus\b/);
  });

  it('declares embedded and external subtitle support', () => {
    const profile = deviceProfile();
    const formats = profile.SubtitleProfiles.map((s) => `${s.Format}:${s.Method}`);
    assert.ok(formats.includes('ass:Embed'));
    assert.ok(formats.includes('ass:External'));
    assert.ok(formats.includes('srt:External'));
    assert.ok(formats.includes('pgssub:Embed'));
  });
});
