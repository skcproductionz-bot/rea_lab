// What can be generated, by whom, and what it costs.
// SKC's rule: paid AI is for ROUGH passes only (blocking, base meshes, rigs, quick looks at an idea).
// Detailing and every art pass happen locally: in Kiln, Lathe, Strobe and Grain, with free open-source
// assets and tools on the Mac. So every model here defaults to its cheapest, fastest settings.
//
// Each model: { id, kind, provider, via?, billing: 'usd' | 'plan', estimate(input) -> USD,
//               prepare(args) -> provider input, collect(result) -> [{ url | bytes, ext }] }
// billing 'plan': paid from the plan's own credits (Meshy Pro, the ElevenLabs free plan), not dollars.
import { falQueue, meshyTask, elevenAudio, hfSpeech } from './providers.js';

const SIZES = { square: [1024, 1024], landscape: [1024, 768], portrait: [768, 1024], wide: [1280, 720] };
const mp = (w, h) => Math.ceil((w * h) / 1e6); // fal bills images by megapixel, rounded up

const fluxImage = (via) => ({
  kind: 'image', provider: via, via, billing: 'usd',
  summary: 'FLUX.1 schnell picture from a prompt: concept art, reference, a front view to turn into 3D.',
  estimate: ({ size = 'square' }) => 0.003 * mp(...(SIZES[size] || SIZES.square)),
  prepare: ({ prompt, size = 'square', seed }) => {
    const [width, height] = SIZES[size] || SIZES.square;
    return { prompt, image_size: { width, height }, num_images: 1, output_format: 'png', ...(seed != null && { seed }) };
  },
  run: falQueue('fal-ai/flux/schnell', { via }),
  collect: (r) => r.raw.images.map((i) => ({ url: i.url, ext: 'png' })),
});

export const MODELS = [
  { id: 'image.flux', ...fluxImage('fal') },
  { id: 'image.flux-hf', ...fluxImage('huggingface'), summary: 'The same FLUX.1 schnell picture, billed through Hugging Face.' },

  {
    id: 'model.trellis', kind: 'model', provider: 'fal', billing: 'usd',
    summary: 'Rough textured 3D model (GLB) from a picture, or from a prompt (a FLUX picture is made first). Good for blocking out a scene.',
    estimate: ({ image }) => 0.02 + (image ? 0 : 0.003),
    needsImage: true,
    prepare: ({ imageUrl, seed }) => ({ image_url: imageUrl, texture_size: '1024', ...(seed != null && { seed }) }),
    run: falQueue('fal-ai/trellis'),
    collect: (r) => [{ url: r.raw.model_mesh.url, ext: 'glb' }],
  },
  {
    id: 'model.hunyuan', kind: 'model', provider: 'fal', billing: 'usd',
    summary: 'Cleaner 3D model from a prompt (Hunyuan3D 3.1 Pro). Costs about $0.38, so use Trellis for quick ideas.',
    estimate: ({ geometryOnly }) => 0.375,
    prepare: ({ prompt, geometryOnly }) => ({ prompt, generate_type: geometryOnly ? 'Geometry' : 'Normal', enable_pbr: false }),
    run: falQueue('fal-ai/hunyuan-3d/v3.1/pro/text-to-3d'),
    collect: (r) => [{ url: (r.raw.model_glb || r.raw.model_urls?.glb).url, ext: 'glb' }],
  },
  {
    id: 'model.meshy', kind: 'model', provider: 'meshy', billing: 'plan',
    summary: 'Meshy text-to-3D (needs a Meshy Pro plan). Untextured base mesh by default; 5 to 20 plan credits.',
    estimate: () => 0, credits: ({ textured }) => (textured ? 30 : 20),
    prepare: ({ prompt, textured, polycount }) => ({ prompt, should_texture: !!textured, ...(textured && { texture_model: 'meshy-7' }), ...(polycount && { should_remesh: true, target_polycount: polycount }), target_formats: ['glb'] }),
    run: meshyTask('text-to-3d'),
    collect: (r) => [{ url: (r.raw.output || r.raw).model_urls.glb, ext: 'glb' }],
  },
  {
    id: 'model.meshy-rig', kind: 'rig', provider: 'meshy', billing: 'plan',
    summary: 'Meshy auto-rig for a humanoid model made by a Meshy task (needs Pro). 5 plan credits.',
    estimate: () => 0, credits: () => 5,
    prepare: ({ taskId }) => ({ input_task_id: taskId }),
    run: meshyTask('rigging'),
    collect: (r) => { const o = r.raw.output || r.raw.result || r.raw; const u = o.rigged_character_glb_url || o.model_urls?.glb; return u ? [{ url: u, ext: 'glb' }] : []; },
  },

  {
    id: 'video.kling', kind: 'video', provider: 'fal', billing: 'usd',
    summary: 'A 5 or 10 second video clip from a prompt (Kling 2.5 Turbo Pro), for animatics and mood. $0.35 for 5 s.',
    estimate: ({ seconds = 5 }) => (+seconds >= 10 ? 0.7 : 0.35),
    prepare: ({ prompt, seconds = 5, aspect = '16:9' }) => ({ prompt, duration: +seconds >= 10 ? '10' : '5', aspect_ratio: aspect }),
    run: falQueue('fal-ai/kling-video/v2.5-turbo/pro/text-to-video'),
    collect: (r) => [{ url: r.raw.video.url, ext: 'mp4' }],
  },
  {
    id: 'video.kling-image', kind: 'video', provider: 'fal', billing: 'usd',
    summary: 'Animate a still picture into a 5 or 10 second clip (Kling 2.5 Turbo Pro). $0.35 for 5 s.',
    estimate: ({ seconds = 5 }) => (+seconds >= 10 ? 0.7 : 0.35),
    needsImage: true, imageRequired: true,
    prepare: ({ prompt, imageUrl, seconds = 5 }) => ({ prompt, image_url: imageUrl, duration: +seconds >= 10 ? '10' : '5' }),
    run: falQueue('fal-ai/kling-video/v2.5-turbo/pro/image-to-video'),
    collect: (r) => [{ url: r.raw.video.url, ext: 'mp4' }],
  },

  {
    id: 'speech.eleven', kind: 'speech', provider: 'elevenlabs', billing: 'plan',
    summary: 'Scratch voice-over from text (ElevenLabs). The free plan has 10,000 characters a month.',
    estimate: () => 0, credits: ({ prompt = '' }) => prompt.length,
    prepare: ({ prompt, voice = 'JBFqnCBsd6RMkjVDRZzb' }) => ({ voice, text: prompt }),
    run: elevenAudio(({ voice, text }) => ({ path: `/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, body: { text, model_id: 'eleven_multilingual_v2' } })),
    collect: (r) => [{ bytes: r.bytes, ext: 'mp3' }],
  },
  {
    id: 'music.eleven', kind: 'music', provider: 'elevenlabs', billing: 'plan',
    summary: 'A temp music track from a prompt (ElevenLabs Music), 3 to 300 seconds. The free plan has a few minutes a month.',
    estimate: () => 0, credits: ({ seconds = 30 }) => Math.round(seconds),
    prepare: ({ prompt, seconds = 30, instrumental = true }) => ({ prompt, music_length_ms: Math.round(Math.min(300, Math.max(3, seconds)) * 1000), force_instrumental: !!instrumental }),
    run: elevenAudio((b) => ({ path: '/v1/music?output_format=mp3_44100_128', body: b })),
    collect: (r) => [{ bytes: r.bytes, ext: 'mp3' }],
  },
  {
    id: 'sfx.eleven', kind: 'sfx', provider: 'elevenlabs', billing: 'plan',
    summary: 'A sound effect from a prompt (ElevenLabs), 0.5 to 30 seconds.',
    estimate: () => 0, credits: ({ seconds = 3 }) => Math.round(seconds),
    prepare: ({ prompt, seconds, loop }) => ({ text: prompt, ...(seconds && { duration_seconds: Math.min(30, Math.max(0.5, +seconds)) }), loop: !!loop }),
    run: elevenAudio((b) => ({ path: '/v1/sound-generation?output_format=mp3_44100_128', body: b })),
    collect: (r) => [{ bytes: r.bytes, ext: 'mp3' }],
  },
  {
    id: 'speech.kokoro-hf', kind: 'speech', provider: 'huggingface', billing: 'usd',
    summary: 'Scratch voice-over from text with the open Kokoro model, through Hugging Face. A fraction of a cent.',
    estimate: ({ prompt = '' }) => Math.max(0.001, prompt.length * 0.000002), // provider price varies; this is a ceiling guess
    prepare: ({ prompt, voice = 'af_heart' }) => ({ model: 'hexgrad/Kokoro-82M', voice, input: prompt }),
    run: hfSpeech(),
    collect: (r) => [{ bytes: r.bytes, ext: /wav/.test(r.raw.contentType || '') ? 'wav' : 'mp3' }],
  },
];

// The model used when only a kind is named, in order of preference (the first with a key wins).
export const DEFAULTS = {
  image: ['image.flux', 'image.flux-hf'],
  model: ['model.trellis', 'model.meshy'],
  rig: ['model.meshy-rig'],
  video: ['video.kling'],
  speech: ['speech.eleven', 'speech.kokoro-hf'],
  music: ['music.eleven'],
  sfx: ['sfx.eleven'],
};

export const findModel = (id) => MODELS.find((m) => m.id === id);
