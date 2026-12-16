#!/usr/bin/env node
// rea: the command line for the REA apps' control sockets.
//   rea apps                         which apps are open
//   rea launch kiln                  open Kiln and wait until it is ready
//   rea commands kiln [filter]       list Kiln's commands
//   rea call kiln nodes.add '{"type":"grid"}'
//   rea script kiln 'return api.graph.nodes.length'
//   rea screenshot kiln out.png
// Prints JSON. Exits with 1 and the error message on failure.

import fs from 'node:fs';
import { Apps, APPS, discover } from './client.js';
import { launch } from './launch.js';

const [cmd, app, ...rest] = process.argv.slice(2);
const apps = new Apps();
const print = (v) => process.stdout.write((typeof v === 'string' ? v : JSON.stringify(v, null, 2)) + '\n');
const needApp = () => { if (!APPS.includes(app)) throw new Error(`Name an app: ${APPS.join(', ')}`); };

async function main() {
  switch (cmd) {
    case 'apps': return print(APPS.map((a) => { const i = discover().find((x) => x.app === a); return { app: a, open: !!i, pid: i?.pid }; }));
    case 'launch': needApp(); return print(await launch(app));
    case 'commands': { needApp(); const l = await apps.call(app, 'commands.list'); return print(rest[0] ? l.filter((c) => c.name.includes(rest[0])) : l.map((c) => `${c.name.padEnd(22)} ${c.description}`).join('\n')); }
    case 'call': { needApp(); if (!rest[0]) throw new Error('Name a command'); return print(await apps.call(app, rest[0], rest[1] ? JSON.parse(rest[1]) : {})); }
    case 'script': { needApp(); const code = rest[0] === '-' ? fs.readFileSync(0, 'utf8') : rest[0]; return print((await apps.call(app, 'script.run', { code })).result); }
    case 'screenshot': { needApp(); const r = await apps.call(app, 'app.screenshot', {}); const out = rest[0] || `${app}.png`; fs.writeFileSync(out, Buffer.from(r.data, 'base64')); return print({ saved: out, width: r.width, height: r.height }); }
    default:
      print('Usage: rea apps | launch <app> | commands <app> [filter] | call <app> <command> [json] | script <app> <code|-> | screenshot <app> [file.png]');
      process.exitCode = cmd ? 1 : 0;
  }
}
main().catch((e) => { process.stderr.write(e.message + '\n'); process.exitCode = 1; }).finally(() => apps.closeAll());
