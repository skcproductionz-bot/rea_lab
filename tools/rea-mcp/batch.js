// rea batch: runs a job file against the REA apps with no window showing, then quits them.
// A job is a list of steps for one app; a batch file can hold several jobs. See README.md for the format.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Apps, APPS } from './client.js';
import { launch } from './launch.js';
import { generate as genAsset } from './gen/index.js';

const STEP_KINDS = ['call', 'open', 'script', 'screenshot', 'each', 'generate'];
const PATH_KEYS = new Set(['path', 'folder', 'paths']);

// Accepts { app, steps } or { jobs: [...] }, plus optional vars at the top. Returns { vars, jobs }.
export function normalize(batch) {
  if (!batch || typeof batch !== 'object') throw new Error('A batch file must hold a JSON object');
  const jobs = Array.isArray(batch.jobs) ? batch.jobs : [batch];
  jobs.forEach((j, i) => {
    const where = jobs.length > 1 ? `jobs[${i}]` : 'the job';
    if (!APPS.includes(j.app)) throw new Error(`${where} needs "app": one of ${APPS.join(', ')}`);
    if (!Array.isArray(j.steps) || !j.steps.length) throw new Error(`${where} needs "steps": a list of steps`);
    checkSteps(j.steps, where);
  });
  return { vars: batch.vars || {}, jobs };
}

function checkSteps(steps, where) {
  steps.forEach((s, i) => {
    const kind = STEP_KINDS.find((k) => s && k in s);
    if (!kind) throw new Error(`${where} step ${i + 1} needs one of: ${STEP_KINDS.join(', ')}`);
    if (kind === 'each') {
      if (!Array.isArray(s.steps)) throw new Error(`${where} step ${i + 1}: "each" needs its own "steps"`);
      checkSteps(s.steps, `${where} step ${i + 1}`);
    }
  });
}

// ${name} in any string is replaced by vars[name]. An unknown name is an error, so typos show up early.
export function fill(value, vars) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([\w.]+)\}/g, (_, k) => {
      if (!(k in vars)) throw new Error(`Unknown variable \${${k}}. Known: ${Object.keys(vars).join(', ')}`);
      return String(vars[k]);
    });
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  return value;
}

// Relative paths in path-like params are taken from the job file's folder; ~/ is your home folder.
export function resolvePaths(params, baseDir) {
  const fix = (p) => (typeof p !== 'string' ? p : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : path.resolve(baseDir, p));
  const out = { ...params };
  for (const k of Object.keys(out)) if (PATH_KEYS.has(k)) out[k] = Array.isArray(out[k]) ? out[k].map(fix) : fix(out[k]);
  return out;
}

// "each" walks a list, or the files a pattern like "shots/*.kiln" matches (sorted).
function expandEach(spec, baseDir) {
  if (Array.isArray(spec)) return spec;
  if (typeof spec === 'string') {
    if (!/[*?[]/.test(spec)) return [spec];
    const abs = path.isAbsolute(spec) ? spec : path.join(baseDir, spec);
    return fs.globSync(abs).sort();
  }
  throw new Error('"each" takes a list or a file pattern');
}

const today = () => new Date().toISOString().slice(0, 10);

// Runs a batch. Starts each app headless in its own control folder, so a copy you have open is left alone.
// onEvent({ type: 'start'|'step'|'fail'|'done', ... }) reports progress. Returns { ok, jobs: [{ app, ok, steps }] }.
export async function runBatch(batch, { baseDir = process.cwd(), vars: extra = {}, show = false, keepOpen = false, onEvent = () => {}, mode, start = launch, generate = genAsset } = {}) {
  const { vars, jobs } = normalize(batch);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-batch-'));
  const apps = new Apps(dir);
  const started = new Set();
  const base = { jobDir: baseDir, cwd: process.cwd(), home: os.homedir(), date: today(), ...vars, ...extra };
  const report = { ok: true, jobs: [] };
  try {
    for (const job of jobs) {
      const res = { app: job.app, ok: true, steps: [] };
      report.jobs.push(res);
      const t0 = Date.now();
      onEvent({ type: 'start', app: job.app });
      if (!started.has(job.app)) {
        await start(job.app, { headless: !show, dir, mode });
        started.add(job.app);
      }
      // --set values win over the file's vars; a job's own vars win over the batch's.
      const jobVars = job === batch ? base : { ...base, ...fill(job.vars || {}, base), ...extra };
      try {
        await runSteps(job.steps, jobVars, { app: job.app, apps, baseDir, res, onEvent, label: '', generate });
      } catch (e) {
        res.ok = false; report.ok = false;
        res.error = e.message;
        onEvent({ type: 'fail', app: job.app, error: e.message });
        if (!job.continueOnError && !batch.continueOnError) break;
      }
      res.seconds = +((Date.now() - t0) / 1000).toFixed(1);
      onEvent({ type: 'done', app: job.app, ok: res.ok, seconds: res.seconds });
    }
  } finally {
    if (!keepOpen) for (const a of started) await apps.call(a, 'app.quit', {}, 5000).catch(() => {});
    apps.closeAll();
    if (!keepOpen) setTimeout(() => fs.rmSync(dir, { recursive: true, force: true }), 1500).unref();
  }
  return report;
}

async function runSteps(steps, vars, ctx) {
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const label = `${ctx.label}${i + 1}`;
    if ('each' in step) {
      const items = expandEach(fill(step.each, vars), ctx.baseDir);
      const as = step.as || 'item';
      for (let n = 0; n < items.length; n++) {
        const item = items[n];
        const s = String(item);
        const loopVars = { ...vars, [as]: item, [as + '_index']: n + 1, [as + '_name']: path.basename(s), [as + '_stem']: path.basename(s, path.extname(s)) };
        await runSteps(step.steps, loopVars, { ...ctx, label: `${label}.${n + 1}.` });
      }
      continue;
    }
    const t0 = Date.now();
    // { "generate": { "kind": "image", "prompt": "..." }, "as": "concept" }: AI, rough pass. ${concept} is then the first file.
    if ('generate' in step) {
      const g = resolvePaths(fill(step.generate, vars), ctx.baseDir);
      if (g.image && !/^(https?:|data:)/.test(g.image)) g.image = resolvePaths({ path: g.image }, ctx.baseDir).path;
      if (g.out) g.out = resolvePaths({ path: g.out }, ctx.baseDir).path;
      let result;
      try { result = await ctx.generate(g); } catch (e) { throw new Error(`step ${label} (generate): ${e.message}`); }
      if (result.needsApproval) throw new Error(`step ${label} (generate): ${result.message.replace('run it again with confirm: true', 'add "confirm": true to this step')}`);
      if (step.as) vars[step.as] = result.files[0];
      const entry = { step: label, method: 'generate', seconds: +((Date.now() - t0) / 1000).toFixed(1), result: { files: result.files, model: result.model, costUsd: result.costUsd } };
      ctx.res.steps.push(entry);
      ctx.onEvent({ type: 'step', app: ctx.app, ...entry });
      continue;
    }
    let method, params, save;
    if ('call' in step) { method = fill(step.call, vars); params = resolvePaths(fill(step.params || {}, vars), ctx.baseDir); }
    else if ('open' in step) { method = 'document.open'; params = resolvePaths({ path: fill(step.open, vars) }, ctx.baseDir); }
    else if ('script' in step) { method = 'script.run'; params = { code: fill(Array.isArray(step.script) ? step.script.join('\n') : step.script, vars) }; }
    else { method = 'app.screenshot'; params = { maxWidth: step.maxWidth || 1920 }; save = resolvePaths({ path: fill(step.screenshot, vars) }, ctx.baseDir).path; }
    let result;
    try {
      result = await ctx.apps.call(ctx.app, method, params, (step.timeout || 1800) * 1000);
    } catch (e) {
      throw new Error(`step ${label} (${method}): ${e.message}`);
    }
    if (save) {
      fs.mkdirSync(path.dirname(save), { recursive: true });
      fs.writeFileSync(save, Buffer.from(result.data, 'base64'));
      result = { saved: save, width: result.width, height: result.height };
    }
    if (method === 'script.run') result = result.result;
    const entry = { step: label, method, seconds: +((Date.now() - t0) / 1000).toFixed(1), result };
    ctx.res.steps.push(entry);
    ctx.onEvent({ type: 'step', app: ctx.app, ...entry });
  }
}

// --set name=value pairs from the command line.
export function parseSets(list) {
  const out = {};
  for (const s of list) {
    const i = s.indexOf('=');
    if (i < 1) throw new Error(`--set takes name=value, got "${s}"`);
    out[s.slice(0, i)] = s.slice(i + 1);
  }
  return out;
}
