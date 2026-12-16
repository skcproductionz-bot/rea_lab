// The control socket and the command registry, end to end over a real TCP socket (no Electron needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startFakeApp, sampleCommands } from './fake-app.js';
import { AppConnection, Apps, discover } from '../../tools/rea-mcp/client.js';
import { params, S, check, encode } from '../automation/registry.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-ctl-'));
process.env.REA_CONTROL_DIR = dir;
const waitFile = async (f) => { for (let i = 0; i < 100 && !fs.existsSync(f); i++) await new Promise((r) => setTimeout(r, 20)); };

test('registry: params builds required lists and check catches mistakes', () => {
  const s = params({ a: S.str('a'), b: S.opt(S.num('b')), c: S.opt(S.oneOf(['x', 'y'], 'c')) });
  assert.deepEqual(s.required, ['a']);
  assert.throws(() => check(s, {}), /Missing parameter "a"/);
  assert.throws(() => check(s, { a: 1 }), /should be a string/);
  assert.throws(() => check(s, { a: 'ok', c: 'z' }), /one of: x, y/);
  check(s, { a: 'ok', b: 2, c: 'x' });
  assert.deepEqual(encode({ t: new Float32Array([1, 2]), m: new Map([['k', 1]]), f() {} }), { t: [1, 2], m: { k: 1 } });
});

test('control socket: discovery file, auth, commands, errors, writes and scripts', async (t) => {
  const { commands, state } = sampleCommands();
  const { handle, allowed, folders } = startFakeApp({ commands });
  t.after(() => handle.close());
  await waitFile(path.join(dir, 'kiln.json'));
  const info = JSON.parse(fs.readFileSync(path.join(dir, 'kiln.json'), 'utf8'));
  assert.equal(info.app, 'kiln');
  assert.equal(info.pid, process.pid);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'kiln.json')).mode & 0o777, 0o600);
  assert.ok(discover().some((i) => i.app === 'kiln'));

  // A wrong token is refused.
  await assert.rejects(new AppConnection({ ...info, token: 'x'.repeat(48) }).open(), /auth/);

  const c = await new AppConnection(info).open();
  t.after(() => c.close());
  assert.deepEqual(await c.request('ping'), { pong: true, app: 'kiln' });
  const list = await c.request('commands.list');
  assert.ok(list.some((x) => x.name === 'nodes.add') && list.some((x) => x.name === 'app.screenshot'));

  assert.deepEqual(await c.request('nodes.add', { type: 'box', size: 2 }), { id: 1, type: 'box', size: 2 });
  assert.equal(state.nodes.length, 1);
  await assert.rejects(c.request('nodes.add', {}), /Missing parameter "type"/);
  await assert.rejects(c.request('nodes.fail'), /nope/);
  await assert.rejects(c.request('nodes.nothing'), /no command "nodes.nothing"/);

  // A writing command gets its path made absolute and allowed, and its folder created.
  const out = path.join(dir, 'sub', 'x.glb');
  assert.deepEqual(await c.request('export', { path: out }), { path: out });
  assert.ok(allowed.has(out) && fs.existsSync(path.dirname(out)));
  await assert.rejects(c.request('export', { path: 'relative.glb' }), /absolute/);
  const home = await c.request('export', { path: '~/rea-test-never-written.glb' });
  assert.equal(home.path, path.join(os.homedir(), 'rea-test-never-written.glb'));
  const frames = path.join(dir, 'frames');
  await c.request('export.folder', { folder: frames });
  assert.ok(folders.has(frames) && fs.existsSync(frames));

  // document.open reads the file in the main process and hands the text to the page.
  const doc = path.join(dir, 'a.kiln');
  fs.writeFileSync(doc, '{"hello":1}');
  assert.deepEqual(await c.request('document.open', { path: doc }), { text: '{"hello":1}', path: doc });

  // Scripts see api and return JSON; errors come back as errors.
  assert.deepEqual((await c.request('script.run', { code: 'const n = await api.call("nodes.add", { type: "s" }); return [api.answer, n.id];' })).result, [42, 2]);
  await assert.rejects(c.request('script.run', { code: 'throw new Error("boom")' }), /boom/);

  const shot = await c.request('app.screenshot');
  assert.equal(Buffer.from(shot.data, 'base64').toString(), 'png!');
});

test('control socket: main-process methods and the Apps helper', async (t) => {
  const { commands } = sampleCommands();
  const { handle } = startFakeApp({
    app: 'grain', commands,
    methods: { 'media.import': Object.assign(async ({ paths }, { callPage }) => ({ n: paths.length, page: await callPage('nodes.add', { type: 'm' }) }), { description: 'Import' }) },
  });
  t.after(() => handle.close());
  await waitFile(path.join(dir, 'grain.json'));
  const apps = new Apps();
  t.after(() => apps.closeAll());
  const r = await apps.call('grain', 'media.import', { paths: ['a', 'b'] });
  assert.equal(r.n, 2);
  assert.equal(r.page.type, 'm');
  const list = await apps.call('grain', 'commands.list');
  assert.ok(list.find((x) => x.name === 'media.import').description === 'Import');
  await assert.rejects(apps.call('lathe', 'ping'), /lathe is not open/);
});

test('control socket: the discovery file goes away on close', async () => {
  const { commands } = sampleCommands();
  const { handle } = startFakeApp({ app: 'strobe', commands });
  const f = path.join(dir, 'strobe.json');
  await waitFile(f);
  handle.close();
  assert.equal(fs.existsSync(f), false);
});
