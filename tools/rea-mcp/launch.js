// Starts an REA app and waits until its control socket is up.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discover } from './client.js';

export const repoDir = () => process.env.REA_LAB_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const NAMES = { kiln: 'Kiln', lathe: 'Lathe', strobe: 'Strobe', grain: 'Grain' };

// Prefers the repo (npm run <app>, which builds first) so you always get your latest code;
// falls back to an installed /Applications/<App>.app on a Mac.
// headless: no visible window, its control file goes in `dir`, and it quits when this process ends (rea batch).
export async function launch(app, { mode = 'auto', waitMs = 120000, headless = false, dir } = {}) {
  if (!NAMES[app]) throw new Error(`Unknown app "${app}". Apps: ${Object.keys(NAMES).join(', ')}`);
  const already = discover(dir).find((i) => i.app === app);
  if (already) return { app, alreadyOpen: true, pid: already.pid };
  const repo = repoDir(), hasRepo = fs.existsSync(path.join(repo, 'apps', app, 'package.json'));
  const installed = `/Applications/${NAMES[app]}.app`;
  const logDir = path.join(os.homedir(), '.rea', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const log = path.join(logDir, app + (headless ? '-batch' : '') + '.log');
  const out = fs.openSync(log, 'a');
  const env = { ...process.env };
  if (dir) env.REA_CONTROL_DIR = dir;
  if (headless) Object.assign(env, { REA_HEADLESS: '1', REA_PARENT_PID: String(process.pid) });
  let how, child;
  if ((mode === 'auto' && hasRepo) || mode === 'dev') {
    if (!hasRepo) throw new Error(`No repo at ${repo}. Set REA_LAB_DIR to your rea_lab folder.`);
    child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', app], { cwd: repo, detached: true, stdio: ['ignore', out, out], env });
    how = `npm run ${app} in ${repo}`;
  } else if (process.platform === 'darwin' && fs.existsSync(installed)) {
    // `open` drops environment variables, so a headless run starts the app's binary directly.
    if (headless) child = spawn(path.join(installed, 'Contents', 'MacOS', NAMES[app]), [], { detached: true, stdio: ['ignore', out, out], env });
    else child = spawn('open', ['-a', installed], { detached: true, stdio: 'ignore' });
    how = (headless ? '' : 'open -a ') + installed;
  } else throw new Error(`Cannot find ${NAMES[app]}: no repo at ${repo} and no ${installed}`);
  child.unref();
  let exited = null;
  child.on('exit', (code) => { exited = code; });
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    await new Promise((r) => setTimeout(r, 500));
    if (headless && exited !== null) throw new Error(`${NAMES[app]} stopped while starting (exit code ${exited}). See ${log}`);
    const info = discover(dir).find((i) => i.app === app);
    if (info) return { app, started: how, pid: info.pid, port: info.port, seconds: Math.round((Date.now() - t0) / 1000), log };
  }
  throw new Error(`${NAMES[app]} did not open its control socket within ${waitMs / 1000} s. See ${log}`);
}
