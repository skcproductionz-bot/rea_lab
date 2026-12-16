// How each service is called. Every runner takes ({ input, key, fetch, log, signal }) and returns
// { files: [{ url | bytes, ext }], raw }. `fetch` is passed in so the tests can stand in for the network.
const sleep = (ms, signal) => new Promise((r, j) => { const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); j(new Error('Cancelled')); }); });

async function readError(res) {
  let text = '';
  try { text = await res.text(); } catch (e) { /* none */ }
  let msg = text;
  try { const j = JSON.parse(text); msg = j.detail?.message || j.detail || j.message || j.error || text; if (typeof msg !== 'string') msg = JSON.stringify(msg); } catch (e) { /* not JSON */ }
  const hint = res.status === 401 || res.status === 403 ? ' (check the API key)' : res.status === 402 ? ' (not enough credit on the account)' : res.status === 429 ? ' (too many requests, try again shortly)' : '';
  return new Error(`HTTP ${res.status}${hint}: ${String(msg).slice(0, 300)}`);
}

async function json(fetch, url, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw await readError(res);
  return res.json();
}

// fal.ai queue: submit, poll status, fetch the result. Through Hugging Face the same calls go via
// router.huggingface.co/fal-ai with an HF token (billed by Hugging Face at fal's prices).
export function falQueue(model, { via = 'fal' } = {}) {
  return async ({ input, key, fetch, log = () => {}, signal, pollMs = 1500, timeoutMs = 20 * 60000 }) => {
    const hf = via === 'huggingface';
    const base = hf ? 'https://router.huggingface.co/fal-ai' : 'https://queue.fal.run';
    const q = hf ? '?_subdomain=queue' : '';
    const headers = { Authorization: hf ? `Bearer ${key}` : `Key ${key}`, 'Content-Type': 'application/json' };
    const sub = await json(fetch, `${base}/${model}${q}`, { method: 'POST', headers, body: JSON.stringify(input), signal });
    if (!sub.request_id) throw new Error('The service did not return a request id');
    // fal: use the URLs it gives back. HF: rebuild them on the router (as huggingface.js does).
    const statusUrl = hf ? `${base}${new URL(sub.response_url).pathname}/status${q}` : sub.status_url;
    const resultUrl = hf ? `${base}${new URL(sub.response_url).pathname}${q}` : sub.response_url;
    log(`queued ${model} (${sub.request_id})`);
    const t0 = Date.now();
    for (;;) {
      const st = await json(fetch, statusUrl, { headers, signal });
      if (st.status === 'COMPLETED') { if (st.error) throw new Error(`${model} failed: ${st.error}`); break; }
      if (!['IN_QUEUE', 'IN_PROGRESS'].includes(st.status)) throw new Error(`${model}: unexpected status ${JSON.stringify(st.status)}`);
      if (Date.now() - t0 > timeoutMs) throw new Error(`${model} did not finish within ${Math.round(timeoutMs / 60000)} minutes`);
      await sleep(pollMs, signal);
    }
    const raw = await json(fetch, resultUrl, { headers, signal });
    return { raw, requestId: sub.request_id };
  };
}

// Meshy v2: create a task, poll /v2/tasks/{id}. Needs a Meshy Pro plan (free accounts can't make API keys).
export function meshyTask(path) {
  return async ({ input, key, fetch, log = () => {}, signal, pollMs = 5000, timeoutMs = 30 * 60000 }) => {
    const base = 'https://api.meshy.ai/openapi';
    const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
    const task = await json(fetch, `${base}/v2/${path}`, { method: 'POST', headers, body: JSON.stringify(input), signal });
    const id = task.id || task.result;
    if (!id) throw new Error('Meshy did not return a task id');
    log(`queued meshy ${path} (${id})`);
    const t0 = Date.now();
    for (;;) {
      const t = await json(fetch, `${base}/v2/tasks/${id}`, { headers, signal });
      if (t.status === 'SUCCEEDED') return { raw: t, requestId: id };
      if (t.status === 'FAILED' || t.status === 'CANCELED') throw new Error(`Meshy ${t.status.toLowerCase()}: ${t.task_error?.message || 'no reason given'}`);
      if (Date.now() - t0 > timeoutMs) throw new Error('Meshy did not finish within 30 minutes');
      await sleep(pollMs, signal);
    }
  };
}

// ElevenLabs: one POST that answers with the audio itself.
export function elevenAudio(pathFor) {
  return async ({ input, key, fetch, signal }) => {
    const { path, body } = pathFor(input);
    const res = await fetch(`https://api.elevenlabs.io${path}`, { method: 'POST', headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' }, body: JSON.stringify(body), signal });
    if (!res.ok) throw await readError(res);
    return { raw: { characterCost: res.headers.get('character-cost') }, bytes: new Uint8Array(await res.arrayBuffer()) };
  };
}

// Hugging Face's OpenAI-style speech route: answers with audio bytes.
export function hfSpeech() {
  return async ({ input, key, fetch, signal }) => {
    const res = await fetch('https://router.huggingface.co/v1/audio/speech', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal });
    if (!res.ok) throw await readError(res);
    return { raw: { contentType: res.headers.get('content-type') }, bytes: new Uint8Array(await res.arrayBuffer()) };
  };
}
