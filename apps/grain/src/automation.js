// Grain's commands for the control socket (see shared/automation/README.md).
// Times are whole frames at the timeline frame rate (project.fps); fades and dissolves are in seconds.
// media.import and lut.load run in the main process (they read files); everything else runs here.

import { exposeAutomation, params, S, findIn } from '../../../shared/automation/registry.js';
import { Graph } from '../../../shared/core/graph.js';
import { COLOR_TYPES, defaultGrade } from '../../../shared/color/color-nodes.js';

const CORRECTOR_KEYS = ['lift', 'gamma', 'gain', 'offset', 'liftM', 'gammaM', 'gainM', 'offsetM', 'contrast', 'pivot', 'sat', 'hue', 'temp', 'tint', 'curve', 'curveR', 'curveG', 'curveB'];

export function registerGrainAutomation(G) {
  const P = () => G.project;
  const T = G.T;
  const media = (ref) => findIn(P().media, ref, 'media item');
  const clip = (ref) => findIn(P().clips, ref, 'clip');
  const clips = (refs) => refs.map(clip);
  const tc = (f) => G.timecode(f, P().fps);
  const clipSummary = (c) => ({
    id: c.id, name: c.name, track: c.track, media: T.mediaOf(P(), c)?.name ?? null, start: c.start, dur: c.dur, in: c.in, end: T.endOf(c),
    timecode: `${tc(c.start)} - ${tc(T.endOf(c))}`, opacity: c.opacity, scale: c.scale, x: c.x, y: c.y, volume: c.volume,
    dissolve: +(c.trans / P().fps).toFixed(3), fadeIn: +(c.fadeIn / P().fps).toFixed(3), fadeOut: +(c.fadeOut / P().fps).toFixed(3), linked: c.link, graded: !!c.grade,
  });
  const edited = () => G.edited();
  // Opens a clip's grade as a node graph, lets fn change it, and stores it back.
  function withGrade(c, fn) {
    const g = new Graph(COLOR_TYPES);
    g.ctx.luts = G.luts;
    if (c.grade) g.load(c.grade); else defaultGrade(g);
    const out = fn(g);
    c.grade = g.toJSON();
    G.gradeChanged(c);
    return out;
  }
  const corrector = (g) => g.nodes.find((n) => n.id === g.disp && n.type === 'corrector') || g.nodes.find((n) => n.type === 'corrector');

  const commands = {
    'project.info': {
      description: 'The project: size, frame rate, duration, playhead, In/Out range, media pool, tracks and every clip (frames and timecode).',
      run: () => { const p = P(); return { ...G.file(), name: p.name, fps: p.fps, width: p.width, height: p.height, duration: T.duration(p), playhead: G.player.frame, range: p.range, page: G.page(), media: p.media.map((m) => ({ id: m.id, name: m.name, kind: m.kind, path: m.path, seconds: m.dur, width: m.w, height: m.h, fps: m.fps, audio: m.hasAudio, proxy: !!m.proxy })), tracks: p.tracks, clips: p.clips.map(clipSummary) }; },
    },
    'media.add': {
      description: 'Adds probed media to the pool (used by media.import, which probes the files by path).',
      params: params({ infos: S.arr({ type: 'object' }, 'Probe results from the main process') }),
      run: async ({ infos }) => {
        const before = new Set(P().media.map((m) => m.id));
        await G.importMedia(infos);
        const added = P().media.filter((m) => !before.has(m.id));
        return { added: added.map((m) => ({ id: m.id, name: m.name, kind: m.kind, seconds: m.dur })), errors: infos.filter((i) => i.error).map((i) => `${i.path}: ${i.error}`) };
      },
    },
    'clips.place': {
      description: 'Put a media item on the timeline (its sound goes on the audio track too). Default: at the end of the track.',
      params: params({ media: S.ref('Media id or name'), start: S.opt(S.int('Start frame')), track: S.opt(S.str('Video track, default V1')), audioTrack: S.opt(S.str('Audio track, default A1')), duration: S.opt(S.int('Length in frames (default the whole file; stills 5 s)')), in: S.opt(S.int('Skip this many frames of the source')) }),
      run: ({ media: ref, start, track = 'V1', audioTrack = 'A1', duration, in: skip = 0 }) => {
        const p = P(), m = media(ref);
        for (const t of [track, audioTrack]) if (!T.trackOf(p, t)) throw new Error(`No track ${t}. Tracks: ${p.tracks.map((x) => x.id).join(', ')}`);
        const at = start ?? Math.max(0, ...p.clips.filter((x) => x.track === (m.kind === 'audio' ? audioTrack : track)).map(T.endOf));
        const avail = T.mediaFrames(p, m) - skip;
        if (avail <= 0) throw new Error(`${m.name} is shorter than in = ${skip}`);
        const made = T.placeMedia(p, m, at, track, audioTrack, Math.min(duration || avail, avail));
        if (skip) for (const c of made) c.in = skip;
        G.timeline.select(made.map((x) => x.id)); edited();
        return made.map(clipSummary);
      },
    },
    'clips.set': {
      description: 'Change clips: name, opacity, zoom (scale), position x and y (-1 to 1), volume, dissolve in, fade in and fade out (seconds).',
      params: params({ clips: S.arr({ type: 'string' }, 'Clip ids'), name: S.opt(S.str('Name')), opacity: S.opt(S.num('0 to 1')), scale: S.opt(S.num('Zoom, 1 = fit')), x: S.opt(S.num('-1 to 1')), y: S.opt(S.num('-1 to 1')), volume: S.opt(S.num('0 to 2')), dissolve: S.opt(S.num('Seconds')), fadeIn: S.opt(S.num('Seconds')), fadeOut: S.opt(S.num('Seconds')) }),
      run: (p) => {
        const fps = P().fps, list = clips(p.clips);
        for (const c of list) {
          const isV = T.trackOf(P(), c.track).kind === 'video';
          if (p.name != null) c.name = p.name;
          for (const k of ['opacity', 'scale', 'x', 'y']) if (p[k] != null && isV) c[k] = p[k];
          if (p.volume != null && !isV) c.volume = p.volume;
          if (p.dissolve != null && isV) c.trans = Math.min(c.dur, Math.round(p.dissolve * fps));
          if (p.fadeIn != null) c.fadeIn = Math.min(c.dur, Math.round(p.fadeIn * fps));
          if (p.fadeOut != null) c.fadeOut = Math.min(c.dur, Math.round(p.fadeOut * fps));
        }
        edited(); return list.map(clipSummary);
      },
    },
    'clips.move': {
      description: 'Move clips by a number of frames, and optionally onto another track. What they land on is overwritten.',
      params: params({ clips: S.arr({ type: 'string' }, 'Clip ids'), by: S.int('Frames, negative = earlier'), track: S.opt(S.str('Move them all to this track')), withLinked: S.opt(S.bool('Also move linked audio/video (default true)')) }),
      run: ({ clips: ids, by, track, withLinked = true }) => {
        let list = clips(ids);
        if (withLinked) list = [...new Set(list.flatMap((c) => T.linked(P(), c)))];
        const map = {};
        if (track) { if (!T.trackOf(P(), track)) throw new Error('No track ' + track); for (const c of list) if (T.trackOf(P(), c.track).kind === T.trackOf(P(), track).kind) map[c.track] = track; }
        const moved = T.move(P(), list, by, map); edited();
        return { movedBy: moved, clips: list.map(clipSummary) };
      },
    },
    'clips.trim': {
      description: 'Trim the start or end of a clip by frames (positive = later). With ripple the clips after it close up or make room.',
      params: params({ clip: S.str('Clip id'), edge: S.oneOf(['start', 'end'], 'Which end'), by: S.int('Frames'), ripple: S.opt(S.bool('Ripple the rest of the track')) }),
      run: ({ clip: ref, edge, by, ripple }) => { const c = clip(ref); const d = T.trim(P(), c, edge, by, !!ripple); edited(); return { trimmedBy: d, clip: clipSummary(c) }; },
    },
    'clips.split': {
      description: 'Cut clips at a frame (default the playhead), on all tracks or only some.',
      params: params({ frame: S.opt(S.int('Frame')), tracks: S.opt(S.arr({ type: 'string' }, 'Only these tracks')) }),
      run: ({ frame, tracks }) => { const made = T.splitAt(P(), frame ?? G.player.frame, tracks || null); edited(); return { made: made.map(clipSummary) }; },
    },
    'clips.delete': {
      description: 'Delete clips. With ripple the gap closes.',
      params: params({ clips: S.arr({ type: 'string' }, 'Clip ids'), ripple: S.opt(S.bool('Close the gap')) }),
      run: ({ clips: ids, ripple }) => { const list = clips(ids); T.remove(P(), list, !!ripple); for (const c of list) G.timeline.sel.delete(c.id); edited(); return { deleted: list.length }; },
    },
    'tracks.add': { description: 'Add a video or audio track.', params: params({ kind: S.oneOf(['video', 'audio'], 'Kind') }), run: ({ kind }) => { const t = T.addTrack(P(), kind); edited(); return t || P().tracks; } },
    'timeline.settings': {
      description: 'Frame rate and size of the timeline. Changing the rate keeps every clip at the same time.',
      params: params({ fps: S.opt(S.num('23.976, 24, 25, 29.97, 30, 50, 59.94 or 60')), width: S.opt(S.int('Width')), height: S.opt(S.int('Height')) }),
      run: (p) => G.setTimeline(p),
    },
    'timeline.range': {
      description: 'Set the In and Out marks (frames), or clear them with clear: true.',
      params: params({ in: S.opt(S.int('In frame')), out: S.opt(S.int('Out frame')), clear: S.opt(S.bool('Remove the marks')) }),
      run: (p) => { const pr = P(); pr.range = p.clear ? null : { in: p.in ?? 0, out: p.out ?? T.duration(pr) }; if (pr.range && pr.range.out <= pr.range.in) throw new Error('Out must be after In'); G.timeline.drawRuler(); G.commit(); return { range: pr.range }; },
    },
    'playhead.set': { description: 'Move the playhead to a frame.', params: params({ frame: S.int('Frame') }), run: ({ frame }) => { G.player.pause(); G.player.seek(frame); return { frame: G.player.frame, timecode: tc(G.player.frame) }; } },
    'page.set': { description: 'Show the Edit, Color or Deliver page.', params: params({ page: S.oneOf(['edit', 'color', 'deliver'], 'Page') }), run: ({ page }) => { G.setPage(page); return { page }; } },
    'color.grade': {
      description: 'Grade clips with the primary corrector: lift, gamma, gain, offset ([r, g, b] around 0) and their masters (liftM...), contrast, pivot, sat, hue, temp, tint, and curves ([[x, y], ...] from 0 to 1). reset: true starts from a clean grade.',
      params: params({ clips: S.arr({ type: 'string' }, 'Clip ids'), settings: S.opt(S.map('Corrector settings')), reset: S.opt(S.bool('Start from a fresh grade')) }),
      run: ({ clips: ids, settings = {}, reset }) => {
        for (const k of Object.keys(settings)) if (!CORRECTOR_KEYS.includes(k)) throw new Error(`The corrector has no setting "${k}". It has: ${CORRECTOR_KEYS.join(', ')}`);
        return clips(ids).map((c) => withGrade(c, (g) => {
          if (reset) defaultGrade(g);
          let nd = corrector(g);
          if (!nd) { const out = g.byId(g.disp); nd = g.addNode('corrector', (out?.x || 0) + 200, out?.y || 60); if (out) nd.inputs[0] = out.id; g.disp = nd.id; }
          for (const [k, v] of Object.entries(settings)) g.setParam(nd, k, Array.isArray(v) ? JSON.parse(JSON.stringify(v)) : v);
          return { clip: c.id, node: nd.name, settings: Object.fromEntries(CORRECTOR_KEYS.map((k) => [k, nd.params[k]])) };
        }));
      },
    },
    'color.addNode': {
      description: 'Add a node after the grade\'s output: qualifier (HSL key), lut, mono (black and white) or corrector. Its settings are listed by color.nodes.',
      params: params({ clips: S.arr({ type: 'string' }, 'Clip ids'), type: S.oneOf(['corrector', 'qualifier', 'lut', 'mono'], 'Node type'), settings: S.opt(S.map('Settings')) }),
      run: ({ clips: ids, type, settings = {} }) => {
        const known = COLOR_TYPES[type].params.map((q) => q.k);
        for (const k of Object.keys(settings)) if (!known.includes(k)) throw new Error(`${COLOR_TYPES[type].label} has no setting "${k}". It has: ${known.join(', ')}`);
        if (type === 'lut' && settings.lut && !G.luts[settings.lut]) throw new Error(`No LUT "${settings.lut}" loaded. Loaded: ${Object.keys(G.luts).join(', ') || 'none'} (use lut.load)`);
        return clips(ids).map((c) => withGrade(c, (g) => {
          const out = g.byId(g.disp);
          const nd = g.addNode(type, (out?.x || 0) + 200, out?.y || 60, settings);
          if (out) nd.inputs[0] = out.id;
          g.disp = nd.id; g.sel = nd.id;
          return { clip: c.id, node: nd.name };
        }));
      },
    },
    'color.nodes': {
      description: 'The grade node types and their settings, and a clip\'s current grade nodes when you pass clip.',
      params: params({ clip: S.opt(S.str('Clip id')) }),
      run: ({ clip: ref }) => ({
        types: Object.entries(COLOR_TYPES).map(([type, Tp]) => ({ type, label: Tp.label, help: Tp.help, params: Tp.params.map((q) => ({ key: q.k, label: q.label, kind: q.t, default: q.def, ...(q.min != null ? { min: q.min, max: q.max } : {}) })) })),
        luts: Object.keys(G.luts),
        ...(ref ? { grade: clip(ref).grade } : {}),
      }),
    },
    'color.copyGrade': {
      description: 'Copy one clip\'s grade onto other clips.',
      params: params({ from: S.str('Clip id'), to: S.arr({ type: 'string' }, 'Clip ids') }),
      run: ({ from, to }) => { const src = clip(from); if (!src.grade) throw new Error(src.id + ' has no grade'); for (const c of clips(to)) { c.grade = JSON.parse(JSON.stringify(src.grade)); G.gradeChanged(c); } return { copied: to.length }; },
    },
    'luts.add': {
      description: 'Add a .cube LUT from its text (used by lut.load, which reads the file by path).',
      params: params({ name: S.str('File name'), text: S.str('.cube contents') }),
      run: ({ name, text }) => ({ id: G.addLUT(name, text) }),
    },
    'color.exportLUT': {
      description: 'Bake a clip\'s grade into a 33-point .cube LUT file.',
      params: params({ clip: S.str('Clip id'), path: S.str('Absolute output path ending in .cube') }), writes: 'file',
      run: ({ clip: ref, path }) => G.exportLUTTo(clip(ref), path),
    },
    render: {
      description: 'Render the timeline (or the In/Out range) to a movie file with FFmpeg. Can take a while.',
      params: params({
        path: S.str('Absolute output path (.mp4, or .mov for ProRes)'), codec: S.opt(S.oneOf(['h264', 'hevc', 'prores'], 'Default h264')),
        quality: S.opt(S.oneOf(['high', 'medium', 'small'], 'Default medium')), height: S.opt(S.int('Output height, default the timeline height')),
        range: S.opt(S.oneOf(['all', 'inout'], 'Whole timeline (default) or In to Out')), audio: S.opt(S.bool('Include audio, default true')),
      }), writes: 'file',
      run: (p) => G.renderTo(p),
    },
    'project.new': { description: 'Start a new empty project without asking.', run: async () => { await G.newProject(); return G.file(); } },
    'document.load': {
      description: 'Load project text (used by document.open, which reads the file by path).',
      params: params({ text: S.str('The .grain file contents'), path: S.opt(S.str('Where it came from')) }),
      run: ({ text, path }) => { G.load(text, path || null); return { ...G.file(), clips: P().clips.length }; },
    },
    'document.save': {
      description: 'Save the project as a .grain file. Without path, saves over the open file.',
      params: params({ path: S.opt(S.str('Absolute path ending in .grain')) }), writes: 'file',
      run: async ({ path }) => ({ saved: await G.save(path) }),
    },
    undo: { description: 'Undo the last change.', run: () => ({ undone: G.history.undo() }) },
    redo: { description: 'Redo.', run: () => ({ redone: G.history.redo() }) },
  };

  return exposeAutomation({ app: 'grain', version: G.version, commands, api: G.api });
}
