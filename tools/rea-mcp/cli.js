#!/usr/bin/env node
// rea: the command line for the REA apps' control sockets.
//   rea apps                         which apps are open
//   rea launch kiln                  open Kiln and wait until it is ready
//   rea commands kiln [filter]       list Kiln's commands
//   rea call kiln nodes.add '{"type":"grid"}'
//   rea script kiln 'return api.graph.nodes.length'
//   rea screenshot kiln out.png
//   rea batch job.json [--set name=value ...] [--show] [--keep-open] [--json]
//                                    run a job file with no window showing (see README.md)
// Prints JSON. Exits with 1 and the error message on failure.

import fs from 'node:fs';
import { Apps, APPS, discover } from './client.js';
import path from 'node:path';
import { launch } from './launch.js';
import { runBatch, parseSets } from './batch.js';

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
    case 'batch': return batch([app, ...rest].filter((x) => x !== undefined));
    default:
      print('Usage: rea apps | launch <app> | commands <app> [filter] | call <app> <command> [json] | script <app> <code|-> | screenshot <app> [file.png] | batch <job.json> [--set name=value] [--show] [--keep-open] [--json]');
      process.exitCode = cmd ? 1 : 0;
  }
}
// rea batch job.json: prints one line per step as it goes, then a summary. --json prints the full report instead.
async function batch(args) {
  const file = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--set'));
  if (!file) throw new Error('Name a job file: rea batch job.json');
  const sets = args.flatMap((a, i) => (a === '--set' ? [args[i + 1]] : a.startsWith('--set=') ? [a.slice(6)] : []));
  const json = args.includes('--json');
  const abs = path.resolve(file);
  const job = JSON.parse(fs.readFileSync(abs, 'utf8'));
  const say = (s) => { if (!json) process.stderr.write(s + '\n'); };
  const brief = (r) => { const t = JSON.stringify(r); return t && t.length > 160 ? t.slice(0, 157) + '...' : t; };
  const report = await runBatch(job, {
    baseDir: path.dirname(abs), vars: parseSets(sets), show: args.includes('--show'), keepOpen: args.includes('--keep-open'),
    onEvent: (e) => {
      if (e.type === 'start') say(`> ${e.app}: starting`);
      if (e.type === 'step') say(`  ${e.step} ${e.method} (${e.seconds} s) ${brief(e.result)}`);
      if (e.type === 'fail') say(`  FAILED ${e.error}`);
      if (e.type === 'done') say(`> ${e.app}: ${e.ok ? 'done' : 'failed'} in ${e.seconds} s`);
    },
  });
  if (json) print(report);
  else say(report.ok ? 'Batch finished.' : 'Batch failed.');
  if (!report.ok) process.exitCode = 1;
}

main().catch((e) => { process.stderr.write(e.message + '\n'); process.exitCode = 1; }).finally(() => apps.closeAll());
