// The page asks the main process to optimise a GLB (shared/io/optimize.js runs there, bundled to
// dist/optimize.mjs). In a plain browser build there is no main process, so the file is kept as is.
export async function optimizeGLB(bytes, level = 'clean') {
  const native = globalThis.native;
  if (!native?.optimizeGLB || level === 'off') return { data: bytes, before: bytes.byteLength, after: bytes.byteLength, level: 'off' };
  const r = await native.optimizeGLB(bytes, level);
  return { ...r, data: new Uint8Array(r.data) };
}
