// rea batch: job checks, ${vars}, paths, loops, and a full run against a fake app.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalize, fill, resolvePaths, runBatch, parseSets } from '../batch.js';
import { startFakeApp, sampleCommands } from '../../../shared/test/fake-app.js';

test('normalize accepts one job or a list, and names what is missing', () => {
  assert.equal(normalize({ app: 'kiln', steps: [{ call: 'ping' }] }).jobs.length, 1);
  assert.equal(normalize({ jobs: [{ app: 'kiln', steps: [{ call: 'a' }] }, { app: 'grain', steps: [{ script: 'return 1' }] }] }).jobs.length, 2);
  assert.throws(() => normalize({ app: 'photoshop', steps: [{ call: 'a' }] }), /needs "app"/);
  assert.throws(() => normalize({ app: 'kiln', steps: [] }), /needs "steps"/);
  assert.throws(() => normalize({ app: 'kiln', steps: [{ run: 'a' }] }), /step 1 needs one of/);
  assert.throws(() => normalize({ app: 'kiln', steps: [{ each: ['a'] }] }), /needs its own "steps"/);
});

test('fill replaces ${name} everywhere and rejects unknown names', () => {
  assert.deepEqual(fill({ a: '${x}/${y}.glb', b: ['${x}'], c: 3 }, { x: 'out', y: 'rocks' }), { a: 'out/rocks.glb', b: ['out'], c: 3 });
  assert.throws(() => fill('${nope}', { x: 1 }), /Unknown variable \$\{nope\}/);
});

test('resolvePaths makes path-like params absolute from the job folder', () => {
  const r = resolvePaths({ path: 'out/a.glb', folder: '~/frames', paths: ['x.mp4', '/abs/y.mp4'], name: 'keep/me' }, '/jobs');
  assert.equal(r.path, '/jobs/out/a.glb');
  assert.equal(r.folder, path.join(os.homedir(), 'frames'));
  assert.deepEqual(r.paths, ['/jobs/x.mp4', '/abs/y.mp4']);
  assert.equal(r.name, 'keep/me');
});

test('parseSets reads name=value pairs', () => {
  assert.deepEqual(parseSets(['a=1', 'out=~/x=y']), { a: '1', out: '~/x=y' });
  assert.throws(() => parseSets(['oops']), /name=value/);
});

// Starts the fake app in this process, in the batch's own control folder, the way launch() would.
function fakeStarter(commands, quits) {
  return async (app, { dir, headless }) => {
    assert.equal(headless, true);
    const prev = process.env.REA_CONTROL_DIR;
    process.env.REA_CONTROL_DIR = dir;
    const { handle } = startFakeApp({ app, commands, onQuit: () => quits.push(app) });
    process.env.REA_CONTROL_DIR = prev ?? '';
    if (prev === undefined) delete process.env.REA_CONTROL_DIR;
    for (let i = 0; i < 50 && !fs.existsSync(handle.file); i++) await new Promise((r) => setTimeout(r, 20));
  };
}

test('runBatch runs steps, loops over a file pattern, fills vars and quits the app', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-batch-test-'));
  for (const n of ['b.kiln', 'a.kiln']) fs.writeFileSync(path.join(base, n), 'scene ' + n);
  const { state, commands } = sampleCommands();
  const quits = [], events = [];
  const report = await runBatch({
    vars: { out: 'renders' },
    app: 'kiln',
    steps: [
      { call: 'nodes.add', params: { type: '${kind}' } },
      { each: '*.kiln', as: 'shot', steps: [
        { open: '${shot}' },
        { call: 'export', params: { path: '${out}/${shot_stem}-${shot_index}.glb' } },
      ] },
      { script: 'return api.answer + 1' },
      { screenshot: '${out}/window.png' },
    ],
  }, { baseDir: base, vars: { kind: 'grid' }, start: fakeStarter(commands, quits), onEvent: (e) => events.push(e) });

  assert.equal(report.ok, true);
  assert.equal(state.nodes[0].type, 'grid');
  const steps = report.jobs[0].steps;
  assert.deepEqual(steps.map((s) => s.step), ['1', '2.1.1', '2.1.2', '2.2.1', '2.2.2', '3', '4']);
  assert.equal(steps[1].result.text, 'scene a.kiln'); // the pattern's matches run in sorted order
  assert.equal(steps[2].result.path, path.join(base, 'renders', 'a-1.glb'));
  assert.equal(steps[4].result.path, path.join(base, 'renders', 'b-2.glb'));
  assert.ok(fs.existsSync(path.join(base, 'renders')), 'the output folder is created');
  assert.equal(steps[5].result, 43);
  assert.equal(fs.readFileSync(path.join(base, 'renders', 'window.png'), 'utf8'), 'png!');
  assert.deepEqual(events.map((e) => e.type).filter((t) => t !== 'step'), ['start', 'done']);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(quits, ['kiln'], 'the app is told to quit at the end');
});

test('--set values win over vars in the file, and a job\'s vars over the batch\'s', async () => {
  const { state, commands } = sampleCommands();
  const report = await runBatch({ vars: { kind: 'file', other: 'batch' }, jobs: [
    { app: 'kiln', vars: { other: 'job' }, steps: [{ call: 'nodes.add', params: { type: '${kind}-${other}' } }] },
  ] }, { vars: { kind: 'cli' }, start: fakeStarter(commands, []) });
  assert.equal(report.ok, true);
  assert.equal(state.nodes[0].type, 'cli-job');
  const one = sampleCommands();
  await runBatch({ vars: { kind: 'file' }, app: 'kiln', steps: [{ call: 'nodes.add', params: { type: '${kind}' } }] }, { vars: { kind: 'cli' }, start: fakeStarter(one.commands, []) });
  assert.equal(one.state.nodes[0].type, 'cli');
});

test('runBatch stops at a failing step and says which one', async () => {
  const { commands } = sampleCommands();
  const quits = [];
  const report = await runBatch({ app: 'kiln', steps: [{ call: 'nodes.add', params: { type: 'box' } }, { call: 'nodes.fail' }, { call: 'nodes.add', params: { type: 'never' } }] },
    { start: fakeStarter(commands, quits) });
  assert.equal(report.ok, false);
  assert.match(report.jobs[0].error, /step 2 \(nodes\.fail\): nope/);
  assert.equal(report.jobs[0].steps.length, 1);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(quits, ['kiln'], 'the app still quits after a failure');
});
