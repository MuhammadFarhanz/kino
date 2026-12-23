import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isVtt, srtToVtt, assToVtt, toWebVtt } from '../src/lib/srt.js';

describe('subtitle WebVTT conversion', () => {
  it('detects existing WebVTT text including BOM', () => {
    assert.equal(isVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi'), true);
    assert.equal(isVtt('\uFEFFWEBVTT\r\n\r\n00:00:01.000 --> 00:00:02.000\nHi'), true);
    assert.equal(isVtt('1\n00:00:01,000 --> 00:00:02,000\nHi'), false);
  });

  it('converts SRT cues and comma timestamps to WebVTT', () => {
    const srt = [
      '1',
      '00:00:01,250 --> 00:00:03,500',
      'Hello world!',
      '',
      '2',
      '00:01:05,000 --> 00:01:08,125',
      'Line one',
      'Line two'
    ].join('\r\n');

    const vtt = srtToVtt(srt);
    assert.ok(vtt.startsWith('WEBVTT\n\n'));
    assert.match(vtt, /00:00:01\.250 --> 00:00:03\.500\nHello world!/);
    assert.match(vtt, /00:01:05\.000 --> 00:01:08\.125\nLine one\nLine two/);
    assert.doesNotMatch(vtt, /^1$/m);
  });

  it('converts ASS dialogue lines to WebVTT and strips override tags', () => {
    const ass = [
      '[Script Info]',
      'Title: Sample',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:02.50,0:00:05.75,Default,,0,0,0,,{\\i1}First line\\NSecond line{\\i0}'
    ].join('\n');

    const vtt = assToVtt(ass);
    assert.ok(vtt.startsWith('WEBVTT\n\n'));
    assert.match(vtt, /00:00:02\.500 --> 00:00:05\.750\nFirst line\nSecond line/);
    assert.equal(toWebVtt(ass), vtt);
  });

  it('auto-detects VTT, SRT, and ASS via toWebVtt', () => {
    const existing = 'WEBVTT\n\n00:00:00.500 --> 00:00:01.000\nAlready VTT';
    assert.equal(toWebVtt(existing), existing);
    assert.match(
      toWebVtt('1\n00:00:00,500 --> 00:00:01,000\nFrom SRT'),
      /^WEBVTT\n\n00:00:00\.500 --> 00:00:01\.000\nFrom SRT/
    );
  });
});
