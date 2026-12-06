#!/usr/bin/env node
'use strict';
// Sound stays on picture through the engine's re-encodes (3 December 2026).
// Synthetic footage with a white flash and a beep at the same instants goes
// through clip-upload's smaller() and video-preview's encode(); both must come
// out with the beep within one frame (40 ms at 25 fps) of the flash. A source
// whose sound starts 300 ms after its picture must keep that offset, not lose it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const V = require('../lib/video');
const { smaller } = require('../collector/clip-upload');
const { encode } = require('../collector/video-preview');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  cond ? pass++ : fail++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${name}${cond ? '' : `  (${detail})`}`);
}

const FF = V.findFfmpeg();
if (!FF) { console.log('  skip  test-av-sync: no ffmpeg here'); process.exit(0); }
const PULSE = 'between(mod(t,2),1,1.04)';   // a 40 ms flash and beep at 1, 3, 5 ... s
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avsync-'));
const ff = (args, opts = {}) => execFileSync(FF, ['-nostdin', '-v', 'error', ...args], { maxBuffer: 1 << 28, ...opts });

function source(out, seconds, audioLate = 0) {
  ff(['-y', '-f', 'lavfi', '-i', `color=c=black:s=320x180:r=25:d=${seconds},drawbox=c=white:t=fill:enable='${PULSE}'`,
    '-itsoffset', String(audioLate), '-f', 'lavfi', '-i', `sine=f=1000:r=48000:d=${seconds},volume=eval=frame:volume='${PULSE}'`,
    '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-g', '50', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out]);
  return out;
}

function flashes(file) {
  const raw = ff(['-i', file, '-map', '0:v:0', '-vf', 'scale=16:16,format=gray', '-f', 'rawvideo', '-']);
  const info = execFileSync('sh', ['-c', `"${FF}" -nostdin -hide_banner -v info -i "${file}" -map 0:v:0 -vf showinfo -f null - 2>&1`], { maxBuffer: 1 << 26 }).toString();
  const times = info.split('pts_time:').slice(1).map((x) => parseFloat(x));
  const hits = []; let last = -9;
  for (let i = 0; i < times.length && (i + 1) * 256 <= raw.length; i++) {
    let sum = 0; for (let j = i * 256; j < (i + 1) * 256; j++) sum += raw[j];
    if (sum / 256 > 128 && times[i] - last > 1) { hits.push(times[i]); last = times[i]; }
  }
  return hits;
}

function beeps(file, rate = 8000) {
  // aresample with first_pts=0 pads the sound from the file's zero, so a late start shows as late.
  const raw = ff(['-i', file, '-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-']);
  const hits = []; let last = -9;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const t = i / 2 / rate;
    if (Math.abs(raw.readInt16LE(i)) > 1500 && t - last > 1) { hits.push(t); last = t; }
  }
  return hits;
}

function skews(file) {
  const b = beeps(file);
  return flashes(file).map((t) => {
    const near = b.filter((x) => Math.abs(x - t) < 0.9);
    return near.length ? near.reduce((a, x) => (Math.abs(x - t) < Math.abs(a - t) ? x : a)) - t : null;
  }).filter((x) => x !== null);
}

const within = (list, want, tol = 0.04) => list.length >= 3 && list.every((s) => Math.abs(s - want) <= tol);
const fmt = (list) => list.map((s) => `${Math.round(s * 1000)} ms`).join(', ') || 'no pulses found';

try {
  const src = source(path.join(dir, 'src.mp4'), 8);
  ok('the measure: the source itself is in sync', within(skews(src), 0), fmt(skews(src)));
  const late = source(path.join(dir, 'late.mp4'), 8, 0.3);
  ok('the measure: finds a 300 ms late start', within(skews(late), 0.3), fmt(skews(late)));

  const s1 = skews(smaller(src, path.join(dir, 'smaller.mp4')));
  ok('clip-upload smaller(): sound on picture', within(s1, 0), fmt(s1));
  const s2 = skews(encode(src, path.join(dir, 'preview.mp4')));
  ok('video-preview encode(): sound on picture', within(s2, 0), fmt(s2));
  const s3 = skews(smaller(late, path.join(dir, 'smaller-late.mp4')));
  ok('clip-upload smaller(): a late sound stays 300 ms late, not moved', within(s3, 0.3), fmt(s3));
  const s4 = skews(encode(late, path.join(dir, 'preview-late.mp4')));
  ok('video-preview encode(): a late sound stays 300 ms late, not moved', within(s4, 0.3), fmt(s4));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
