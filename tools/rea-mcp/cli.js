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
//   rea gen models | budget | key <service> | forget <service>
//   rea gen <kind|model> "prompt" [--image pic.png] [--out dir] [--set name=value] [--estimate] [--yes]
//                                    make a rough asset with AI (see gen/README.md)
// Prints JSON. Exits with 1 and the error message on failure.

import fs from 'node:fs';
import { Apps, APPS, discover } from './client.js';
import path from 'node:path';
import { launch } from './launch.js';
import { runBatch, parseSets } from './batch.js';
import { generate, estimate, listModels, Budget, keychain, PROVIDERS } from './gen/index.js';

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
    case 'gen': return gen([app, ...rest].filter((x) => x !== undefined));
    default:
      print('Usage: rea apps | launch <app> | commands <app> [filter] | call <app> <command> [json] | script <app> <code|-> | screenshot <app> [file.png] | batch <job.json> [--set name=value] [--show] [--keep-open] [--json] | gen models|budget|key <service>|<kind> "prompt"');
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

// rea gen: AI generation for rough passes, with the spending guard.
async function gen(args) {
  const [sub, ...more] = args;
  if (!sub || sub === 'models') return print((await listModels()).map((m) => `${m.ready ? 'ready ' : 'no key'}  ${m.id.padEnd(18)} ${m.about}`).join('\n'));
  if (sub === 'budget') return print(new Budget().status());
  if (sub === 'key' || sub === 'forget') {
    const p = more[0];
    if (!PROVIDERS[p]) throw new Error(`Name a service: ${Object.keys(PROVIDERS).join(', ')}`);
    if (sub === 'forget') { await keychain.remove(p); return print(`Removed the ${PROVIDERS[p].name} key from the Keychain.`); }
    const key = await readSecret(`Paste your ${PROVIDERS[p].name} API key (from ${PROVIDERS[p].url}) and press Return: `);
    if (!key) throw new Error('No key given');
    await keychain.set(p, key);
    return print(`Saved the ${PROVIDERS[p].name} key in your macOS Keychain (service "rea-gen").`);
  }
  const flag = (n) => { const i = more.indexOf(n); return i >= 0 ? more[i + 1] : undefined; };
  const sets = parseSets(more.flatMap((a, i) => (a === '--set' ? [more[i + 1]] : [])));
  const prompt = more.find((a, i) => !a.startsWith('--') && !['--image', '--out', '--set'].includes(more[i - 1]));
  const isModel = sub.includes('.');
  const a = { ...sets, ...(isModel ? { model: sub } : { kind: sub }), prompt, image: flag('--image'), out: flag('--out') && path.resolve(flag('--out').replace(/^~(?=\/)/, process.env.HOME)), confirm: more.includes('--yes') };
  if (more.includes('--estimate')) return print(await estimate(a));
  const r = await generate(a, { log: (s) => process.stderr.write(s + '\n') });
  if (r.needsApproval) { process.stderr.write(r.message.replace('run it again with confirm: true', 'add --yes') + '\n'); process.exitCode = 2; return; }
  return print(r);
}

// Reads a line from the terminal without showing it.
function readSecret(question) {
  return new Promise((resolve) => {
    process.stderr.write(question);
    const stdin = process.stdin;
    if (!stdin.isTTY) { let d = ''; stdin.setEncoding('utf8'); stdin.on('data', (c) => (d += c)); stdin.on('end', () => resolve(d.trim())); return; }
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let s = '';
    stdin.on('data', function on(ch) {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') { stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', on); process.stderr.write('\n'); resolve(s.trim()); }
      else if (ch === '\u0003') { process.stderr.write('\n'); process.exit(130); }
      else if (ch === '\u007f') s = s.slice(0, -1);
      else s += ch;
    });
  });
}

main().catch((e) => { process.stderr.write(e.message + '\n'); process.exitCode = 1; }).finally(() => apps.closeAll());
