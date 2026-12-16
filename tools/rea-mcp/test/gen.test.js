// AI generation: the spending guard, keys, and each service's calls, against a stand-in network.
// Nothing here reaches a real service or spends money.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generate, estimate, listModels } from '../gen/index.js';
import { Budget } from '../gen/budget.js';
import { getKey } from '../gen/keys.js';
import { runBatch } from '../batch.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rea-gen-test-'));
const noStore = { get: async () => null };
const keys = (k) => ({ env: k, store: noStore });

// A stand-in for fetch: routes are matched by URL prefix, and every call is recorded.
function fakeNet(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    const r = Object.entries(routes).filter(([p]) => url.startsWith(p)).sort((a, b) => b[0].length - a[0].length)[0]; // longest match wins
    if (!r) return new Response('not found: ' + url, { status: 404 });
    const v = typeof r[1] === 'function' ? r[1](url, init) : r[1];
    if (v instanceof Uint8Array) return new Response(v, { status: 200, headers: { 'content-type': 'audio/mpeg', 'character-cost': '11' } });
    if (v && v.httpStatus) return new Response(JSON.stringify(v.body), { status: v.httpStatus });
    return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

// fal's queue for one model: submit, one IN_PROGRESS, then COMPLETED, then the result.
function falRoutes(model, result, base = 'https://queue.fal.run') {
  let polls = 0;
  const app = model.split('/').slice(0, 2).join('/');
  return {
    [`${base}/${model}`]: { request_id: 'req1', status_url: `https://queue.fal.run/${app}/requests/req1/status`, response_url: `https://queue.fal.run/${app}/requests/req1` },
    [`https://queue.fal.run/${app}/requests/req1/status`]: () => ({ status: polls++ ? 'COMPLETED' : 'IN_PROGRESS' }),
    [`https://queue.fal.run/${app}/requests/req1`]: result,
  };
}
const png = new Uint8Array([137, 80, 78, 71]);

test('the budget refuses a job past the monthly cap and asks above the limit', () => {
  const b = new Budget(tmp());
  assert.equal(b.check(0.5), null);
  assert.equal(b.check(2.5).needsApproval, true, 'over $2 needs a yes');
  assert.equal(b.check(2.5, { confirm: true }), null);
  b.start({ id: 'a', billing: 'usd', estimateUsd: 24 }); b.finish('a', { status: 'done', usd: 24 });
  assert.throws(() => b.check(1.5, { confirm: true }), /would pass the monthly cap: \$24.00 of \$25.00/);
  assert.equal(b.check(0.9), null);
  b.start({ id: 'f', billing: 'usd', estimateUsd: 5 }); b.finish('f', { status: 'failed' });
  assert.equal(b.status().spentUsd, 24, 'a failed job costs nothing');
  b.start({ id: 'p', billing: 'plan', estimateUsd: 0 });
  assert.equal(b.check(100, { billing: 'plan' }), null, 'plan credits are not dollars');
  fs.writeFileSync(b.configFile, JSON.stringify({ monthlyCapUsd: 50, askAboveUsd: 1 }));
  assert.equal(b.check(1.5).needsApproval, true);
  assert.equal(b.check(20, { confirm: true }), null);
});

test('keys come from the environment first, then the Keychain', async () => {
  assert.equal(await getKey('fal', { env: { FAL_KEY: 'k1' }, store: { get: async () => 'k2' } }), 'k1');
  assert.equal(await getKey('fal', { env: {}, store: { get: async () => 'k2' } }), 'k2');
  assert.equal(await getKey('meshy', keys({})), null);
  await assert.rejects(getKey('midjourney', keys({})), /Unknown provider/);
});

test('no key: a clear message naming where to get one, and nothing spent', async () => {
  const dir = tmp();
  await assert.rejects(generate({ kind: 'image', prompt: 'x' }, { ...keys({}), budget: new Budget(dir) }), /fal\.ai has no API key yet\. Make one at https:\/\/fal\.ai\/dashboard\/keys, then run: npm run rea -- gen key fal/);
  assert.equal(new Budget(dir).entries().length, 0);
});

test('image via fal: queue calls, the key header, the file saved and the cost written', async () => {
  const dir = tmp(), out = tmp();
  const net = fakeNet({ ...falRoutes('fal-ai/flux/schnell', { images: [{ url: 'https://cdn.fal/x.png' }] }), 'https://cdn.fal/': png });
  const r = await generate({ kind: 'image', prompt: 'A red Chair!', size: 'wide', out }, { ...keys({ FAL_KEY: 'secret' }), fetch: net.fetch, budget: new Budget(dir), pollMs: 1 });
  assert.equal(r.model, 'image.flux');
  assert.equal(r.costUsd, 0.003);
  assert.match(path.basename(r.files[0]), /^a-red-chair-\d{8}-[0-9a-f]{6}\.png$/);
  assert.deepEqual([...fs.readFileSync(r.files[0])], [...png]);
  const submit = net.calls[0];
  assert.equal(submit.url, 'https://queue.fal.run/fal-ai/flux/schnell');
  assert.equal(submit.headers.Authorization, 'Key secret');
  assert.deepEqual(submit.body.image_size, { width: 1280, height: 720 });
  const e = new Budget(dir).entries()[0];
  assert.equal(e.status, 'done'); assert.equal(e.usd, 0.003);
  assert.ok(!JSON.stringify(new Budget(dir).entries()).includes('secret'), 'the key never reaches the ledger');
});

test('the same image through Hugging Face uses the router and a Bearer token', async () => {
  const base = 'https://router.huggingface.co/fal-ai';
  let polls = 0;
  const net = fakeNet({
    [`${base}/fal-ai/flux/schnell?_subdomain=queue`]: { request_id: 'r9', response_url: 'https://queue.fal.run/fal-ai/flux/requests/r9' },
    [`${base}/fal-ai/flux/requests/r9/status`]: () => ({ status: polls++ ? 'COMPLETED' : 'IN_QUEUE' }),
    [`${base}/fal-ai/flux/requests/r9`]: { images: [{ url: 'https://cdn.fal/y.png' }] },
    'https://cdn.fal/': png,
  });
  const r = await generate({ model: 'image.flux-hf', prompt: 'a lamp', out: tmp() }, { ...keys({ HF_TOKEN: 'hf_x' }), fetch: net.fetch, budget: new Budget(tmp()), pollMs: 1 });
  assert.equal(r.service, 'Hugging Face');
  assert.equal(net.calls[0].headers.Authorization, 'Bearer hf_x');
  assert.equal(net.calls[1].url, `${base}/fal-ai/flux/requests/r9/status?_subdomain=queue`);
});

test('with only a Hugging Face token, kind "image" falls back to Hugging Face', async () => {
  const e = await estimate({ kind: 'image', prompt: 'x' }, keys({ HF_TOKEN: 'hf' }));
  assert.equal(e.model, 'image.flux-hf');
});

test('a rough 3D model from a prompt makes a FLUX picture first, then Trellis; each is billed once', async () => {
  const dir = tmp(), out = tmp();
  const net = fakeNet({
    ...falRoutes('fal-ai/flux/schnell', { images: [{ url: 'https://cdn.fal/front.png' }] }),
    ...falRoutes('fal-ai/trellis', { model_mesh: { url: 'https://cdn.fal/m.glb' } }),
    'https://cdn.fal/': png,
  });
  const r = await generate({ kind: 'model', prompt: 'a wooden barrel', out }, { ...keys({ FAL_KEY: 'k' }), fetch: net.fetch, budget: new Budget(dir), pollMs: 1 });
  assert.equal(r.model, 'model.trellis');
  assert.ok(r.files[0].endsWith('.glb'));
  assert.ok(r.startingPicture.endsWith('.png'));
  const trellis = net.calls.find((c) => c.url === 'https://queue.fal.run/fal-ai/trellis');
  assert.match(trellis.body.image_url, /^data:image\/png;base64,/);
  assert.equal(new Budget(dir).status().spentUsd, 0.023, '$0.003 picture + $0.02 model, not counted twice');
});

test('a job over the ask limit spends nothing until confirmed', async () => {
  const dir = tmp();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ askAboveUsd: 0.3 }));
  const net = fakeNet({});
  const r = await generate({ kind: 'video', prompt: 'waves at dusk' }, { ...keys({ FAL_KEY: 'k' }), fetch: net.fetch, budget: new Budget(dir), pollMs: 1 });
  assert.equal(r.needsApproval, true);
  assert.equal(r.estimateUsd, 0.35);
  assert.equal(net.calls.length, 0, 'no call was made');
  assert.equal(new Budget(dir).entries().length, 0);
});

test('a failed job is written as failed and costs nothing', async () => {
  const dir = tmp();
  const net = fakeNet({ 'https://queue.fal.run/fal-ai/flux/schnell': { httpStatus: 401, body: { detail: 'bad key' } } });
  await assert.rejects(generate({ kind: 'image', prompt: 'x', out: tmp() }, { ...keys({ FAL_KEY: 'k' }), fetch: net.fetch, budget: new Budget(dir) }), /HTTP 401 \(check the API key\): bad key/);
  const b = new Budget(dir);
  assert.equal(b.entries()[0].status, 'failed');
  assert.equal(b.status().spentUsd, 0);
});

test('Meshy: v2 task, polled until SUCCEEDED, GLB downloaded, plan credits not dollars', async () => {
  let polls = 0;
  const net = fakeNet({
    'https://api.meshy.ai/openapi/v2/text-to-3d': { id: 't1' },
    'https://api.meshy.ai/openapi/v2/tasks/t1': () => (polls++ ? { status: 'SUCCEEDED', output: { model_urls: { glb: 'https://assets.meshy.ai/a.glb' } } } : { status: 'IN_PROGRESS' }),
    'https://assets.meshy.ai/': png,
  });
  const dir = tmp();
  const r = await generate({ model: 'model.meshy', prompt: 'a sword', out: tmp() }, { ...keys({ MESHY_API_KEY: 'msy_k' }), fetch: net.fetch, budget: new Budget(dir), pollMs: 1 });
  assert.equal(r.costUsd, 0);
  assert.equal(r.planCredits, 20);
  assert.equal(net.calls[0].headers.Authorization, 'Bearer msy_k');
  assert.equal(net.calls[0].body.should_texture, false, 'a rough pass: untextured base mesh');
  assert.equal(new Budget(dir).status().spentUsd, 0);
});

test('ElevenLabs: speech, music and sound effects post to the right routes with xi-api-key', async () => {
  const audio = new Uint8Array([73, 68, 51]);
  const net = fakeNet({ 'https://api.elevenlabs.io/': audio });
  const o = { ...keys({ ELEVENLABS_API_KEY: 'el' }), fetch: net.fetch, budget: new Budget(tmp()) };
  const a = await generate({ kind: 'speech', prompt: 'Hello there', out: tmp() }, o);
  const m = await generate({ kind: 'music', prompt: 'calm piano', seconds: 20, out: tmp() }, o);
  const s = await generate({ kind: 'sfx', prompt: 'door creak', seconds: 2, out: tmp() }, o);
  assert.ok([a, m, s].every((r) => r.files[0].endsWith('.mp3')));
  assert.match(net.calls[0].url, /\/v1\/text-to-speech\/[A-Za-z0-9]+\?output_format=mp3_44100_128$/);
  assert.equal(net.calls[1].url, 'https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128');
  assert.equal(net.calls[1].body.music_length_ms, 20000);
  assert.equal(net.calls[2].url, 'https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128');
  assert.equal(net.calls[2].body.duration_seconds, 2);
  assert.ok(net.calls.every((c) => c.headers['xi-api-key'] === 'el'));
});

test('every model has a price and a summary, and says whether it is ready', async () => {
  const list = await listModels(keys({ FAL_KEY: 'k' }));
  for (const m of list) { assert.ok(m.about.length > 10, m.id); assert.equal(typeof m.ready, 'boolean'); }
  assert.equal(list.find((m) => m.id === 'image.flux').ready, true);
  assert.equal(list.find((m) => m.id === 'model.meshy').ready, false);
  for (const kind of ['image', 'model', 'video', 'speech', 'music', 'sfx']) assert.ok(list.some((m) => m.kind === kind && m.default), kind);
});

test('a batch "generate" step saves its file into a variable for later steps', async () => {
  const seen = [];
  const report = await runBatch({ app: 'kiln', steps: [
    { generate: { kind: 'image', prompt: 'a ${thing}', out: 'gen' }, as: 'concept' },
    { generate: { kind: 'model', image: '${concept}' } },
  ] }, {
    baseDir: '/jobs', vars: { thing: 'rock' },
    start: async () => {}, // no app needed for generate steps
    generate: async (g) => { seen.push(g); return { files: [g.out ? g.out + '/a.png' : '/x/m.glb'], model: 'm', costUsd: 0.01 }; },
  });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(seen[0].prompt, 'a rock');
  assert.equal(seen[0].out, '/jobs/gen');
  assert.equal(seen[1].image, '/jobs/gen/a.png');
});

test('a batch "generate" step that needs approval stops with how to approve it', async () => {
  const report = await runBatch({ app: 'kiln', steps: [{ generate: { kind: 'video', prompt: 'x' } }] }, {
    start: async () => {},
    generate: async () => ({ needsApproval: true, message: 'This job costs about $3.00, more than the $2.00 you asked to approve. Ask the user, then run it again with confirm: true.' }),
  });
  assert.equal(report.ok, false);
  assert.match(report.jobs[0].error, /add "confirm": true to this step/);
});
