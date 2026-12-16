// generate(): pick a model, check the budget, run it, save the files, write the ledger.
// Used by the MCP tools (rea_generate...), `rea gen` and the batch step { "generate": ... }.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MODELS, DEFAULTS, findModel } from './models.js';
import { getKey, keyStatus, PROVIDERS } from './keys.js';
import { Budget } from './budget.js';

export const KINDS = Object.keys(DEFAULTS);
export const outRoot = () => process.env.REA_GEN_OUT || path.join(os.homedir(), 'REA', 'Generated');
const abs = (p) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
const slug = (s) => String(s || 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'untitled';
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

// Every model, with its price note and whether its service has a key yet.
export async function listModels(opts = {}) {
  const keys = await keyStatus(opts);
  return MODELS.map((m) => ({
    id: m.id, kind: m.kind, service: PROVIDERS[m.provider].name, ready: keys[m.provider], billing: m.billing,
    about: m.summary, default: DEFAULTS[m.kind][0] === m.id,
  }));
}

async function pickModel(kind, model, opts) {
  if (model) {
    const m = findModel(model);
    if (!m) throw new Error(`Unknown model "${model}". Models: ${MODELS.map((x) => x.id).join(', ')}`);
    return m;
  }
  if (!DEFAULTS[kind]) throw new Error(`Name a kind (${KINDS.join(', ')}) or a model`);
  for (const id of DEFAULTS[kind]) { const m = findModel(id); if (await getKey(m.provider, opts)) return m; }
  return findModel(DEFAULTS[kind][0]); // so the "no key" error names the service to set up
}

// The price of a job without running it. `image` is a path or URL when the model starts from a picture.
export async function estimate(args, opts = {}) {
  const m = await pickModel(args.kind, args.model, opts);
  const usd = m.estimate(args);
  return { model: m.id, service: PROVIDERS[m.provider].name, billing: m.billing, estimateUsd: +usd.toFixed(4), ...(m.credits && { planCredits: m.credits(args) }) };
}

// args: { kind | model, prompt, image?, out?, confirm?, ...model options }
// opts: { fetch, budget, env, store, log } (the tests pass stand-ins)
// Returns { files, model, costUsd } or { needsApproval, estimateUsd, message } (nothing was spent).
export async function generate(args, opts = {}) {
  const { fetch = globalThis.fetch, budget = new Budget(), log = () => {} } = opts;
  const m = await pickModel(args.kind, args.model, opts);
  if (m.imageRequired && !args.image) throw new Error(`${m.id} starts from a picture: give image (a file path or URL)`);
  if (!m.needsImage && !args.prompt) throw new Error('Give a prompt');
  if (m.needsImage && !args.image && !args.prompt) throw new Error('Give a prompt or an image');
  const key = await getKey(m.provider, opts);
  if (!key) {
    const p = PROVIDERS[m.provider];
    throw Object.assign(new Error(`${p.name} has no API key yet. Make one at ${p.url}, then run: npm run rea -- gen key ${m.provider}`), { code: 'no_key' });
  }

  const usd = m.estimate(args);
  const gate = budget.check(usd, { confirm: !!args.confirm, billing: m.billing });
  if (gate) return { ...gate, model: m.id, service: PROVIDERS[m.provider].name, spent: false };

  const id = new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + crypto.randomBytes(3).toString('hex');
  budget.start({ id, model: m.id, provider: m.provider, billing: m.billing, estimateUsd: +usd.toFixed(4), prompt: String(args.prompt || '').slice(0, 200) });
  let subUsd = 0; // the starting picture is billed as its own job
  try {
    const input = { ...args };
    // A model that starts from a picture: use the one given, or make one with FLUX first.
    if (m.needsImage) {
      if (args.image) input.imageUrl = await imageUrl(args.image);
      else {
        const outDir = args.out && path.extname(args.out) ? path.dirname(args.out) : args.out;
        const img = await generate({ kind: 'image', prompt: args.prompt + ', single object, centred, plain light background, full view', out: outDir, confirm: true }, { ...opts, budget });
        if (img.needsApproval) throw new Error('Could not make the starting picture');
        subUsd = img.costUsd;
        input.files = img.files;
        input.imageUrl = await imageUrl(img.files[0]);
      }
    }
    const result = await m.run({ input: m.prepare(input), key, fetch, log, signal: opts.signal, ...(opts.pollMs && { pollMs: opts.pollMs }) });
    const files = await save(m.collect(result), args, id, fetch);
    const own = Math.max(0, usd - subUsd);
    budget.finish(id, { status: 'done', usd: +own.toFixed(4), files });
    return { files, ...(input.files && { startingPicture: input.files[0] }), model: m.id, service: PROVIDERS[m.provider].name, costUsd: m.billing === 'usd' ? +usd.toFixed(4) : 0, ...(m.credits && { planCredits: m.credits(args) }), id, budget: budget.status() };
  } catch (e) {
    budget.finish(id, { status: 'failed', error: e.message });
    throw e;
  }
}

// A local picture is sent inline as a data: URL (fal accepts those); a URL is passed through.
async function imageUrl(src) {
  if (/^(https?:|data:)/.test(src)) return src;
  const p = abs(src);
  const ext = path.extname(p).slice(1).toLowerCase();
  if (!MIME[ext]) throw new Error(`Use a PNG, JPEG or WebP picture, not ${path.basename(p)}`);
  return `data:${MIME[ext]};base64,${fs.readFileSync(p).toString('base64')}`;
}

// Downloads results straight away (Meshy deletes them after 3 days, fal URLs expire too).
async function save(items, args, id, fetch) {
  if (!items.length) throw new Error('The service finished but returned no file');
  const dir = args.out && !path.extname(args.out) ? abs(args.out) : args.out ? path.dirname(abs(args.out)) : path.join(outRoot(), new Date().toISOString().slice(0, 10));
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const name = args.out && path.extname(args.out) && i === 0 ? path.basename(args.out) : `${slug(args.prompt || args.kind)}-${id}${items.length > 1 ? '-' + (i + 1) : ''}.${it.ext}`;
    let bytes = it.bytes;
    if (!bytes) {
      const res = await fetch(it.url);
      if (!res.ok) throw new Error(`Could not download the result (HTTP ${res.status})`);
      bytes = new Uint8Array(await res.arrayBuffer());
    }
    const file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    files.push(file);
  }
  return files;
}

export { Budget } from './budget.js';
export { keyStatus, keychain, PROVIDERS } from './keys.js';
