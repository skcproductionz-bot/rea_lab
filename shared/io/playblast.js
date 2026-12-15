// Playblast: records a canvas to a video file while a callback draws each frame.
// Uses the browser's MediaRecorder, preferring MP4 (H.264) and falling back to WebM.
// Frames are drawn at the real frame rate so the video plays at the right speed.

export const videoType = () => ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
  .find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) || null;

export async function recordCanvas(canvas, { fps = 24, from, to, drawFrame, onProgress, signal }) {
  const type = videoType();
  if (!type) throw new Error('This system cannot record video');
  const stream = canvas.captureStream(0), track = stream.getVideoTracks()[0];
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 12e6 }), chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((res) => (rec.onstop = res));
  rec.start();
  const t0 = performance.now();
  for (let f = from; f <= to; f++) {
    if (signal?.aborted) break;
    drawFrame(f);
    track.requestFrame?.();
    onProgress?.((f - from + 1) / (to - from + 1), f);
    const due = t0 + ((f - from + 1) * 1000) / fps;
    await new Promise((r) => setTimeout(r, Math.max(0, due - performance.now())));
  }
  rec.stop();
  await done;
  return { blob: new Blob(chunks, { type }), ext: type.startsWith('video/mp4') ? 'mp4' : 'webm' };
}
