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
export async function launch(app, { mode = 'auto', waitMs = 120000 } = {}) {
  if (!NAMES[app]) throw new Error(`Unknown app "${app}". Apps: ${Object.keys(NAMES).join(', ')}`);
  const already = discover().find((i) => i.app === app);
  if (already) return { app, alreadyOpen: true, pid: already.pid };
  const repo = repoDir(), hasRepo = fs.existsSync(path.join(repo, 'apps', app, 'package.json'));
  const installed = `/Applications/${NAMES[app]}.app`;
  const logDir = path.join(os.homedir(), '.rea', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const log = path.join(logDir, app + '.log');
  const out = fs.openSync(log, 'a');
  let how;
  if ((mode === 'auto' && hasRepo) || mode === 'dev') {
    if (!hasRepo) throw new Error(`No repo at ${repo}. Set REA_LAB_DIR to your rea_lab folder.`);
    spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', app], { cwd: repo, detached: true, stdio: ['ignore', out, out], env: process.env }).unref();
    how = `npm run ${app} in ${repo}`;
  } else if (process.platform === 'darwin' && fs.existsSync(installed)) {
    spawn('open', ['-a', installed], { detached: true, stdio: 'ignore' }).unref();
    how = 'open -a ' + installed;
  } else throw new Error(`Cannot find ${NAMES[app]}: no repo at ${repo} and no ${installed}`);
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    await new Promise((r) => setTimeout(r, 500));
    const info = discover().find((i) => i.app === app);
    if (info) return { app, started: how, pid: info.pid, port: info.port, seconds: Math.round((Date.now() - t0) / 1000), log };
  }
  throw new Error(`${NAMES[app]} did not open its control socket within ${waitMs / 1000} s. See ${log}`);
}
