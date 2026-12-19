// What this client can play. The server uses this profile to choose direct
// play instead of transcoding. libmpv decodes with the graphics card and
// libass draws subtitles, so almost every common format plays as it is.

export const MAX_BITRATE = 160_000_000;

const VIDEO_CODECS = [
  'h264',
  'hevc',
  'av1',
  'vp9',
  'vp8',
  'mpeg4',
  'mpeg2video',
  'vc1',
  'msmpeg4v3'
].join(',');

const AUDIO_CODECS = [
  'aac',
  'ac3',
  'eac3',
  'dca',
  'truehd',
  'flac',
  'opus',
  'vorbis',
  'mp3',
  'mp2',
  'pcm_s16le',
  'pcm_s24le'
].join(',');

const CONTAINERS = [
  'mkv',
  'mp4',
  'm4v',
  'mov',
  'webm',
  'ts',
  'm2ts',
  'avi',
  'mpg',
  'flv'
].join(',');

export function deviceProfile() {
  return {
    Name: 'Kino',
    MaxStreamingBitrate: MAX_BITRATE,
    MaxStaticBitrate: MAX_BITRATE,
    MusicStreamingTranscodingBitrate: 384000,
    SupportedMediaTypes: 'Video',
    DirectPlayProfiles: [
      {
        Container: CONTAINERS,
        Type: 'Video',
        VideoCodec: VIDEO_CODECS,
        AudioCodec: AUDIO_CODECS
      }
    ],
    // No transcoding profiles: this client asks for direct play only, and the
    // server turns a request down instead of re-encoding when it cannot.
    TranscodingProfiles: [],
    CodecProfiles: [],
    SubtitleProfiles: [
      // libass draws these itself, from the file or from a downloaded file.
      { Format: 'ass', Method: 'Embed' },
      { Format: 'ssa', Method: 'Embed' },
      { Format: 'ass', Method: 'External' },
      { Format: 'srt', Method: 'External' },
      { Format: 'subrip', Method: 'External' },
      { Format: 'vtt', Method: 'External' },
      { Format: 'webvtt', Method: 'External' },
      // Bitmap subtitles stay inside the file and mpv draws them.
      { Format: 'pgssub', Method: 'Embed' },
      { Format: 'dvdsub', Method: 'Embed' },
      { Format: 'dvbsub', Method: 'Embed' }
    ],
    ResponseProfiles: [
      {
        Type: 'Video',
        Container: 'mkv',
        MimeType: 'video/x-matroska'
      }
    ]
  };
}
