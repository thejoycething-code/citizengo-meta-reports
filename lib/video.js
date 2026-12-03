'use strict';
// The one place the engine runs ffmpeg on a video: finding it, and re-encoding
// a whole clip smaller (clip-upload's 25 MB limit, video-preview's small copy).
//
// Sound on picture (3 December 2026; Chris: "lips and voice aren't synced too
// well. Fix this across all video editing tools"). The fault was in the
// Parliamentary Monitor's cutting: yt-dlp seeked the archive's video and audio
// as two inputs, re-encoding the picture from the exact second but copying the
// sound from the start of its segment, so speech came out up to 2.3 s late.
// The engine never cuts; it only re-encodes whole files, which keeps every
// frame and sample on its own timestamp. Keep it that way: no -ss or -t here,
// never copy one stream while re-encoding the other, and map the streams
// explicitly so a stray data or second audio track cannot shift what is kept.
// scripts/test-av-sync.js measures it on synthetic flash-and-beep footage.

const fs = require('fs');
const { execFileSync } = require('child_process');

function findFfmpeg() {
  for (const p of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']) if (fs.existsSync(p)) return p;
  try { return execFileSync('python3', ['-c', 'import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())']).toString().trim() || null; } catch (e) { return null; }
}

function reencode(ff, file, out, videoArgs, audioArgs) {
  execFileSync(ff, ['-nostdin', '-loglevel', 'error', '-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0?',
    ...videoArgs, ...audioArgs, '-movflags', '+faststart', out], { stdio: ['ignore', 'pipe', 'pipe'] });
  return out;
}

module.exports = { findFfmpeg, reencode };
