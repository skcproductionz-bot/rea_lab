// API keys for the generation services. Never stored in the repo or printed.
// Looked up in order: an environment variable, then the macOS Keychain (service "rea-gen",
// account = the provider name). Save one with: npm run rea -- gen key fal
import { execFile } from 'node:child_process';

export const PROVIDERS = {
  fal: { name: 'fal.ai', env: ['FAL_KEY'], url: 'https://fal.ai/dashboard/keys' },
  huggingface: { name: 'Hugging Face', env: ['HF_TOKEN'], url: 'https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained' },
  meshy: { name: 'Meshy', env: ['MESHY_API_KEY'], url: 'https://www.meshy.ai/developers/keys' },
  elevenlabs: { name: 'ElevenLabs', env: ['ELEVENLABS_API_KEY'], url: 'https://elevenlabs.io/app/developers/api-keys' },
};

const SERVICE = 'rea-gen';
const run = (cmd, args, input) => new Promise((resolve, reject) => {
  const p = execFile(cmd, args, { timeout: 10000 }, (err, stdout) => (err ? reject(err) : resolve(stdout.trim())));
  if (input != null) { p.stdin.write(input); p.stdin.end(); }
});

// The key, or null when none is set. `store` lets the tests swap the Keychain out.
export async function getKey(provider, { env = process.env, store = keychain } = {}) {
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`Unknown provider "${provider}". Providers: ${Object.keys(PROVIDERS).join(', ')}`);
  for (const name of p.env) if (env[name]) return env[name];
  return store.get(provider);
}

export const keychain = {
  async get(provider) {
    if (process.platform !== 'darwin') return null;
    try { return (await run('security', ['find-generic-password', '-s', SERVICE, '-a', provider, '-w'])) || null; } catch (e) { return null; }
  },
  async set(provider, key) {
    if (process.platform !== 'darwin') throw new Error(`The Keychain is only on macOS. Set ${PROVIDERS[provider].env[0]} in your environment instead.`);
    // -U updates an existing entry. The key goes in as an argument to `security`, which runs locally.
    await run('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', provider, '-w', key]);
  },
  async remove(provider) {
    if (process.platform !== 'darwin') return;
    try { await run('security', ['delete-generic-password', '-s', SERVICE, '-a', provider]); } catch (e) { /* not there */ }
  },
};

// Which providers have a key, without revealing any key.
export async function keyStatus(opts) {
  const out = {};
  for (const id of Object.keys(PROVIDERS)) out[id] = !!(await getKey(id, opts));
  return out;
}
