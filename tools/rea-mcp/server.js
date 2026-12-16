#!/usr/bin/env node
// rea-mcp: an MCP server that lets Claude Code drive Kiln, Lathe, Strobe and Grain.
// Add it to Claude Code with:  claude mcp add rea -- node /path/to/rea_lab/tools/rea-mcp/server.js
// It talks to each open app through the control socket the app writes to ~/.rea/control/<app>.json.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { Apps, APPS, discover } from './client.js';
import { launch } from './launch.js';
import { runBatch } from './batch.js';
import { generate, estimate, listModels, Budget, KINDS } from './gen/index.js';

const apps = new Apps();
const server = new McpServer({ name: 'rea', version: '0.1.0' }, {
  instructions: [
    'rea drives four desktop apps on this Mac: kiln (node-based procedural 3D), lathe (modelling, rigging, animation),',
    'strobe (motion graphics) and grain (video editing and colour grading).',
    'Start with rea_apps; open an app with rea_launch. Then call rea_commands for that app to see its commands and their parameters,',
    'and run them with rea_call. Check the result visually with rea_screenshot. For anything no command covers, rea_script runs',
    'JavaScript inside the app with `api` in scope (api.call(command, params) plus the app internals).',
    'Paths for saving and exporting must be absolute (or start with ~/). Every change is one undo step in the app.',
    'rea_generate makes pictures, rough 3D models, clips and audio with paid AI services. The user\'s rule: paid AI is only for rough passes',
    '(blocking, base meshes, rigs, a quick look at an idea). Detailing and every art pass are done locally in the apps with free assets.',
    'Spending is capped; a job over the ask limit returns needsApproval, and then you must ask the user before running it again with confirm: true.',
  ].join(' '),
});

const appArg = z.enum(APPS).describe('Which app: kiln, lathe, strobe or grain');
const MAX = 60000;
function text(v) {
  let s = typeof v === 'string' ? v : JSON.stringify(v, null, 1);
  if (s.length > MAX) s = s.slice(0, MAX) + `\n… cut at ${MAX} characters. Ask for less (a filter, one node) to see the rest.`;
  return { content: [{ type: 'text', text: s }] };
}
const oops = (e) => ({ isError: true, content: [{ type: 'text', text: e.message || String(e) }] });
const safe = (fn) => async (args) => { try { return await fn(args); } catch (e) { return oops(e); } };

server.registerTool('rea_apps', {
  title: 'List REA apps',
  description: 'Which of the four apps are open right now (with their process id), and which are closed.',
  inputSchema: {},
}, safe(async () => {
  const open = discover();
  return text(APPS.map((app) => { const i = open.find((x) => x.app === app); return i ? { app, open: true, pid: i.pid, version: i.version, since: i.startedAt } : { app, open: false }; }));
}));

server.registerTool('rea_launch', {
  title: 'Open an REA app',
  description: 'Open an app and wait until it is ready to take commands. From the repo it builds first, which can take half a minute.',
  inputSchema: { app: appArg, mode: z.enum(['auto', 'dev', 'app']).optional().describe('auto (default): the repo if present, else the installed .app') },
}, safe(async ({ app, mode }) => text(await launch(app, { mode }))));

server.registerTool('rea_commands', {
  title: 'List an app\'s commands',
  description: 'The commands an open app understands, each with a description and its parameters (JSON Schema). Call this before rea_call.',
  inputSchema: { app: appArg, filter: z.string().optional().describe('Only commands whose name contains this, e.g. "nodes." or "export"') },
}, safe(async ({ app, filter }) => {
  const list = await apps.call(app, 'commands.list', {});
  return text(filter ? list.filter((c) => c.name.includes(filter)) : list);
}));

server.registerTool('rea_call', {
  title: 'Run an app command',
  description: 'Run one command in an open app, e.g. app "kiln", command "nodes.add", params {"type":"grid"}. Returns the command result as JSON.',
  inputSchema: {
    app: appArg,
    command: z.string().describe('Command name from rea_commands'),
    params: z.record(z.string(), z.any()).optional().describe('Command parameters'),
    timeoutSeconds: z.number().optional().describe('How long to wait (default 600, renders can be slow)'),
  },
}, safe(async ({ app, command, params, timeoutSeconds }) => text(await apps.call(app, command, params || {}, (timeoutSeconds || 600) * 1000))));

server.registerTool('rea_script', {
  title: 'Run a script inside an app',
  description: 'Run JavaScript inside an open app, as the body of an async function. `api.call(command, params)` runs commands; the app internals are on `api` too (Kiln: api.graph, Lathe: api.scene, Strobe: api.scene, Grain: api.project). Return a JSON-friendly value. Use it for batch edits or anything no command covers.',
  inputSchema: { app: appArg, code: z.string().describe('JavaScript, e.g. "for (let i = 0; i < 5; i++) await api.call(\'nodes.add\', {type:\'box\'}); return api.graph.nodes.length;"') },
}, safe(async ({ app, code }) => text((await apps.call(app, 'script.run', { code })).result)));

server.registerTool('rea_screenshot', {
  title: 'Screenshot an app',
  description: 'A picture of the app window, to check what a change looks like.',
  inputSchema: { app: appArg, maxWidth: z.number().optional().describe('Scale down to this width (default 1280)') },
}, safe(async ({ app, maxWidth }) => {
  const r = await apps.call(app, 'app.screenshot', { maxWidth: maxWidth || 1280 });
  return { content: [{ type: 'image', data: r.data, mimeType: r.mime }, { type: 'text', text: `${app} window, ${r.width}×${r.height}` }] };
}));

server.registerTool('rea_batch', {
  title: 'Run a batch job with no window',
  description: 'Run a job in a fresh copy of an app with no window (a copy the user has open is left alone), then quit it. Good for renders and exports that take a while, or the same steps over many files. A job is {"app":"kiln","steps":[...]} or {"jobs":[...]}. Steps: {"call":"export","params":{...}}, {"open":"file.kiln"}, {"script":"return ..."}, {"screenshot":"out.png"}, {"each":"shots/*.kiln","as":"shot","steps":[...]}. ${name} in strings is filled from vars (built in: jobDir, cwd, home, date; in a loop: shot, shot_name, shot_stem, shot_index). Output paths must be absolute or start with ~/ unless baseDir is given.',
  inputSchema: {
    job: z.record(z.string(), z.any()).describe('The job, as described above'),
    vars: z.record(z.string(), z.string()).optional().describe('Values for ${name} in the job'),
    baseDir: z.string().optional().describe('Folder that relative paths in the job are taken from'),
  },
}, safe(async ({ job, vars, baseDir }) => {
  const report = await runBatch(job, { vars: vars || {}, baseDir: baseDir || process.cwd() });
  return report.ok ? text(report) : { isError: true, content: [{ type: 'text', text: JSON.stringify(report, null, 2).slice(0, 60000) }] };
}));

server.registerTool('rea_gen_models', {
  title: 'What AI generation can do',
  description: 'The AI models rea_generate can use, what each is for, whether its service has a key yet, and this month\'s spending (spent, cap, left).',
  inputSchema: {},
}, safe(async () => text({ budget: new Budget().status(), models: await listModels() })));

server.registerTool('rea_generate', {
  title: 'Generate with AI (rough pass)',
  description: 'Make a ROUGH asset with a paid AI service: kind "image" (concept or reference picture), "model" (rough GLB for blocking, from a prompt or a picture), "rig", "video" (5 or 10 s clip), "speech", "music" or "sfx". Only for rough passes: detail and art passes happen locally in the apps. Saves files to ~/REA/Generated/<date>/ unless out is given, and can import them into Grain. Checks the monthly cap first. If the result has needsApproval, nothing was spent: tell the user the price and only re-run with confirm: true after they say yes. Use estimateOnly to get the price first.',
  inputSchema: {
    kind: z.enum(KINDS).optional().describe('What to make; picks the default model for it'),
    model: z.string().optional().describe('A model id from rea_gen_models, instead of kind'),
    prompt: z.string().optional().describe('What to make, in words'),
    image: z.string().optional().describe('Starting picture: a file path or URL (model and video kinds)'),
    out: z.string().optional().describe('Folder, or file path, for the result (absolute or ~/)'),
    options: z.record(z.string(), z.any()).optional().describe('Model options, e.g. {"seconds":10}, {"size":"wide"}, {"textured":true}, {"voice":"..."}'),
    estimateOnly: z.boolean().optional().describe('Only say what it would cost'),
    confirm: z.boolean().optional().describe('Set only after the user approved a job over the ask limit'),
    importInto: z.enum(['grain']).optional().describe('Also import the files into Grain\'s media pool (Grain must be open)'),
  },
}, safe(async ({ kind, model, prompt, image, out, options, estimateOnly, confirm, importInto }) => {
  const args = { ...(options || {}), kind, model, prompt, image, out, confirm };
  if (estimateOnly) return text({ ...(await estimate(args)), budget: new Budget().status() });
  const r = await generate(args);
  if (r.files && importInto === 'grain') r.imported = await apps.call('grain', 'media.import', { paths: r.files });
  return text(r);
}));

const transport = new StdioServerTransport();
await server.connect(transport);
process.on('SIGINT', () => { apps.closeAll(); process.exit(0); });
