// FFmpeg helpers for the main process: find the binary, read file info, thumbnails, waveforms, proxies, encoding.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mxf', 'mts', 'm2ts', 'mpg', 'mpeg', 'wmv', 'flv', '3gp'];
const AUDIO_EXT = ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'aif', 'aiff'];
const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
const MEDIA_EXT = [...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT];
// Codecs Chromium can decode for preview. Anything else gets an H.264 proxy (the original is still used for export).
const PLAYABLE_VIDEO = ['h264', 'hevc', 'vp8', 'vp9', 'av1'];
const PLAYABLE_CONTAINER = ['mp4', 'mov', 'm4v', 'webm'];

let ffmpegPath = null;
function findFFmpeg() {
  if (ffmpegPath) return ffmpegPath;
  let app = null;
  try { app = require('electron').app || null; } catch (e) { /* plain Node, e.g. tests */ }
  const cands = [];
  if (app && app.isPackaged && process.resourcesPath) cands.push(path.join(process.resourcesPath, 'ffmpeg'), path.join(process.resourcesPath, 'ffmpeg.exe'));
  try { cands.push(require('ffmpeg-static')); } catch (e) { /* not installed */ }
  cands.push('/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg');
  ffmpegPath = cands.find((p) => p && fs.existsSync(p)) || 'ffmpeg';
  return ffmpegPath;
}

// Runs FFmpeg and collects stdout (as a Buffer) and stderr (as text).
function run(args, { onStderr } = {}) {
  return new Promise((resolve, reject) => {
    const pr = spawn(findFFmpeg(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = [];
    pr.stdout.on('data', (d) => out.push(d));
    pr.stderr.on('data', (d) => { err.push(d); onStderr?.(d.toString()); });
    pr.on('error', reject);
    pr.on('close', (code) => resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString() }));
  });
}

const kindOf = (p) => { const e = path.extname(p).slice(1).toLowerCase(); return IMAGE_EXT.includes(e) ? 'image' : AUDIO_EXT.includes(e) ? 'audio' : VIDEO_EXT.includes(e) ? 'video' : null; };

// Reads duration, size, frame rate and codecs from FFmpeg's own description of the file.
function parseInfo(text, file) {
  const info = { path: file, name: path.basename(file), kind: kindOf(file), dur: 0, w: 0, h: 0, fps: 0, vcodec: null, acodec: null, hasAudio: false };
  const d = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(text);
  if (d) info.dur = +d[1] * 3600 + +d[2] * 60 + +d[3];
  const v = /Stream #\d+:\d+[^:]*: Video: (\w+)[^\n]*?(\d{2,5})x(\d{2,5})[^\n]*/.exec(text);
  if (v) {
    info.vcodec = v[1]; info.w = +v[2]; info.h = +v[3];
    const f = /([\d.]+) fps/.exec(v[0]) || /([\d.]+) tbr/.exec(v[0]);
    if (f) info.fps = +f[1];
    if (/attached pic/.test(v[0])) info.vcodec = null;
  }
  const a = /Stream #\d+:\d+[^:]*: Audio: (\w+)/.exec(text);
  if (a) { info.acodec = a[1]; info.hasAudio = true; }
  if (info.kind === 'video' && !info.vcodec) info.kind = info.hasAudio ? 'audio' : null;
  if (info.kind === 'image') { info.dur = 0; info.hasAudio = false; }
  const ext = path.extname(file).slice(1).toLowerCase();
  info.needsProxy = info.kind === 'video' && (!PLAYABLE_VIDEO.includes(info.vcodec) || !PLAYABLE_CONTAINER.includes(ext));
  return info;
}

async function probe(file) {
  const r = await run(['-hide_banner', '-i', file]);
  const info = parseInfo(r.stderr, file);
  if (!info.kind) throw Error(`${path.basename(file)} is not a video, audio or image file FFmpeg can read`);
  return info;
}

async function thumbnail(file, t, width = 240) {
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (t > 0) args.push('-ss', String(t));
  args.push('-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '5', '-');
  const r = await run(args);
  return r.stdout.length ? 'data:image/jpeg;base64,' + r.stdout.toString('base64') : null;
}

// Loudest sample in every 1/100 second, 0..255, for drawing waveforms.
async function peaks(file) {
  const rate = 8000, per = rate / 100;
  const r = await run(['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-']);
  const s = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 2));
  const out = new Uint8Array(Math.ceil(s.length / per));
  for (let i = 0; i < out.length; i++) {
    let m = 0;
    for (let j = i * per, e = Math.min(s.length, j + per); j < e; j++) { const v = s[j] < 0 ? -s[j] : s[j]; if (v > m) m = v; }
    out[i] = Math.min(255, Math.round(Math.sqrt(m / 32768) * 255));
  }
  return out;
}

const timeOf = (line) => { const m = /time=(\d+):(\d+):([\d.]+)/.exec(line); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; };

// Makes an edit-friendly H.264 copy for files Chromium cannot play (ProRes, DNxHR, MKV and others).
async function makeProxy(file, outFile, dur, onProgress) {
  const args = ['-hide_banner', '-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    '-pix_fmt', 'yuv420p', '-vf', "scale='min(1920,iw)':-2", '-g', '12', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outFile];
  const r = await run(args, { onStderr: (s) => { const t = timeOf(s); if (t != null && dur) onProgress?.(Math.min(1, t / dur)); } });
  if (r.code !== 0) throw Error('Could not make a preview copy: ' + r.stderr.split('\n').filter(Boolean).slice(-1)[0]);
  return outFile;
}

const CODECS = {
  h264: { ext: 'mp4', v: ['-c:v', 'libx264', '-preset', 'medium', '-pix_fmt', 'yuv420p'], q: (q) => ['-crf', String(q)], a: ['-c:a', 'aac', '-b:a', '320k'] },
  hevc: { ext: 'mp4', v: ['-c:v', 'libx265', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'], q: (q) => ['-crf', String(q + 4)], a: ['-c:a', 'aac', '-b:a', '320k'] },
  prores: { ext: 'mov', v: ['-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', '-vendor', 'apl0'], q: () => [], a: ['-c:a', 'pcm_s16le'] },
};

// Builds the FFmpeg command for an export: rendered frames arrive raw on stdin, audio is mixed from the original files.
function exportArgs({ width, height, fps, codec, quality, audioInputs = [], audioGraph, out }) {
  const C = CODECS[codec] || CODECS.h264;
  const args = ['-hide_banner', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0'];
  for (const a of audioInputs) args.push('-ss', String(a.ss), '-t', String(a.t), '-i', a.path);
  const vf = '[0:v]vflip,scale=out_color_matrix=bt709:out_range=tv,format=' + (codec === 'prores' ? 'yuv422p10le' : 'yuv420p') + '[vout]';
  args.push('-filter_complex', audioGraph ? vf + ';' + audioGraph : vf, '-map', '[vout]');
  if (audioGraph) args.push('-map', '[aout]', ...C.a);
  args.push(...C.v, ...C.q(quality), '-r', String(fps), '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709');
  if (C.ext === 'mp4') args.push('-movflags', '+faststart');
  args.push(out);
  return args;
}

module.exports = { MEDIA_EXT, VIDEO_EXT, AUDIO_EXT, IMAGE_EXT, findFFmpeg, run, probe, parseInfo, thumbnail, peaks, makeProxy, exportArgs, CODECS, kindOf, timeOf };
