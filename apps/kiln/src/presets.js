// Example scenes. Each builds nodes into an empty graph.

export function buildPreset(g, name) {
  g.clear();
  const L = (a, b, i = 0) => { b.inputs[i] = a.id; };
  const A = (type, col, row, params, nm) => g.addNode(type, 20 + col * 200, 20 + row * 90, params, nm);
  if (name === 'rocks') {
    const gr = A('grid', 0, 0, { sx: 12, sz: 12, rows: 60, cols: 60 }), hill = A('noise', 1, 0, { amp: 1.4, freq: 0.18, oct: 5, mode: 'up' });
    const col = A('color', 2, 0, { mode: 'ramp', c1: '#5b7a3a', c2: '#c9c19a' });
    const sc = A('scatter', 2, 1, { count: 140, seed: 4 }), rnd = A('randomize', 3, 1, { min: 0.25, max: 0.9 });
    const sp = A('sphere', 0, 2, { r: 0.5, rows: 8, cols: 12 }), rk = A('noise', 1, 2, { amp: 0.35, freq: 1.6, oct: 3, mode: 'normal' }, 'rockshape');
    const rc = A('color', 2, 2, { c1: '#8d8a84' }, 'rockcolor'), cp = A('copy', 4, 2, { scale: 0.9, spin: 180 }), mg = A('merge', 5, 0);
    L(gr, hill); L(hill, col); L(hill, sc); L(sc, rnd); L(sp, rk); L(rk, rc); L(rc, cp, 0); L(rnd, cp, 1); L(col, mg, 0); L(cp, mg, 1);
    g.disp = mg.id; g.sel = cp.id;
  } else if (name === 'tower') {
    const tb = A('tube', 0, 0, { r: 0.8, h: 6, rows: 40, cols: 8, caps: true });
    const sc = A('script', 1, 0, { code: '// Twist the tube more the higher it goes\nconst a = @P.y * 0.5 + sin(@Time) * 0.4;\nconst x = @P.x * cos(a) - @P.z * sin(a);\nconst z = @P.x * sin(a) + @P.z * cos(a);\nconst s = 1 - (@P.y + 3) * 0.08;\n@P = vec(x * s, @P.y + 3, z * s);\n@Cd = mix(vec(0.15, 0.35, 0.8), vec(1, 0.55, 0.3), fit(@P.y, 0, 6, 0, 1));' }, 'twist');
    const tr = A('torus', 1, 2, { R: 1.4, r: 0.08, rows: 40, cols: 8 }), ln = A('line', 0, 1, { len: 5.6, n: 8 });
    const rs = A('script', 1, 1, { code: '// Shrink the rings near the top\nf@pscale = 1 - @P.y * 0.1;' }, 'ringsize');
    const cp = A('copy', 2, 1, { orient: false, spin: 0 }), mg = A('merge', 3, 0);
    L(tb, sc); L(ln, rs); L(tr, cp, 0); L(rs, cp, 1); L(sc, mg, 0); L(cp, mg, 1);
    g.disp = mg.id; g.sel = sc.id;
  } else if (name === 'fountain') {
    const src = A('sphere', 0, 0, { r: 0.3, rows: 6, cols: 8 }), pt = A('particles', 1, 0, { rate: 30, vel: [0, 6, 0], spread: 1.6 });
    const cl = A('script', 2, 0, { code: '// Colour each particle by its speed\n@Cd = mix(vec(0.2, 0.6, 1), vec(1, 0.4, 0.2), fit(length(@v), 0, 7, 0, 1));' }, 'speedcolor');
    const bx = A('box', 2, 1, { size: [0.12, 0.12, 0.12] }), cp = A('copy', 3, 0, { orient: false, spin: 180 });
    const gr = A('grid', 2, 2, { sx: 8, sz: 8, rows: 2, cols: 2 }), gc = A('color', 3, 2, { c1: '#2a3338' }), mg = A('merge', 4, 0);
    L(src, pt); L(pt, cl); L(bx, cp, 0); L(cl, cp, 1); L(cp, mg, 0); L(gr, gc); L(gc, mg, 1);
    g.disp = mg.id; g.sel = pt.id;
  }
}
