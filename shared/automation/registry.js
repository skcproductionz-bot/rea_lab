// The page half of the control socket: each app lists its commands here, and the main process
// (shared/automation/control-server.cjs) calls them through window.__rea.call(name, params).
//
// A command is { description, params, writes?, run(params) }:
//   params  a small JSON Schema object, built with the helpers in `S` below
//   writes  'file' when params.path is an output file, 'folder' when params.folder is an output folder;
//           the main process allows that path before the command runs, like a save dialog would
//   run     does the work with the same functions the app's buttons use, so undo and autosave keep working

const describe = (t, description, extra) => ({ type: t, description, ...extra });

// Schema helpers. S.opt(x) marks a property as optional.
export const S = {
  str: (d, extra) => describe('string', d, extra),
  num: (d, extra) => describe('number', d, extra),
  int: (d, extra) => describe('integer', d, extra),
  bool: (d) => describe('boolean', d),
  vec3: (d) => describe('array', d, { items: { type: 'number' }, minItems: 3, maxItems: 3 }),
  arr: (items, d) => describe('array', d, { items }),
  oneOf: (values, d) => describe('string', d, { enum: values }),
  any: (d) => ({ description: d }),
  map: (d) => describe('object', d, { additionalProperties: true }),
  ref: (d) => ({ type: ['string', 'integer'], description: d }),
  opt: (s) => ({ ...s, optional: true }),
};

// Builds { type: 'object', properties, required } from { name: schema }.
export function params(props = {}) {
  const properties = {}, required = [];
  for (const [k, s] of Object.entries(props)) {
    const { optional, ...rest } = s;
    properties[k] = rest;
    if (!optional) required.push(k);
  }
  return { type: 'object', properties, required };
}

const typeOk = (t, v) => {
  if (Array.isArray(t)) return t.some((x) => typeOk(x, v));
  if (t === 'string') return typeof v === 'string';
  if (t === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (t === 'integer') return Number.isInteger(v);
  if (t === 'boolean') return typeof v === 'boolean';
  if (t === 'array') return Array.isArray(v);
  if (t === 'object') return v && typeof v === 'object' && !Array.isArray(v);
  return true;
};

// Light checking so a wrong call gets a clear message instead of a half-done change.
export function check(schema, p) {
  if (!schema) return;
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('Parameters must be an object');
  for (const k of schema.required || []) if (p[k] === undefined) throw new Error(`Missing parameter "${k}"`);
  for (const [k, v] of Object.entries(p)) {
    const s = schema.properties?.[k];
    if (!s || v === undefined || v === null) continue;
    if (s.type && !typeOk(s.type, v)) throw new Error(`Parameter "${k}" should be ${Array.isArray(s.type) ? s.type.join(' or ') : s.type === 'integer' ? 'a whole number' : 'a ' + s.type}`);
    if (s.enum && !s.enum.includes(v)) throw new Error(`Parameter "${k}" must be one of: ${s.enum.join(', ')}`);
    if (s.minItems && v.length < s.minItems) throw new Error(`Parameter "${k}" needs ${s.minItems} values`);
  }
}

// Turns any result into plain JSON (typed arrays become arrays, Maps and Sets become objects and lists).
export function encode(v) {
  const seen = new WeakSet();
  return JSON.parse(JSON.stringify(v, (k, x) => {
    if (typeof x === 'bigint') return Number(x);
    if (typeof x === 'function') return undefined;
    if (ArrayBuffer.isView(x)) return Array.from(x);
    if (x instanceof Map) return Object.fromEntries(x);
    if (x instanceof Set) return [...x];
    if (x && typeof x === 'object') { if (seen.has(x)) return '[circular]'; seen.add(x); }
    return x;
  }) ?? 'null');
}

/**
 * exposeAutomation({ app, version, commands, api })
 * Publishes the commands on window.__rea. `api` is extra internals for scripts (script.run sees them as api.*).
 */
export function exposeAutomation({ app, version = '0', commands, api = {} }) {
  const specs = Object.entries(commands).map(([name, c]) => ({ name, description: c.description || '', params: c.params || params({}), ...(c.writes ? { writes: c.writes } : {}) }));
  let queue = Promise.resolve();
  async function run(method, p) {
    if (method === 'commands.list') return specs;
    const c = commands[method];
    if (!c) throw new Error(`${app} has no command "${method}". Call commands.list to see them.`);
    const args = p ?? {};
    check(c.params, args);
    const r = await c.run(args);
    return r === undefined ? { ok: true } : r;
  }
  // Calls run one at a time, so two clients never interleave half-finished edits.
  function call(method, p) {
    const next = queue.then(() => run(method, p)).then(encode, (e) => ({ __error: e?.message || String(e) }));
    queue = next.catch(() => {});
    return next;
  }
  // For scripts: api.call throws on failure instead of returning { __error }. It skips the queue,
  // because a script already holds its turn while it runs.
  const direct = async (method, p) => encode(await run(method, p));
  window.__rea = { app, version, ready: true, call, specs, encode, api: { ...api, call: direct, commands: specs } };
  return window.__rea;
}

// Finds a node or object by id or by name in a list.
export function findIn(list, ref, what = 'item') {
  if (ref == null) throw new Error(`Name the ${what}`);
  const hit = list.find((x) => x.id === ref) || list.find((x) => String(x.id) === String(ref)) || list.find((x) => x.name === ref);
  if (!hit) throw new Error(`No ${what} called "${ref}"`);
  return hit;
}
