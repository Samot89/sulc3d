// Geometrie ozubených kol pro konfigurátor /ozubena-kola (bez knihoven)
// Evolventní profil v čelní (příčné) rovině, vysunutí s natočením pro šikmé a šípové zuby.
// Výstup mesh(): Float32Array trojúhelníků (x,y,z ×3), normály ven – stejný formát jako ostatní konfigurátory.
(function () {
  const TAU = Math.PI * 2, DEG = Math.PI / 180;
  const inv = a => Math.tan(a) - a;
  const rot = (loop, f) => { const c = Math.cos(f), s = Math.sin(f); return loop.map(([x, y]) => [x * c - y * s, x * s + y * c]); };
  const circle = (r, n) => Array.from({ length: n }, (_, k) => [r * Math.cos(k / n * TAU), r * Math.sin(k / n * TAU)]);

  // Obrys vnějšího kola: zub 0 má osu v úhlu 0, body proti směru hodinových ručiček.
  // st = tloušťka zubu na roztečné kružnici (příčná), ra/rf = hlavová/patní kružnice
  function outline(z, mt, at, ra, rf, st) {
    const r = mt * z / 2, rb = r * Math.cos(at), pitchA = TAU / z;
    const psiB = st / (2 * r) + inv(at);                    // půlúhel zubu na základní kružnici
    const half = rho => rho <= rb ? psiB : psiB - inv(Math.acos(rb / rho));
    let pointed = false;
    if (half(ra) < 0.01 * pitchA) {                          // špičatý zub → zkrátit hlavu
      pointed = true;
      let lo = Math.max(rb, rf), hi = ra;
      for (let k = 0; k < 50; k++) { const mid = (lo + hi) / 2; if (half(mid) > 0.01 * pitchA) lo = mid; else hi = mid; }
      ra = lo;
    }
    const start = Math.max(rf, rb);
    if (2 * half(start) >= pitchA - 0.002) return { error: 'Zuby se v patě překrývají – zmenšete posunutí profilu nebo vůli.' };
    // úsek paty pod základní kružnicí mírně skloněný do mezery (≈ zaoblení paty) – ne přesně radiální
    const dl = rf < rb ? Math.min(0.04 / rf, 0.2 * (pitchA - 2 * psiB)) : 0;
    const nF = Math.max(8, Math.min(16, Math.round(6 + (ra - start) * 2))), nT = 3, nR = Math.max(3, Math.min(8, Math.round((pitchA - 2 * half(start)) * rf / 1.2)));
    const flank = [];
    for (let i = 0; i <= nF; i++) { const t = i / nF; flank.push(start + (ra - start) * (1 - Math.cos(t * Math.PI / 2))); } // hustěji u hlavy
    const P = (rho, a) => [rho * Math.cos(a), rho * Math.sin(a)];
    const pts = [];
    for (let k = 0; k < z; k++) {
      const c = k * pitchA;
      if (rf < rb) pts.push(P(rf, c - psiB - dl));
      for (const rho of flank) pts.push(P(rho, c - half(rho)));            // pravý bok nahoru
      const h = half(ra);
      for (let i = 1; i < nT; i++) pts.push(P(ra, c - h + 2 * h * i / nT)); // hlava
      for (let i = flank.length - 1; i >= 0; i--) pts.push(P(flank[i], c + half(flank[i]))); // levý bok dolů
      if (rf < rb) pts.push(P(rf, c + psiB + dl));
      const a1 = c + half(start) + dl, a2 = c + pitchA - half(start) - dl;
      for (let i = 1; i < nR; i++) pts.push(P(rf, a1 + (a2 - a1) * i / nR)); // pata mezi zuby
    }
    return { pts, ra, pointed, r, rb };
  }

  // Parametry jednoho kola (vnější), x = posunutí profilu, sign = směr sklonu
  function wheel(z, m, alphaDeg, betaDeg, x, j) {
    const beta = betaDeg * DEG, alpha = alphaDeg * DEG;
    const mt = m / Math.cos(beta), at = Math.atan(Math.tan(alpha) / Math.cos(beta));
    const r = mt * z / 2;
    const ra = r + m * (1 + x), rf = r - m * (1.25 - x);
    const st = mt * (Math.PI / 2 + 2 * x * Math.tan(alpha)) - j / 2;
    const o = outline(z, mt, at, ra, rf, st);
    const zv = z / Math.pow(Math.cos(beta), 3);
    const undercut = zv < 2 * (1 - x) / Math.pow(Math.sin(alpha), 2) - 0.5;
    return { ...o, z, m, mt, at, alpha, beta, x, rf, rOuter: o.ra || ra, pitch: Math.PI * m, undercut };
  }

  // Tvar otvoru (CCW) a jeho největší poloměr
  function boreLoop(type, d, xv) {
    if (type === 'none' || !(d > 0)) return null;
    const D = d + 0.2, R = D / 2, N = 72;
    if (type === 'round') return circle(R, N);
    if (type === 'hex') { const rc = D / Math.sqrt(3); return Array.from({ length: 6 }, (_, k) => [rc * Math.cos(k * TAU / 6), rc * Math.sin(k * TAU / 6)]); }
    if (type === 'd') {
      const yf = R - xv, xf = Math.sqrt(Math.max(0, R * R - yf * yf)), a0 = Math.atan2(yf, xf), a1 = Math.PI - a0, pts = [];
      // oblouk od a1 dokola k a0+2π (spodní část), pak rovná ploška nahoře
      for (let i = 0; i <= N; i++) { const a = a1 + (a0 + TAU - a1) * i / N; pts.push([R * Math.cos(a), R * Math.sin(a)]); }
      return pts.slice(0, -1).concat([[xf, yf]]).reverse().reverse(); // CCW: a1 → … → a0 (+2π), ploška zpět k a1
    }
    if (type === 'key') {
      const w = xv + 0.1, depth = R + xv * 0.5 + 0.1, xs = w / 2, ys = Math.sqrt(Math.max(0, R * R - xs * xs));
      const a0 = Math.atan2(ys, xs), a1 = Math.PI - a0, pts = [];
      for (let i = 0; i <= N; i++) { const a = a1 + (a0 + TAU - a1) * i / N; pts.push([R * Math.cos(a), R * Math.sin(a)]); }
      return pts.concat([[xs, depth], [-xs, depth]]);
    }
    return null;
  }
  // zhuštění hran otvoru (krok max. 1°), aby šel spojit s víkem podle úhlu
  function dense(loop) {
    const out = [];
    for (let k = 0; k < loop.length; k++) {
      const a = loop[k], b = loop[(k + 1) % loop.length];
      let d = Math.atan2(b[1], b[0]) - Math.atan2(a[1], a[0]);
      d = Math.abs(((d + 3 * Math.PI) % TAU) - Math.PI);
      const n = Math.max(1, Math.ceil(d / (TAU / 360)));
      for (let i = 0; i < n; i++) out.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
    }
    return out;
  }
  const loopRadius = l => l ? Math.max(...l.map(([x, y]) => Math.hypot(x, y))) : 0;
  const boreRadius = p => loopRadius(boreLoop(p.bore, p.boreD, p.boreX));

  // ── Triangulace ──
  // Úhly bodů obrysu „rozbalené“ vzestupně, start v bodě s nejmenším úhlem, uzavřeno (n+1 bodů)
  function polar(loop) {
    const n = loop.length, a = loop.map(([x, y]) => { const t = Math.atan2(y, x); return t < 0 ? t + TAU : t; });
    let s = 0;
    for (let k = 1; k < n; k++) if (a[k] < a[s]) s = k;
    const pts = [], ang = [];
    let add = 0, prev = -Infinity;
    for (let k = 0; k < n; k++) {
      const i = (s + k) % n;
      let t = a[i] + add;
      if (t < prev - 1e-7) { add += TAU; t += TAU; }
      pts.push(loop[i]); ang.push(t); prev = t;
    }
    pts.push(pts[0]); ang.push(ang[0] + TAU);
    return { pts, ang };
  }
  function makeOut() {
    const out = [];
    const tri = (a, b, c) => out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    // trojúhelník v rovině z s požadovanou orientací (up = normála +z)
    const flat = (a, b, c, z, up) => {
      const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (Math.abs(cr) < 1e-12) return;
      if ((cr > 0) === up) tri([a[0], a[1], z], [b[0], b[1], z], [c[0], c[1], z]);
      else tri([a[0], a[1], z], [c[0], c[1], z], [b[0], b[1], z]);
    };
    // mezikruží mezi dvěma hvězdicovými obrysy (vůči počátku) – „zip“ podle úhlu
    const annulus = (O, I, z, up) => {
      const A = polar(O), B = polar(I);
      let i = 0, j = 0;
      const nA = A.pts.length - 1, nB = B.pts.length - 1;
      while (i < nA || j < nB) {
        if (j >= nB || (i < nA && A.ang[i + 1] <= B.ang[j + 1])) { flat(A.pts[i], A.pts[i + 1], B.pts[j], z, up); i++; }
        else { flat(A.pts[i], B.pts[j + 1], B.pts[j], z, up); j++; }
      }
    };
    // vějíř z počátku – jen pro konvexní obrys (kružnici)
    const fan = (O, z, up) => { for (let k = 0; k < O.length; k++) flat([0, 0], O[k], O[(k + 1) % O.length], z, up); };
    // pás mezi obrysem a jeho průmětem na kružnici rc (stejné úhly → vždy platné čtyřúhelníky); vrací kružnici
    const ring = (O, rc, z, up) => {
      const C = O.map(([x, y]) => { const r = Math.hypot(x, y); return [x * rc / r, y * rc / r]; });
      for (let k = 0; k < O.length; k++) {
        const k1 = (k + 1) % O.length;
        flat(O[k], O[k1], C[k1], z, up); flat(O[k], C[k1], C[k], z, up);
      }
      return C;
    };
    // plášť mezi vrstvami (stejný počet bodů); outward = normála ven z obrysu CCW
    const wall = (layers, zs, outward) => {
      const n = layers[0].length;
      for (let j = 0; j < layers.length - 1; j++) {
        for (let k = 0; k < n; k++) {
          const k1 = (k + 1) % n;
          const a = [...layers[j][k], zs[j]], b = [...layers[j][k1], zs[j]], c = [...layers[j + 1][k1], zs[j + 1]], d = [...layers[j + 1][k], zs[j + 1]];
          if (outward) { tri(a, b, c); tri(a, c, d); } else { tri(a, c, b); tri(a, d, c); }
        }
      }
    };
    return { out, tri, flat, annulus, fan, ring, wall };
  }

  // Natočení vrstvy ve výšce z (šikmé a šípové zuby): φ = z·tanβ / r
  function twist(p, r, sign) {
    const k = sign * Math.tan((p.beta || 0) * DEG) / r;
    if (!p.beta) return { zs: [0, p.b], phi: () => 0 };
    const pitchA = TAU / p.z;
    if (p.t === 'herring') {
      const half = p.b / 2, n = Math.max(3, Math.min(40, Math.ceil(Math.abs(k * half) / (pitchA / 8))));
      const zs = []; for (let i = 0; i <= 2 * n; i++) zs.push(p.b * i / (2 * n));
      return { zs, phi: z => k * (z <= half ? z : p.b - z) };
    }
    const n = Math.max(4, Math.min(80, Math.ceil(Math.abs(k * p.b) / (pitchA / 8))));
    const zs = []; for (let i = 0; i <= n; i++) zs.push(p.b * i / n);
    return { zs, phi: z => k * z };
  }

  // Vnější kolo s otvorem a nábojem
  function externalMesh(w, p, sign, hole, hub) {
    const M = makeOut();
    const tw = twist({ ...p, z: w.z }, w.r, sign);
    const layers = tw.zs.map(z => rot(w.pts, tw.phi(z)));
    M.wall(layers, tw.zs, true);
    const top = p.b, bottomLoop = layers[0], topLoop = layers[layers.length - 1];
    const zTop = hub ? top + hub.h : top;
    if (hole) hole = dense(hole);
    // víko: obrys → pomocná kružnice (mezi otvorem a patou) → otvor / střed
    const hR = loopRadius(hole), rc = hole ? (w.rf + hR) / 2 : w.rf * 0.5;
    const cap = (C, z, up) => { if (hole) M.annulus(C, hole, z, up); else M.fan(C, z, up); };
    if (hole) M.wall([hole, hole], [0, zTop], false);
    cap(M.ring(bottomLoop, rc, 0, false), 0, false);
    if (hub) {
      const hc = M.ring(topLoop, hub.r, top, true);
      M.wall([hc, hc], [top, zTop], true);
      cap(hc, zTop, true);
    } else cap(M.ring(topLoop, rc, top, true), top, true);
    return new Float32Array(M.out);
  }

  // Vnitřní ozubení: vnější kruh věnce + zuby dovnitř (obrys díry = „vnější kolo“ s prohozenou hlavou a patou)
  function internalGeom(p) {
    const alpha = p.alpha * DEG, m = p.m, z = p.z;
    const r = m * z / 2;
    const o = outline(z, m, alpha, r + 1.25 * m, r - m, m * Math.PI / 2 + p.j / 2);
    if (o.error) return { error: o.error };
    const rOuter = r + 1.25 * m + p.rim;
    return { kind: 'internal', pts: o.pts, r, ra: r - m, rf: r + 1.25 * m, rOuter, pitch: Math.PI * m, mt: m, at: alpha, z };
  }
  function internalMesh(g, p) {
    const M = makeOut();
    M.wall([g.pts, g.pts], [0, p.b], false);
    const oc = M.ring(g.pts, g.rOuter, 0, false);
    M.ring(g.pts, g.rOuter, p.b, true);
    M.wall([oc, oc], [0, p.b], true);
    return new Float32Array(M.out);
  }

  // Hřeben: profil v rovině XY (délka × výška), vysunutý o šířku b ve směru Z
  function rackGeom(p) {
    const m = p.m, pitch = Math.PI * m, a = p.alpha * DEG, n = p.z;
    const yRoot = p.rim, yp = yRoot + 1.25 * m, yTop = yp + m;
    const s = pitch / 2 - p.j / 2;
    const hwTop = s / 2 - m * Math.tan(a), hwBot = s / 2 + 1.25 * m * Math.tan(a);
    if (hwTop <= 0.05) return { error: 'Zuby hřebene vycházejí do špičky – zmenšete vůli.' };
    const L = n * pitch, T = [[0, yRoot]];
    for (let k = 0; k < n; k++) {
      const xc = pitch / 2 + k * pitch;
      T.push([xc - hwBot, yRoot], [xc - hwTop, yTop], [xc + hwTop, yTop], [xc + hwBot, yRoot]);
    }
    T.push([L, yRoot]);
    return { kind: 'rack', top: T, length: L, height: yTop, pitchY: yp, pitch, yRoot };
  }
  function rackMesh(g, p) {
    const M = makeOut();
    const T = g.top, B = T.map(([x]) => [x, 0]);
    // obrys CCW: spodek zleva doprava, nahoru, vršek zprava doleva
    const loop = B.concat(T.slice().reverse());
    M.wall([loop, loop], [0, p.b], true);
    for (let k = 0; k < T.length - 1; k++) {
      M.flat(B[k], B[k + 1], T[k + 1], 0, false); M.flat(B[k], T[k + 1], T[k], 0, false);
      M.flat(B[k], B[k + 1], T[k + 1], p.b, true); M.flat(B[k], T[k + 1], T[k], p.b, true);
    }
    return new Float32Array(M.out);
  }

  // Veřejné API
  function geometry(p) {
    if (p.t === 'rack') {
      const g = rackGeom(p);
      if (g.error) return g;
      // náhled: rozteční přímka v y = 0, hřeben vycentrovaný
      const outline2d = [[0, 0], [g.length, 0]].concat(g.top.slice().reverse()).map(([x, y]) => [x - g.length / 2, y - g.pitchY]);
      return { ...g, outline: outline2d.reverse().reverse(), holes2d: [] };
    }
    if (p.t === 'internal') {
      const g = internalGeom(p);
      if (g.error) return g;
      return { ...g, outline: circle(g.rOuter, 180), holes2d: [g.pts.slice().reverse()] };
    }
    const w = wheel(p.z, p.m, p.alpha, p.beta, p.x1, p.j);
    if (w.error) return w;
    const hole = boreLoop(p.bore, p.boreD, p.boreX);
    return { kind: 'ext', ...w, outline: w.pts, holes2d: hole ? [hole.slice().reverse()] : [], ra: w.ra };
  }
  function invInverse(v) { let a = 0.5; for (let k = 0; k < 40; k++) a -= (inv(a) - v) / (Math.tan(a) ** 2); return a; }
  const mateHole = p => p.bore2 > 0 ? [boreLoop('round', p.bore2, 0).reverse()] : [];
  function pair(p) {
    const g = p.g;
    if (p.t === 'rack') {
      const w = wheel(p.z2, p.m, p.alpha, 0, 0, p.j);
      if (w.error) return w;
      const even = p.z % 2 === 0;
      return { kind: 'ext', outline: w.pts, holes2d: mateHole(p), cx: even ? 0 : g.pitch / 2, cy: w.r, phase: -Math.PI / 2, dir: 1, r: w.r, rOuter: w.ra, distance: g.pitchY + w.r, undercut2: w.undercut };
    }
    if (p.t === 'internal') {
      const w = wheel(p.z2, p.m, p.alpha, 0, 0, p.j);
      if (w.error) return w;
      return { kind: 'ext', outline: w.pts, holes2d: mateHole(p), cx: g.r - w.r, cy: 0, phase: 0, dir: 1, r: w.r, rOuter: w.ra, distance: g.r - w.r, undercut2: w.undercut };
    }
    const w = wheel(p.z2, p.m, p.alpha, p.beta, p.x2, p.j);
    if (w.error) return w;
    let a = g.r + w.r;
    if (p.x1 || p.x2) {
      const awt = invInverse(inv(g.at) + 2 * Math.tan(p.alpha * DEG) * (p.x1 + p.x2) / (p.z + p.z2));
      a = (g.r + w.r) * Math.cos(g.at) / Math.cos(awt);
    }
    return { kind: 'ext', outline: w.pts, holes2d: mateHole(p), cx: a, cy: 0, phase: Math.PI + Math.PI / p.z2, dir: -1, r: w.r, rOuter: w.ra, distance: a, undercut2: w.undercut };
  }
  function mesh(p) {
    const g = p.g;
    if (g.kind === 'rack') return rackMesh(g, p);
    if (g.kind === 'internal') return internalMesh(g, p);
    const hole = boreLoop(p.bore, p.boreD, p.boreX);
    const hub = p.hubD && p.hubH ? { r: p.hubD / 2, h: p.hubH } : null;
    return externalMesh(g, p, 1, hole, hub);
  }
  function mateMesh(p) {
    const straight = p.t === 'rack' || p.t === 'internal';
    const w = wheel(p.z2, p.m, p.alpha, straight ? 0 : p.beta, straight ? 0 : p.x2, p.j);
    const hole = p.bore2 > 0 ? boreLoop('round', p.bore2, 0) : null;
    const q = { ...p, z: p.z2, beta: straight ? 0 : p.beta };
    return externalMesh(w, q, -1, hole, null); // protikolo má opačný sklon zubů
  }

  window.Sulc3DGears = { geometry, pair, mesh, mateMesh, boreRadius, _test: { outline, wheel, boreLoop, polar } };
})();
