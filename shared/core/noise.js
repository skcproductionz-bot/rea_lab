// Deterministic hashing, seeded random numbers and Perlin noise.

export function hash(n) {
  n = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return n - Math.floor(n);
}

// Park-Miller generator: same seed, same sequence, every run.
export function rng(seed) {
  let s = ((seed | 0) * 2654435761) % 2147483647 || 1;
  if (s < 0) s += 2147483646;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const PERM = (() => {
  const p = [...Array(256).keys()];
  let s = 1337;
  for (let i = 255; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [p[i], p[j]] = [p[j], p[i]];
  }
  return p.concat(p);
})();

// Improved Perlin noise, output roughly in -1..1.
export function perlin(x, y, z) {
  const X = Math.floor(x) & 255, Y = Math.floor(y) & 255, Z = Math.floor(z) & 255;
  x -= Math.floor(x); y -= Math.floor(y); z -= Math.floor(z);
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const u = fade(x), v = fade(y), w = fade(z);
  const L = (t, a, b) => a + t * (b - a);
  const gr = (h, x, y, z) => {
    h &= 15;
    const a = h < 8 ? x : y, b = h < 4 ? y : h === 12 || h === 14 ? x : z;
    return (h & 1 ? -a : a) + (h & 2 ? -b : b);
  };
  const P = PERM, A = P[X] + Y, AA = P[A] + Z, AB = P[A + 1] + Z, B = P[X + 1] + Y, BA = P[B] + Z, BB = P[B + 1] + Z;
  return L(w,
    L(v, L(u, gr(P[AA], x, y, z), gr(P[BA], x - 1, y, z)), L(u, gr(P[AB], x, y - 1, z), gr(P[BB], x - 1, y - 1, z))),
    L(v, L(u, gr(P[AA + 1], x, y, z - 1), gr(P[BA + 1], x - 1, y, z - 1)), L(u, gr(P[AB + 1], x, y - 1, z - 1), gr(P[BB + 1], x - 1, y - 1, z - 1))));
}

// Fractal sum of Perlin octaves, normalised.
export function fbm(x, y, z, octaves = 4) {
  let s = 0, a = 1, f = 1, n = 0;
  for (let i = 0; i < octaves; i++) { s += a * perlin(x * f, y * f, z * f); n += a; a *= 0.5; f *= 2; }
  return s / n;
}
