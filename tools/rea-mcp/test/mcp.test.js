// rea-mcp as Claude Code sees it: start server.js over stdio, list its tools and call them against a fake app.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startFakeApp, sampleCommands } from '../../../shared/test/fake-app.js';

const here = path.dirname(fileURLToPath(import.meta.url));

test('rea-mcp lists its tools and drives an open app', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rea-mcp-'));
  process.env.REA_CONTROL_DIR = dir;
  const { commands, state } = sampleCommands();
  const { handle } = startFakeApp({ app: 'kiln', commands });
  t.after(() => handle.close());
  for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'kiln.json')); i++) await new Promise((r) => setTimeout(r, 20));

  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(here, '..', 'server.js')], env: { ...process.env, REA_CONTROL_DIR: dir } });
  const client = new Client({ name: 'rea-test', version: '1.0.0' });
  await client.connect(transport);
  t.after(() => client.close());

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), ['rea_apps', 'rea_batch', 'rea_call', 'rea_commands', 'rea_gen_models', 'rea_generate', 'rea_launch', 'rea_screenshot', 'rea_script']);

  const apps = JSON.parse((await client.callTool({ name: 'rea_apps', arguments: {} })).content[0].text);
  assert.deepEqual(apps.find((a) => a.app === 'kiln').open, true);
  assert.deepEqual(apps.find((a) => a.app === 'grain').open, false);

  const cmds = JSON.parse((await client.callTool({ name: 'rea_commands', arguments: { app: 'kiln', filter: 'nodes.' } })).content[0].text);
  assert.deepEqual(cmds.map((c) => c.name), ['nodes.add', 'nodes.fail']);

  const added = await client.callTool({ name: 'rea_call', arguments: { app: 'kiln', command: 'nodes.add', params: { type: 'grid' } } });
  assert.equal(JSON.parse(added.content[0].text).type, 'grid');
  assert.equal(state.nodes.length, 1);

  const bad = await client.callTool({ name: 'rea_call', arguments: { app: 'kiln', command: 'nodes.fail' } });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /nope/);

  const closed = await client.callTool({ name: 'rea_call', arguments: { app: 'grain', command: 'project.info' } });
  assert.equal(closed.isError, true);
  assert.match(closed.content[0].text, /grain is not open/);

  const script = await client.callTool({ name: 'rea_script', arguments: { app: 'kiln', code: 'return api.answer + 1' } });
  assert.equal(script.content[0].text, '43');

  const shot = await client.callTool({ name: 'rea_screenshot', arguments: { app: 'kiln' } });
  assert.equal(shot.content[0].type, 'image');
  assert.equal(shot.content[0].mimeType, 'image/png');
});
