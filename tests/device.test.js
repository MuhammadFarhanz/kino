import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  deviceProfile,
  androidDeviceProfile,
  MAX_BITRATE,
  ANDROID_MAX_BITRATE
} from '../src/lib/device.js';

describe('deviceProfile', () => {
  it('returns a direct-play profile for Kino desktop', () => {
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

  it('declares embedded and external subtitle support on desktop', () => {
    const profile = deviceProfile();
    const formats = profile.SubtitleProfiles.map((s) => `${s.Format}:${s.Method}`);
    assert.ok(formats.includes('ass:Embed'));
    assert.ok(formats.includes('ass:External'));
    assert.ok(formats.includes('srt:External'));
    assert.ok(formats.includes('pgssub:Embed'));
  });

  it('returns an Android profile with Direct Play and HLS transcoding fallback', () => {
    const profile = deviceProfile('android');
    assert.deepEqual(profile, androidDeviceProfile());
    assert.equal(profile.Name, 'Kino Android');
    assert.equal(profile.MaxStreamingBitrate, ANDROID_MAX_BITRATE);
    assert.ok(profile.DirectPlayProfiles.length >= 2);
    assert.equal(profile.TranscodingProfiles.length, 1);
    assert.equal(profile.TranscodingProfiles[0].Protocol, 'hls');
    assert.equal(profile.TranscodingProfiles[0].Type, 'Video');

    const subFormats = profile.SubtitleProfiles.map((s) => `${s.Format}:${s.Method}`);
    assert.ok(subFormats.includes('vtt:External'));
    assert.ok(subFormats.includes('pgssub:Encode'));
  });
});
