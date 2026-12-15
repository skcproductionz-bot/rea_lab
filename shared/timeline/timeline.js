// The timeline model for editing: tracks, clips and the edit operations on them.
// All times are whole frames at the project frame rate, so cuts never drift.
// A clip shows the media from frame `in` onwards, starting at timeline frame `start`, for `dur` frames.
// Video and audio from one file are separate clips that share a `link` id, so they move and cut together.

export const newProject = () => ({
  format: 'grain-project', version: 1, name: 'Untitled', fps: 24, width: 1920, height: 1080,
  media: [], tracks: [
    { id: 'V1', kind: 'video', mute: false }, { id: 'V2', kind: 'video', mute: false },
    { id: 'A1', kind: 'audio', mute: false }, { id: 'A2', kind: 'audio', mute: false },
  ],
  clips: [], range: null, next: 1,
});

export const endOf = (c) => c.start + c.dur;
export const duration = (p) => p.clips.reduce((m, c) => Math.max(m, endOf(c)), 0);
export const trackOf = (p, id) => p.tracks.find((t) => t.id === id);
export const mediaOf = (p, c) => p.media.find((m) => m.id === c.media);
export const onTrack = (p, tid) => p.clips.filter((c) => c.track === tid).sort((a, b) => a.start - b.start);
export const uid = (p, prefix) => prefix + p.next++;

// How many frames of the source exist (stills can be stretched forever).
export function mediaFrames(p, m) {
  if (!m || m.kind === 'image') return Infinity;
  return Math.max(1, Math.floor((m.dur || 0) * p.fps + 1e-6));
}

export function clipDefaults(p, c) {
  return Object.assign({ opacity: 1, scale: 1, x: 0, y: 0, volume: 1, trans: 0, fadeIn: 0, fadeOut: 0, grade: null, link: null }, c, { id: c.id || uid(p, 'c') });
}

// Adds a clip for media at a frame, plus its linked audio when the file has sound.
export function placeMedia(p, m, start, vTrack = 'V1', aTrack = 'A1', len) {
  const dur = Math.min(len || mediaFrames(p, m), m.kind === 'image' ? 5 * p.fps : Infinity);
  const out = [];
  const link = m.kind === 'video' && m.hasAudio ? uid(p, 'l') : null;
  if (m.kind === 'video' || m.kind === 'image') out.push(clipDefaults(p, { track: vTrack, media: m.id, start, in: 0, dur, link, name: m.name }));
  if (m.kind === 'audio' || (m.kind === 'video' && m.hasAudio)) out.push(clipDefaults(p, { track: aTrack, media: m.id, start, in: 0, dur, link, name: m.name }));
  for (const c of out) clearRange(p, c.track, c.start, endOf(c));
  p.clips.push(...out);
  return out;
}

// Overwrite: frees [a, b) on a track by trimming, splitting or removing whatever is there.
export function clearRange(p, tid, a, b, keep = new Set()) {
  for (const c of [...p.clips]) {
    if (c.track !== tid || keep.has(c.id) || endOf(c) <= a || c.start >= b) continue;
    const e = endOf(c);
    if (c.start >= a && e <= b) p.clips.splice(p.clips.indexOf(c), 1);
    else if (c.start < a && e > b) {
      const right = clipDefaults(p, { ...c, id: null, start: b, in: c.in + (b - c.start), dur: e - b, trans: 0, fadeIn: 0 });
      c.dur = a - c.start; c.fadeOut = 0;
      p.clips.push(right);
    } else if (c.start < a) c.dur = a - c.start;
    else { const cut = b - c.start; c.start = b; c.in += cut; c.dur -= cut; c.trans = 0; }
  }
}

export const linked = (p, c) => (c.link ? p.clips.filter((o) => o.link === c.link) : [c]);

// Splits a clip (and its linked partners) at timeline frame f. Returns the new right-hand clips.
export function split(p, c, f) {
  const made = [];
  const pairLink = c.link ? uid(p, 'l') : null;
  for (const x of linked(p, c)) {
    if (f <= x.start || f >= endOf(x)) continue;
    const right = clipDefaults(p, { ...x, id: null, start: f, in: x.in + (f - x.start), dur: endOf(x) - f, trans: 0, fadeIn: 0, link: pairLink });
    x.dur = f - x.start; x.fadeOut = 0;
    p.clips.push(right); made.push(right);
  }
  if (made.length < 2 && pairLink) for (const r of made) r.link = null;
  return made;
}

export function splitAt(p, f, tracks) {
  const hit = p.clips.filter((c) => c.start < f && endOf(c) > f && (!tracks || tracks.includes(c.track)));
  const done = new Set(), made = [];
  for (const c of hit) { if (done.has(c.id)) continue; for (const x of linked(p, c)) done.add(x.id); made.push(...split(p, c, f)); }
  return made;
}

// Trims one edge by `delta` frames, kept inside the media and at least one frame long.
// With ripple on, everything after the clip on its track slides to close or open the gap.
export function trim(p, c, edge, delta, ripple = false) {
  const m = mediaOf(p, c), max = mediaFrames(p, m);
  const before = endOf(c);
  if (edge === 'start') {
    delta = Math.max(-c.in, Math.min(c.dur - 1, delta));
    if (!ripple) delta = Math.max(delta, -c.start);
    if (ripple) { c.in += delta; c.dur -= delta; shiftAfter(p, c.track, before, -delta, c.id); }
    else { c.start += delta; c.in += delta; c.dur -= delta; }
  } else {
    delta = Math.max(1 - c.dur, Math.min(max - c.in - c.dur, delta));
    c.dur += delta;
    if (ripple) shiftAfter(p, c.track, before, delta, c.id);
  }
  c.trans = Math.min(c.trans, c.dur);
  return delta;
}

export function shiftAfter(p, tid, from, delta, except) {
  for (const c of p.clips) if (c.track === tid && c.id !== except && c.start >= from) c.start = Math.max(0, c.start + delta);
}

// Moves clips by dt frames (and to other tracks via trackMap), overwriting what they land on.
export function move(p, clips, dt, trackMap = {}) {
  const ids = new Set(clips.map((c) => c.id));
  dt = Math.max(dt, -Math.min(...clips.map((c) => c.start)));
  for (const c of clips) { c.start += dt; if (trackMap[c.track]) c.track = trackMap[c.track]; }
  for (const c of clips) clearRange(p, c.track, c.start, endOf(c), ids);
  return dt;
}

export function remove(p, clips, ripple = false) {
  const sorted = [...clips].sort((a, b) => b.start - a.start);
  for (const c of sorted) {
    const i = p.clips.indexOf(c);
    if (i < 0) continue;
    p.clips.splice(i, 1);
    if (ripple && !p.clips.some((o) => o.track === c.track && o.start < endOf(c) && endOf(o) > c.start)) shiftAfter(p, c.track, endOf(c), -c.dur);
  }
}

// Every cut point, for snapping and for jumping between edits.
export function editPoints(p) {
  const s = new Set([0]);
  for (const c of p.clips) { s.add(c.start); s.add(endOf(c)); }
  return [...s].sort((a, b) => a - b);
}

export function snap(p, f, extra = [], tolerance = 0) {
  let best = f, bd = tolerance + 1e-9;
  for (const q of [...editPoints(p), ...extra]) { const d = Math.abs(q - f); if (d < bd) { bd = d; best = q; } }
  return best;
}

const prevAdjacent = (p, c) => p.clips.find((o) => o.track === c.track && o !== c && endOf(o) === c.start);
const fadeGain = (c, local) => {
  let g = 1;
  if (c.fadeIn > 0 && local < c.fadeIn) g *= (local + 0.5) / c.fadeIn;
  if (c.fadeOut > 0 && local > c.dur - c.fadeOut) g *= (c.dur - local - 0.5) / c.fadeOut;
  return Math.max(0, Math.min(1, g));
};

// What to draw at frame f, bottom layer first: [{ clip, media, t (seconds into the source), alpha }].
// A clip with a dissolve (trans > 0) fades in over the clip before it, which runs on into its spare frames.
export function videoLayersAt(p, f) {
  const out = [];
  const vt = p.tracks.filter((t) => t.kind === 'video');
  for (const t of vt) {
    if (t.mute) continue;
    const c = p.clips.find((x) => x.track === t.id && x.start <= f && endOf(x) > f);
    if (!c) continue;
    const m = mediaOf(p, c), local = f - c.start;
    if (c.trans > 0 && local < c.trans) {
      const a = prevAdjacent(p, c);
      if (a) {
        const am = mediaOf(p, a), af = Math.min(a.in + (f - a.start), mediaFrames(p, am) - 1);
        out.push({ clip: a, media: am, t: af / p.fps, alpha: a.opacity * fadeGain(a, a.dur - 1) });
      }
      out.push({ clip: c, media: m, t: (c.in + local) / p.fps, alpha: c.opacity * fadeGain(c, local) * Math.min(1, (local + 0.5) / c.trans) });
    } else out.push({ clip: c, media: m, t: (c.in + local) / p.fps, alpha: c.opacity * fadeGain(c, local) });
  }
  return out;
}

export function audioAt(p, f) {
  const out = [];
  for (const t of p.tracks) {
    if (t.kind !== 'audio' || t.mute) continue;
    const c = p.clips.find((x) => x.track === t.id && x.start <= f && endOf(x) > f);
    if (c) out.push({ clip: c, media: mediaOf(p, c), t: (c.in + f - c.start) / p.fps, gain: c.volume * fadeGain(c, f - c.start) });
  }
  return out;
}

export function addTrack(p, kind) {
  const n = p.tracks.filter((t) => t.kind === kind).length + 1, id = (kind === 'video' ? 'V' : 'A') + n;
  const t = { id, kind, mute: false };
  if (kind === 'video') p.tracks.splice(p.tracks.filter((x) => x.kind === 'video').length, 0, t); else p.tracks.push(t);
  return t;
}

/* ---------- export: the audio mix as an FFmpeg filter graph ---------- */
// Each audio clip becomes its own FFmpeg input, opened at the clip's in point (-ss/-t), so no two
// branches of the graph pull from one decoder (which can stall FFmpeg). Range [a, b) is in frames.
// Returns { inputs: [{ media, ss, t }], filter } with input i at FFmpeg index i + firstIndex, or null if silent.
export function audioMix(p, a = 0, b = duration(p), firstIndex = 1) {
  const parts = [], labels = [], inputs = [], fps = p.fps;
  const sec = (f) => (f / fps).toFixed(6);
  for (const t of p.tracks) {
    if (t.kind !== 'audio' || t.mute) continue;
    for (const c of onTrack(p, t.id)) {
      const s = Math.max(c.start, a), e = Math.min(endOf(c), b);
      if (e <= s || !mediaOf(p, c)) continue;
      const srcIn = c.in + (s - c.start), len = e - s, delay = Math.round(((s - a) / fps) * 1000), n = inputs.length, L = 'a' + n;
      inputs.push({ media: c.media, ss: sec(srcIn), t: sec(len) });
      let ch = `[${n + firstIndex}:a]asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume=${(+c.volume).toFixed(4)}`;
      if (c.fadeIn > 0 && s === c.start) ch += `,afade=t=in:st=0:d=${sec(c.fadeIn)}`;
      if (c.fadeOut > 0 && e === endOf(c)) ch += `,afade=t=out:st=${sec(Math.max(0, len - c.fadeOut))}:d=${sec(c.fadeOut)}`;
      ch += `,apad=whole_dur=${sec(len)},atrim=duration=${sec(len)},adelay=${delay}|${delay}[${L}]`;
      parts.push(ch); labels.push(`[${L}]`);
    }
  }
  if (!labels.length) return null;
  parts.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:dropout_transition=0,apad,atrim=duration=${sec(b - a)}[aout]`);
  return { inputs, filter: parts.join(';') };
}
