// A bounding volume hierarchy (BVH) over triangles, built with the surface area heuristic (SAH).
//
// How it works: a ray could hit any triangle, and testing all of them is far too slow. So we sort the
// triangles into a tree of nested boxes. A ray only looks inside a box it actually passes through, which
// cuts the work from millions of triangle tests to a few dozen box tests. The SAH picks where to split each
// box by estimating the cost of tracing a random ray through the two halves: a half's chance of being hit is
// proportional to its surface area, and its cost is that chance times how many triangles it holds.
//
// Layout, chosen so the GPU can walk it from a float texture:
//   nodes: Float32Array, 8 floats per node: [minX, minY, minZ, a, maxX, maxY, maxZ, count]
//     count > 0: a leaf holding `count` triangles starting at triangle index `a` (in `order`).
//     count = 0: an inner node whose children are nodes `a` and `a + 1`.
//   order: Uint32Array mapping leaf slots to the original triangle indices.

const BINS = 16, LEAF = 4, TRAVERSE_COST = 1, TRI_COST = 1.2;

// tris: Float32Array of 9 floats per triangle (three xyz corners).
export function buildBVH(tris) {
  const n = (tris.length / 9) | 0;
  const order = new Uint32Array(n);
  const cen = new Float32Array(n * 3), lo = new Float32Array(n * 3), hi = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    order[i] = i;
    for (let a = 0; a < 3; a++) {
      const x = tris[i * 9 + a], y = tris[i * 9 + 3 + a], z = tris[i * 9 + 6 + a];
      const l = Math.min(x, y, z), h = Math.max(x, y, z);
      lo[i * 3 + a] = l; hi[i * 3 + a] = h; cen[i * 3 + a] = (l + h) / 2;
    }
  }
  // A tree over n leaves of at least one triangle has at most 2n - 1 nodes.
  let nodes = new Float32Array(Math.max(1, 2 * n) * 8), used = 1;
  const binLo = new Float32Array(BINS * 3), binHi = new Float32Array(BINS * 3), binN = new Uint32Array(BINS);
  const area = (x0, y0, z0, x1, y1, z1) => { const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0; return dx > -1e30 ? 2 * (dx * dy + dy * dz + dz * dx) : 0; };

  function bounds(node, start, count) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let k = start; k < start + count; k++) {
      const t = order[k] * 3;
      if (lo[t] < x0) x0 = lo[t]; if (lo[t + 1] < y0) y0 = lo[t + 1]; if (lo[t + 2] < z0) z0 = lo[t + 2];
      if (hi[t] > x1) x1 = hi[t]; if (hi[t + 1] > y1) y1 = hi[t + 1]; if (hi[t + 2] > z1) z1 = hi[t + 2];
    }
    const o = node * 8;
    nodes[o] = x0; nodes[o + 1] = y0; nodes[o + 2] = z0; nodes[o + 4] = x1; nodes[o + 5] = y1; nodes[o + 6] = z1;
  }

  function makeLeaf(node, start, count) { nodes[node * 8 + 3] = start; nodes[node * 8 + 7] = count; }

  // Iterative build with an explicit stack, so deep trees never overflow the JS call stack.
  const stack = [[0, 0, n]];
  if (n) bounds(0, 0, n); else makeLeaf(0, 0, 0);
  while (n && stack.length) {
    const [node, start, count] = stack.pop();
    if (count <= LEAF) { makeLeaf(node, start, count); continue; }
    // Centroid bounds decide the bins.
    let c0 = [Infinity, Infinity, Infinity], c1 = [-Infinity, -Infinity, -Infinity];
    for (let k = start; k < start + count; k++) {
      const t = order[k] * 3;
      for (let a = 0; a < 3; a++) { const v = cen[t + a]; if (v < c0[a]) c0[a] = v; if (v > c1[a]) c1[a] = v; }
    }
    let best = Infinity, bestAxis = -1, bestBin = 0;
    for (let a = 0; a < 3; a++) {
      const ext = c1[a] - c0[a];
      if (ext < 1e-12) continue;
      binN.fill(0); binLo.fill(Infinity); binHi.fill(-Infinity);
      const scale = BINS / ext;
      for (let k = start; k < start + count; k++) {
        const t = order[k] * 3, b = Math.min(BINS - 1, ((cen[t + a] - c0[a]) * scale) | 0);
        binN[b]++;
        for (let j = 0; j < 3; j++) {
          if (lo[t + j] < binLo[b * 3 + j]) binLo[b * 3 + j] = lo[t + j];
          if (hi[t + j] > binHi[b * 3 + j]) binHi[b * 3 + j] = hi[t + j];
        }
      }
      // Sweep from the left and right to get the area and count of every split.
      const leftA = new Float32Array(BINS), leftN = new Uint32Array(BINS);
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, cnt = 0;
      for (let b = 0; b < BINS - 1; b++) {
        if (binN[b]) {
          cnt += binN[b];
          x0 = Math.min(x0, binLo[b * 3]); y0 = Math.min(y0, binLo[b * 3 + 1]); z0 = Math.min(z0, binLo[b * 3 + 2]);
          x1 = Math.max(x1, binHi[b * 3]); y1 = Math.max(y1, binHi[b * 3 + 1]); z1 = Math.max(z1, binHi[b * 3 + 2]);
        }
        leftA[b] = cnt ? area(x0, y0, z0, x1, y1, z1) : 0; leftN[b] = cnt;
      }
      x0 = y0 = z0 = Infinity; x1 = y1 = z1 = -Infinity; cnt = 0;
      for (let b = BINS - 1; b > 0; b--) {
        if (binN[b]) {
          cnt += binN[b];
          x0 = Math.min(x0, binLo[b * 3]); y0 = Math.min(y0, binLo[b * 3 + 1]); z0 = Math.min(z0, binLo[b * 3 + 2]);
          x1 = Math.max(x1, binHi[b * 3]); y1 = Math.max(y1, binHi[b * 3 + 1]); z1 = Math.max(z1, binHi[b * 3 + 2]);
        }
        const nl = leftN[b - 1];
        if (!nl || !cnt) continue;
        const cost = leftA[b - 1] * nl + area(x0, y0, z0, x1, y1, z1) * cnt;
        if (cost < best) { best = cost; bestAxis = a; bestBin = b; }
      }
    }
    const o = node * 8;
    const parentArea = area(nodes[o], nodes[o + 1], nodes[o + 2], nodes[o + 4], nodes[o + 5], nodes[o + 6]) || 1;
    // Stop splitting when tracing the children would cost more than testing every triangle here.
    if (bestAxis < 0 || TRAVERSE_COST + (TRI_COST * best) / parentArea >= TRI_COST * count) {
      if (count <= 64 || bestAxis < 0) {
        if (bestAxis < 0 && count > LEAF) { // all centroids coincide: split down the middle of the list
          const half = count >> 1; split(node, start, half, count);
        } else makeLeaf(node, start, count);
        continue;
      }
    }
    // Partition the triangles in place around the chosen bin boundary.
    const scale = BINS / (c1[bestAxis] - c0[bestAxis]);
    let i = start, j = start + count - 1;
    while (i <= j) {
      const t = order[i] * 3, b = Math.min(BINS - 1, ((cen[t + bestAxis] - c0[bestAxis]) * scale) | 0);
      if (b < bestBin) i++; else { const s = order[i]; order[i] = order[j]; order[j] = s; j--; }
    }
    let nl = i - start;
    if (nl === 0 || nl === count) nl = count >> 1;
    split(node, start, nl, count);
  }

  function split(node, start, nl, count) {
    const left = used; used += 2;
    if (used * 8 > nodes.length) { const g = new Float32Array(nodes.length * 2); g.set(nodes); nodes = g; }
    nodes[node * 8 + 3] = left; nodes[node * 8 + 7] = 0;
    bounds(left, start, nl); bounds(left + 1, start + nl, count - nl);
    stack.push([left, start, nl], [left + 1, start + nl, count - nl]);
  }

  return { nodes: nodes.slice(0, used * 8), order, nodeCount: used, triCount: n };
}

// Ray against triangle (Möller–Trumbore). Returns the distance t, or Infinity on a miss.
export function hitTriangle(tris, i, ox, oy, oz, dx, dy, dz) {
  const p = i * 9;
  const e1x = tris[p + 3] - tris[p], e1y = tris[p + 4] - tris[p + 1], e1z = tris[p + 5] - tris[p + 2];
  const e2x = tris[p + 6] - tris[p], e2y = tris[p + 7] - tris[p + 1], e2z = tris[p + 8] - tris[p + 2];
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return Infinity;
  const inv = 1 / det, tx = ox - tris[p], ty = oy - tris[p + 1], tz = oz - tris[p + 2];
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < 0 || u > 1) return Infinity;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return Infinity;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 1e-7 ? t : Infinity;
}

// CPU reference traversal, the same walk the GPU shader does. Used by tests and by picking.
export function intersectBVH(bvh, tris, o, d) {
  const { nodes, order } = bvh, inv = [1 / d[0], 1 / d[1], 1 / d[2]];
  let best = Infinity, tri = -1, tests = 0;
  const stack = [0];
  while (stack.length) {
    const k = stack.pop() * 8;
    let t0 = 0, t1 = best;
    for (let a = 0; a < 3; a++) {
      let n = (nodes[k + a] - o[a]) * inv[a], f = (nodes[k + 4 + a] - o[a]) * inv[a];
      if (n > f) { const s = n; n = f; f = s; }
      t0 = Math.max(t0, n); t1 = Math.min(t1, f);
    }
    if (t0 > t1) continue;
    const count = nodes[k + 7], a = nodes[k + 3];
    if (count > 0) {
      for (let j = a; j < a + count; j++) {
        tests++;
        const t = hitTriangle(tris, order[j], o[0], o[1], o[2], d[0], d[1], d[2]);
        if (t < best) { best = t; tri = order[j]; }
      }
    } else stack.push(a, a + 1);
  }
  return { t: best, tri, tests };
}
