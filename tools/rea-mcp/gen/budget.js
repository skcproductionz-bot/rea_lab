// The spending guard. Every paid job is written to ~/.rea/gen/ledger.jsonl before it starts.
// - A job is refused if it would take this month's spend past the monthly cap ($25 by default).
// - A job estimated above the ask limit ($2 by default) needs an explicit confirm, after the user says yes.
// Change the limits in ~/.rea/gen/config.json: { "monthlyCapUsd": 25, "askAboveUsd": 2 }.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULTS = { monthlyCapUsd: 25, askAboveUsd: 2 };
export const genDir = () => process.env.REA_GEN_DIR || path.join(os.homedir(), '.rea', 'gen');
const month = (d = new Date()) => d.toISOString().slice(0, 7);

export class Budget {
  constructor(dir = genDir()) {
    this.dir = dir;
    this.ledgerFile = path.join(dir, 'ledger.jsonl');
    this.configFile = path.join(dir, 'config.json');
  }

  config() {
    let c = {};
    try { c = JSON.parse(fs.readFileSync(this.configFile, 'utf8')); } catch (e) { /* defaults */ }
    return { ...DEFAULTS, ...c };
  }

  // Latest state of every job (the ledger is append-only: a job's later lines replace its earlier ones).
  entries() {
    let text = '';
    try { text = fs.readFileSync(this.ledgerFile, 'utf8'); } catch (e) { return []; }
    const byId = new Map();
    for (const line of text.split('\n')) { if (!line.trim()) continue; try { const e = JSON.parse(line); byId.set(e.id, { ...byId.get(e.id), ...e }); } catch (e) { /* torn line */ } }
    return [...byId.values()];
  }

  // Money spent this month. Running jobs count at their estimate, failed ones at nothing.
  spent(now = new Date()) {
    const m = month(now);
    return this.entries().filter((e) => e.month === m && e.billing === 'usd').reduce((s, e) => s + (e.status === 'failed' ? 0 : e.status === 'done' ? (e.usd ?? e.estimateUsd) : e.estimateUsd), 0);
  }

  status(now = new Date()) {
    const c = this.config(), spent = round(this.spent(now));
    const jobs = this.entries().filter((e) => e.month === month(now));
    return { month: month(now), spentUsd: spent, capUsd: c.monthlyCapUsd, leftUsd: round(Math.max(0, c.monthlyCapUsd - spent)), askAboveUsd: c.askAboveUsd, jobs: jobs.length };
  }

  // Throws when the job is not allowed. Returns null when it may run, or { needsApproval } when it needs a yes first.
  check(estimateUsd, { confirm = false, billing = 'usd' } = {}, now = new Date()) {
    if (billing !== 'usd') return null; // paid from a plan's own credits, not money
    const c = this.config();
    if (!(estimateUsd >= 0)) throw new Error('This job has no price estimate, so it is not allowed to run');
    const spent = this.spent(now);
    if (spent + estimateUsd > c.monthlyCapUsd + 1e-9) {
      throw Object.assign(new Error(`This job (about $${fmt(estimateUsd)}) would pass the monthly cap: $${fmt(spent)} of $${fmt(c.monthlyCapUsd)} spent in ${month(now)}. Raise monthlyCapUsd in ${this.configFile} to go on.`), { code: 'over_cap' });
    }
    if (estimateUsd > c.askAboveUsd && !confirm) return { needsApproval: true, estimateUsd: round(estimateUsd), askAboveUsd: c.askAboveUsd, message: `This job costs about $${fmt(estimateUsd)}, more than the $${fmt(c.askAboveUsd)} you asked to approve. Ask the user, then run it again with confirm: true.` };
    return null;
  }

  write(entry) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(this.ledgerFile, JSON.stringify(entry) + '\n', { mode: 0o600 });
  }

  start(job, now = new Date()) {
    const e = { id: job.id, at: now.toISOString(), month: month(now), status: 'running', ...job };
    this.write(e);
    return e;
  }
  finish(id, fields) { this.write({ id, ...fields, endedAt: new Date().toISOString() }); }
}

const round = (x) => Math.round(x * 10000) / 10000;
const fmt = (x) => (x < 0.1 ? x.toFixed(3) : x.toFixed(2));
