// Turns a source car body (GLB, any scale or orientation, one textured surface) into a game
// vehicle asset:
//   - scaled to the catalogue length, sitting on y = 0, front towards -z, mid-wheelbase at z = 0
//   - the modelled wheels cut out (the game fits its own steerable, customisable wheels)
//   - the base colour split into repaintable paint (alpha = paint mask, rgb = neutral shading)
//     and everything else, plus a mask texture: r = tail lamps, g = head lamps, b = glass
//   - smooth normals, three levels of detail, meshopt compression, WebP textures
//   - a JSON sidecar with wheel pivots, lamp positions and attachment points
// Source bodies for image-to-3D are rendered in a key colour (chroma green) so the paint can be
// separated reliably. Nothing here needs a GPU; previews are made by scripts/assets/preview.ts.

import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });

const s2l = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const l2s = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const median = (a) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(); return s[s.length >> 1]; };
const pct = (a, p) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

function hsv(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-5) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  return [h, mx > 1e-5 ? d / mx : 0, mx];
}
/** How strongly a colour is the key paint (0..1). `key` is the hue in degrees. */
function paintness(r, g, b, key) {
  const [h, s, v] = hsv(r, g, b);
  const dh = Math.abs(((h - key + 540) % 360) - 180);
  // Near black, hue and saturation are noise: tinted glass with a faint green cast (0,7,5) reads as
  // fully saturated green, and its compression blocks came out as khaki squares in the windows.
  // Paint, even in deep shadow, has real colour (max - min) as well.
  return (1 - smooth(34, 52, dh)) * smooth(0.14, 0.3, s) * smooth(0.012, 0.045, v) * smooth(0.03, 0.06, v * s);
}
const isRed = (r, g, b) => { const [h, s, v] = hsv(r, g, b); return (h < 20 || h > 342) && s > 0.5 && v > 0.18; };

async function readSource(path) {
  const doc = await io.read(path);
  const parts = [];
  let image = null;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const m = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const P = prim.getAttribute('POSITION'), UV = prim.getAttribute('TEXCOORD_0');
      if (!P || !UV) continue;
      const n = P.getCount();
      const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2);
      const e = [0, 0, 0];
      for (let i = 0; i < n; i++) {
        P.getElement(i, e);
        pos[i * 3] = m[0] * e[0] + m[4] * e[1] + m[8] * e[2] + m[12];
        pos[i * 3 + 1] = m[1] * e[0] + m[5] * e[1] + m[9] * e[2] + m[13];
        pos[i * 3 + 2] = m[2] * e[0] + m[6] * e[1] + m[10] * e[2] + m[14];
        UV.getElement(i, e);
        uv[i * 2] = e[0]; uv[i * 2 + 1] = e[1];
      }
      const I = prim.getIndices();
      const all = I ? I.getArray() : Uint32Array.from({ length: n }, (_, i) => i);
      // Generated meshes occasionally carry NaN vertices; drop the triangles that use them.
      const bad = (v) => !Number.isFinite(pos[v * 3]) || !Number.isFinite(pos[v * 3 + 1]) || !Number.isFinite(pos[v * 3 + 2]);
      const kept = [];
      for (let t = 0; t < all.length; t += 3) if (!bad(all[t]) && !bad(all[t + 1]) && !bad(all[t + 2])) kept.push(all[t], all[t + 1], all[t + 2]);
      for (let v = 0; v < n; v++) if (bad(v)) { pos[v * 3] = pos[v * 3 + 1] = pos[v * 3 + 2] = 0; }
      const idx = Uint32Array.from(kept);
      // Image-to-3D meshes have patches wound the wrong way (they render as dark back faces). The
      // generator's own vertex normals come from its surface field and point outwards reliably:
      // turn every triangle to agree with them.
      const N = prim.getAttribute('NORMAL');
      let flipped = 0;
      if (N) {
        const nn = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) { N.getElement(i, e); for (let k = 0; k < 3; k++) nn[i * 3 + k] = m[k] * e[0] + m[4 + k] * e[1] + m[8 + k] * e[2]; }
        for (let t = 0; t < idx.length; t += 3) {
          const a = idx[t], b = idx[t + 1], c = idx[t + 2];
          const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
          const vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
          const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
          const sx = nn[a * 3] + nn[b * 3] + nn[c * 3], sy = nn[a * 3 + 1] + nn[b * 3 + 1] + nn[c * 3 + 1], sz = nn[a * 3 + 2] + nn[b * 3 + 2] + nn[c * 3 + 2];
          // Only clear disagreements: along sharp creases the averaged normal is ambiguous.
          const d = (fx * sx + fy * sy + fz * sz) / (Math.hypot(fx, fy, fz) * Math.hypot(sx, sy, sz) || 1);
          if (d < -0.35) { idx[t + 1] = c; idx[t + 2] = b; flipped++; }
        }
      }
      console.log(`  winding: ${flipped} of ${idx.length / 3} triangles turned to match the source normals`);
      parts.push({ pos, uv, idx });
      image ??= prim.getMaterial()?.getBaseColorTexture()?.getImage() ?? null;
    }
  }
  if (!parts.length || !image) throw new Error(`${path}: no textured mesh found`);
  // Concatenate (image-to-3D output is one primitive; this keeps multi-part sources working when they share a texture).
  const nV = parts.reduce((s, p) => s + p.pos.length / 3, 0), nI = parts.reduce((s, p) => s + p.idx.length, 0);
  const pos = new Float32Array(nV * 3), uv = new Float32Array(nV * 2), idx = new Uint32Array(nI);
  let vo = 0, io2 = 0;
  for (const p of parts) { pos.set(p.pos, vo * 3); uv.set(p.uv, vo * 2); for (let i = 0; i < p.idx.length; i++) idx[io2 + i] = p.idx[i] + vo; vo += p.pos.length / 3; io2 += p.idx.length; }
  return { pos, uv, idx, image };
}

/** Separable box blur of a T×T float image. */
function boxBlur(src, T, r) {
  const tmp = new Float32Array(T * T), out = new Float32Array(T * T), n = 2 * r + 1;
  for (let y = 0; y < T; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * T + Math.min(T - 1, Math.max(0, x))];
    for (let x = 0; x < T; x++) {
      tmp[y * T + x] = acc / n;
      acc += src[y * T + Math.min(T - 1, x + r + 1)] - src[y * T + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < T; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(T - 1, Math.max(0, y)) * T + x];
    for (let y = 0; y < T; y++) {
      out[y * T + x] = acc / n;
      acc += tmp[Math.min(T - 1, y + r + 1) * T + x] - tmp[Math.max(0, y - r) * T + x];
    }
  }
  return out;
}

/**
 * Finds the headlamps in a front view of the car (1 cm cells, frontmost surface only) and returns
 * which texels belong to them. Image-to-3D textures are too soft for a colour rule alone: smoked
 * lamps are as dark as the grille, pale lenses pick up the key colour and read as paint, and chrome
 * bumpers are as bright as a lamp. Shape and placement settle it: a headlamp is a compact patch at
 * lamp height, off the centreline, enclosed by paint, with a mirror twin on the other side. Lamps
 * set into a full-width grille are the bright, colourless blobs inside it, under the same tests.
 */
function findHeadlamps({ raw, P, X, Y, Z, T, H }) {
  const C = 0.01;
  let x0 = Infinity, x1 = -Infinity;
  for (let o = 0; o < T * T; o++) if (Y[o] >= 0 && Z[o] < 0) { x0 = Math.min(x0, X[o]); x1 = Math.max(x1, X[o]); }
  const GW = Math.ceil((x1 - x0) / C) + 1, GH = Math.ceil(H / C) + 1, N = GW * GH;
  const cell = (o) => { const gx = Math.floor((X[o] - x0) / C), gy = Math.floor(Y[o] / C); return gx < 0 || gy < 0 || gx >= GW || gy >= GH ? -1 : gy * GW + gx; };
  const front = new Float32Array(N).fill(Infinity);
  for (let o = 0; o < T * T; o++) if (Y[o] >= 0 && Z[o] < 0) { const c = cell(o); if (c >= 0 && Z[o] < front[c]) front[c] = Z[o]; }
  // Average what lies on the frontmost surface of each cell.
  const n = new Float32Array(N), sP = new Float32Array(N), sV = new Float32Array(N), sS = new Float32Array(N);
  for (let o = 0; o < T * T; o++) {
    if (Y[o] < 0 || Z[o] >= 0) continue;
    const c = cell(o);
    if (c < 0 || Z[o] > front[c] + 0.02) continue;
    const r = raw[o * 4] / 255, g = raw[o * 4 + 1] / 255, b = raw[o * 4 + 2] / 255, v = Math.max(r, g, b);
    n[c]++; sP[c] += P[o]; sV[c] += v; sS[c] += v > 0.04 ? (v - Math.min(r, g, b)) / v : 0;
  }
  const xc = (c) => x0 + ((c % GW) + 0.5) * C, yc = (c) => (Math.floor(c / GW) + 0.5) * C;
  let zNose = Infinity;
  for (let c = 0; c < N; c++) if (n[c]) zNose = Math.min(zNose, front[c]);
  let halfW = 0;
  for (let c = 0; c < N; c++) if (n[c] && yc(c) > 0.3 * H && yc(c) < 0.8 * H) halfW = Math.max(halfW, Math.abs(xc(c)));
  const pOf = (c) => sP[c] / n[c], vOf = (c) => sV[c] / n[c], satOf = (c) => sS[c] / n[c];
  // Paint is the vivid key colour, as saturated as this car's paint; paler "paint" (a lens tinted by
  // the key colour, baked highlights) is not.
  const paintSat = [];
  for (let c = 0; c < N; c++) if (n[c] && pOf(c) > 0.5) paintSat.push(satOf(c));
  const satCut = Math.max(0.4, 0.75 * (pct(paintSat, 0.1) || 0));
  const vivid = (c) => n[c] > 0 && pOf(c) > 0.5 && satOf(c) > satCut;
  const components = (inSet) => {
    const label = new Int32Array(N).fill(-1), out = [];
    for (let c0 = 0; c0 < N; c0++) {
      if (label[c0] >= 0 || !inSet(c0)) continue;
      const cells = [c0]; label[c0] = out.length;
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i], gx = c % GW;
        for (const d of [gx > 0 ? -1 : 0, gx < GW - 1 ? 1 : 0, -GW, GW]) {
          const q = c + d;
          if (d === 0 || q < 0 || q >= N || label[q] >= 0 || !inSet(q)) continue;
          label[q] = out.length; cells.push(q);
        }
      }
      out.push(cells);
    }
    return { label, out };
  };
  const describe = (cells, label, id) => {
    let sx = 0, sy = 0, sz = 0, lo = Infinity, hi = -Infinity, ylo = Infinity, yhi = -Infinity, edge = 0, edgeVivid = 0, paintish = 0;
    const vs = [], slope = [], mine = new Set(cells);
    for (const c of cells) {
      if (mine.has(c + GW)) slope.push(Math.abs(front[c + GW] - front[c]) / C);
      const x = xc(c), y = yc(c);
      sx += x; sy += y; sz += front[c]; lo = Math.min(lo, x); hi = Math.max(hi, x); ylo = Math.min(ylo, y); yhi = Math.max(yhi, y);
      vs.push(vOf(c)); if (pOf(c) > 0.5) paintish++;
      const gx = c % GW;
      for (const d of [gx > 0 ? -1 : 0, gx < GW - 1 ? 1 : 0, -GW, GW]) { const q = c + d; if (d === 0 || q < 0 || q >= N || label[q] === id) continue; edge++; if (vivid(q)) edgeVivid++; }
    }
    vs.sort((a, b) => a - b);
    return { cells, cx: sx / cells.length, cy: sy / cells.length, cz: sz / cells.length, lo, hi, w: hi - lo, h: yhi - ylo, enclosed: edge ? edgeVivid / edge : 0, paintish: paintish / cells.length, slope: slope.length ? median(slope) : 0, vMean: vs.reduce((a, b) => a + b, 0) / vs.length, contrast: vs[Math.floor(vs.length * 0.85)] - vs[Math.floor(vs.length * 0.15)] };
  };
  // In the nose (mirrors are outboard and paired too, but far back), above the bumper intakes,
  const placed = (k) => k.cells.length >= 25 && k.cells.length <= 1000 && k.w < 0.6 && k.h < 0.35 && Math.sign(k.lo) === Math.sign(k.hi)
    && Math.abs(k.cx) > 0.35 * halfW && Math.min(Math.abs(k.lo), Math.abs(k.hi)) > 0.15 * halfW && k.cy > 0.38 * H && k.cy < 0.8 * H && k.cz < zNose + 0.6
    && k.slope < 2.5; // facing forward, not up (bonnet vents)
  const cand = [], big = [];
  const holes = components((c) => n[c] > 0 && !vivid(c));
  holes.out.forEach((cells, id) => {
    const k = describe(cells, holes.label, id);
    // Mostly pale "paint" (a lens tinted by the key colour) must look like a lamp: light and dark parts.
    if (placed(k) && k.enclosed > 0.45 && (k.paintish < 0.5 || k.contrast > 0.25)) cand.push(k);
    else if (cells.length > 1000 || Math.sign(k.lo) !== Math.sign(k.hi)) big.push({ cells: new Set(cells), cut: Math.max(0.15, 3 * median(cells.map(vOf))) });
  });
  // Lamps set into a grille or a dark band: colourless blobs well above the band's own brightness.
  const brightIn = (c) => big.some((g) => g.cells.has(c) && vOf(c) > g.cut);
  const bright = components((c) => n[c] > 0 && !vivid(c) && satOf(c) < 0.35 && brightIn(c));
  bright.out.forEach((cells, id) => { const k = describe(cells, bright.label, id); if (placed(k)) cand.push(k); });
  // Headlamps come in mirrored pairs.
  const lamps = cand.filter((k) => cand.some((m) => m !== k && Math.abs(m.cx + k.cx) < 0.12 && Math.abs(m.cy - k.cy) < 0.08));
  // The cells say roughly where each lamp is (grown by 2 cm); each texel's own colour then draws the
  // edge, so the outline follows the lamp and not the 1 cm grid.
  let isLamp = new Uint8Array(N);
  for (const k of lamps) for (const c of k.cells) isLamp[c] = 1;
  for (let pass = 0; pass < 2; pass++) {
    const next = isLamp.slice();
    for (let c = 0; c < N; c++) {
      if (!isLamp[c]) continue;
      const gx = c % GW;
      for (const d of [gx > 0 ? -1 : 0, gx < GW - 1 ? 1 : 0, -GW, GW]) { const q = c + d; if (d !== 0 && q >= 0 && q < N && n[q]) next[q] = 1; }
    }
    isLamp = next;
  }
  const lamp = new Uint8Array(T * T);
  let texels = 0;
  for (let o = 0; o < T * T; o++) {
    if (Y[o] < 0 || Z[o] >= 0) continue;
    const c = cell(o);
    if (c < 0 || !isLamp[c] || Z[o] > front[c] + 0.03) continue;
    const r = raw[o * 4] / 255, g = raw[o * 4 + 1] / 255, b = raw[o * 4 + 2] / 255, v = Math.max(r, g, b);
    if (P[o] > 0.5 && v > 0.04 && (v - Math.min(r, g, b)) / v > satCut) continue; // paint around the lamp
    lamp[o] = 1; texels++;
  }
  return { lamp, lamps: lamps.map((k) => [+k.cx.toFixed(2), +k.cy.toFixed(2), k.cells.length]), texels };
}

/** Grows covered texels (cover[o] >= 0) into uncovered ones, `passes` texels deep. */
function dilate(buf, ch, cover, T, passes) {
  let filled = Uint8Array.from(cover, (v) => (v >= 0 ? 1 : 0));
  for (let p = 0; p < passes; p++) {
    const next = filled.slice();
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
      const o = y * T + x;
      if (filled[o]) continue;
      let n = 0;
      const acc = [0, 0, 0, 0];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= T || yy >= T) continue;
        const q = yy * T + xx;
        if (!filled[q]) continue;
        for (let k = 0; k < ch; k++) acc[k] += buf[q * ch + k];
        n++;
      }
      if (!n) continue;
      for (let k = 0; k < ch; k++) buf[o * ch + k] = Math.round(acc[k] / n);
      next[o] = 1;
    }
    filled = next;
  }
}

function bounds(pos) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { const v = pos[i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  return { min, max };
}

/** Area-weighted normals shared by position (so UV seams do not show), then relaxed to calm small ripples. */
// `passes` rounds of neighbour averaging everywhere, then `paintPasses` more where `paintW` (per
// vertex) is set: the generated panels are wavy over 10 to 30 cm, which showed as rippling
// reflections, and only the paint should be faired that far (lamps, grilles and trim keep detail).
function smoothNormals(pos, idx, passes, paintW = null, paintPasses = 0) {
  const nV = pos.length / 3;
  const key = new Map(), uid = new Uint32Array(nV);
  let nU = 0;
  for (let i = 0; i < nV; i++) {
    const k = `${Math.round(pos[i * 3] * 2e4)},${Math.round(pos[i * 3 + 1] * 2e4)},${Math.round(pos[i * 3 + 2] * 2e4)}`;
    let u = key.get(k);
    if (u === undefined) { u = nU++; key.set(k, u); }
    uid[i] = u;
  }
  let acc = new Float32Array(nU * 3);
  const edges = new Map();
  const link = (a, b) => { if (a === b) return; let s = edges.get(a); if (!s) edges.set(a, (s = new Set())); s.add(b); };
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) { const u = uid[v]; acc[u * 3] += nx; acc[u * 3 + 1] += ny; acc[u * 3 + 2] += nz; }
    const ua = uid[a], ub = uid[b], uc = uid[c];
    link(ua, ub); link(ub, ua); link(ub, uc); link(uc, ub); link(ua, uc); link(uc, ua);
  }
  const norm = (arr) => { for (let i = 0; i < arr.length; i += 3) { const l = Math.hypot(arr[i], arr[i + 1], arr[i + 2]) || 1; arr[i] /= l; arr[i + 1] /= l; arr[i + 2] /= l; } };
  norm(acc);
  let paintU = null;
  if (paintW) { paintU = new Uint8Array(nU); for (let i = 0; i < nV; i++) if (paintW[i] > 0.5) paintU[uid[i]] = 1; }
  for (let p = 0; p < passes + paintPasses; p++) {
    const next = Float32Array.from(acc);
    for (const [u, set] of edges) {
      if (p >= passes && !paintU[u]) continue;
      const x = acc[u * 3], y = acc[u * 3 + 1], z = acc[u * 3 + 2];
      for (const o of set) {
        const d = x * acc[o * 3] + y * acc[o * 3 + 1] + z * acc[o * 3 + 2];
        if (d < 0.8) continue; // keep real creases (panel gaps, lamp edges, spoilers)
        next[u * 3] += acc[o * 3] * 0.6; next[u * 3 + 1] += acc[o * 3 + 1] * 0.6; next[u * 3 + 2] += acc[o * 3 + 2] * 0.6;
      }
    }
    norm(next);
    acc = next;
  }
  const out = new Float32Array(nV * 3);
  for (let i = 0; i < nV; i++) { const u = uid[i]; out[i * 3] = acc[u * 3]; out[i * 3 + 1] = acc[u * 3 + 1]; out[i * 3 + 2] = acc[u * 3 + 2]; }
  return out;
}

function compact(pos, uv, nrm, idx) {
  const map = new Int32Array(pos.length / 3).fill(-1);
  let n = 0;
  for (let i = 0; i < idx.length; i++) if (map[idx[i]] < 0) map[idx[i]] = n++;
  const p = new Float32Array(n * 3), u = new Float32Array(n * 2), nn = new Float32Array(n * 3);
  for (let i = 0; i < map.length; i++) {
    const j = map[i];
    if (j < 0) continue;
    p.set(pos.subarray(i * 3, i * 3 + 3), j * 3); u.set(uv.subarray(i * 2, i * 2 + 2), j * 2); nn.set(nrm.subarray(i * 3, i * 3 + 3), j * 3);
  }
  return { pos: p, uv: u, nrm: nn, idx: Uint32Array.from(idx, (v) => map[v]) };
}

/**
 * @param {{ id: string, src: string, out: string, length: number, key?: number, flip?: boolean, belt?: number,
 *   wheel?: { radius?: number, zF?: number, zR?: number, cut?: number }, lods?: number[], texture?: number, smooth?: number, source: object }} cfg
 */
/**
 * For a source whose lamps are a featureless blur (cfg.drawLamps). The texture is too coarse to hold
 * a sharp lamp (about 7 mm a texel there), so the game draws the lamp's insides in the body shader,
 * inside the box returned here ([|x| inboard, outboard, y bottom, top, z front, back], body space,
 * both sides alike); the texture only holds the dark housing. Texels inside the outline but a
 * little deeper than the lens (the lamp's recess, never tagged as lamp) join `lamp` too, so no
 * source smudge is left inside.
 */
function lampBoxFor({ lamp, X, Y, Z, T }) {
  const G = 0.003;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let o = 0; o < T * T; o++) if (lamp[o]) { const ax = Math.abs(X[o]); x0 = Math.min(x0, ax); x1 = Math.max(x1, ax); y0 = Math.min(y0, Y[o]); y1 = Math.max(y1, Y[o]); }
  if (!(x1 > x0)) return null;
  const GW = Math.ceil((x1 - x0) / G) + 5, GH = Math.ceil((y1 - y0) / G) + 5;
  const gi = (o) => (Math.floor((Y[o] - y0) / G) + 2) * GW + Math.floor((Math.abs(X[o]) - x0) / G) + 2;
  let occ = new Uint8Array(GW * GH);
  for (let o = 0; o < T * T; o++) if (lamp[o]) occ[gi(o)] = 1;
  // Close the gaps between rasterized texels (grow 2 cells, shrink 2).
  const step = (src, grow) => {
    const d = new Uint8Array(src.length);
    for (let y = 1; y < GH - 1; y++) for (let x = 1; x < GW - 1; x++) {
      const i = y * GW + x, nb = [src[i], src[i - 1], src[i + 1], src[i - GW], src[i + GW]];
      d[i] = grow ? (nb.some(Boolean) ? 1 : 0) : (nb.every(Boolean) ? 1 : 0);
    }
    return d;
  };
  occ = step(step(step(step(occ, true), true), false), false);
  let deep = -Infinity;
  for (let o = 0; o < T * T; o++) if (lamp[o]) deep = Math.max(deep, Z[o]);
  for (let o = 0; o < T * T; o++) {
    if (Y[o] < 0 || Z[o] >= 0 || lamp[o] || Math.abs(X[o]) < x0 || Math.abs(X[o]) > x1 || Y[o] < y0 || Y[o] > y1) continue;
    if (occ[gi(o)] && Z[o] <= deep + 0.04) lamp[o] = 1;
  }
  const xs = [], ys = [], zs = [];
  for (let o = 0; o < T * T; o++) if (lamp[o]) { xs.push(Math.abs(X[o])); ys.push(Y[o]); zs.push(Z[o]); }
  const q = (a, f) => { a.sort((m, n) => m - n); return a[Math.min(a.length - 1, Math.floor(f * a.length))]; };
  return [q(xs, 0.04), q(xs, 0.96), q(ys, 0.04), q(ys, 0.96), q(zs, 0.02), q(zs, 0.98)].map((v) => +v.toFixed(3));
}

/**
 * How a found lamp is redrawn: split into dark housing and bright lens or reflector along the
 * source's own light and dark parts. Returns the smoothed brightness per texel and the split.
 */
function lampTone(lamp, raw, T) {
  let cut = 0.3, edge = 0.1;
  const V = new Float32Array(T * T);
  // Brightness is smoothed within the lamp first: the source is compressed in 8-texel blocks, and a
  // hard split would trace them as stair-steps.
  // The split sits at the lamp's median brightness, but no lower than 0.3, so the shadowed parts of a
  // clear lamp stay housing. A smoked lamp is dark all over (the Vanta Pulse's is 0.05 to 0.13), and
  // that floor left it almost all housing, which read as switched off at night. A lamp with no bright
  // part at all is split at its own 60th percentile instead, with an edge to match its spread.
  const v = new Float32Array(T * T), w = new Float32Array(T * T);
  for (let o = 0; o < T * T; o++) if (lamp[o]) { w[o] = 1; v[o] = Math.max(raw[o * 4], raw[o * 4 + 1], raw[o * 4 + 2]) / 255; }
  const bv = boxBlur(v, T, 6), bw = boxBlur(w, T, 6), vs = [];
  for (let o = 0; o < T * T; o++) if (lamp[o]) { V[o] = bv[o] / Math.max(bw[o], 1e-3); if (o % 3 === 0) vs.push(V[o]); }
  if (vs.length) {
    vs.sort((a, b) => a - b);
    const q = (f) => vs[Math.min(vs.length - 1, Math.floor(f * vs.length))];
    cut = Math.max(0.3, q(0.5));
    if (q(0.9) < 0.35) { cut = q(0.6); edge = Math.max(0.02, (q(0.9) - q(0.1)) * 0.3); }
  }
  return { V, cut, edge };
}

export async function processVehicle(cfg) {
  await MeshoptSimplifier.ready;
  await MeshoptEncoder.ready;
  const key = cfg.key ?? 120;
  let { pos, uv, idx, image } = await readSource(cfg.src);
  const nV = pos.length / 3;

  // ---- texture
  const T = cfg.texture ?? 2048;
  const raw = await sharp(image).resize(T, T, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  const texel = (u, v) => { const x = clamp(Math.floor((u - Math.floor(u)) * T), 0, T - 1), y = clamp(Math.floor((v - Math.floor(v)) * T), 0, T - 1); return (y * T + x) * 4; };
  const vcol = new Float32Array(nV * 3);
  for (let i = 0; i < nV; i++) { const o = texel(uv[i * 2], uv[i * 2 + 1]); vcol[i * 3] = raw[o] / 255; vcol[i * 3 + 1] = raw[o + 1] / 255; vcol[i * 3 + 2] = raw[o + 2] / 255; }

  // ---- scale, centre, ground
  // Yaw: generated bodies are not always axis-aligned. Pick the heading with the narrowest
  // footprint (a car is far longer than it is wide), so the long side runs along z.
  {
    const step = Math.max(1, Math.floor(nV / 20000));
    const extent = (a) => { const c = Math.cos(a), sn = Math.sin(a); let lo = Infinity, hi = -Infinity; for (let i = 0; i < nV; i += step) { const x = pos[i * 3] * c + pos[i * 3 + 2] * sn; if (x < lo) lo = x; if (x > hi) hi = x; } return hi - lo; };
    let best = 0, bestW = Infinity;
    for (let d = 0; d < 180; d += 1) { const w = extent(d * Math.PI / 180); if (w < bestW) { bestW = w; best = d; } }
    for (let d = best - 1; d <= best + 1; d += 0.1) { const w = extent(d * Math.PI / 180); if (w < bestW) { bestW = w; best = d; } }
    if (Math.abs(best) > 0.05 && Math.abs(best - 180) > 0.05) {
      const a = best * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
      for (let i = 0; i < nV; i++) { const x = pos[i * 3], z = pos[i * 3 + 2]; pos[i * 3] = x * c + z * sn; pos[i * 3 + 2] = -x * sn + z * c; }
    }
  }
  // The narrowest footprint is thrown off by mirrors and an uneven tail, leaving some bodies a few
  // degrees askew (the game's interior then pokes out through one side). Refine: between the axles
  // and below the mirrors, the middle of the two body sides should run straight down the car.
  let sideMid = null;
  {
    const bb = bounds(pos), zc = (bb.min[2] + bb.max[2]) / 2, len = bb.max[2] - bb.min[2], hgt = bb.max[1] - bb.min[1];
    const fit = () => {
      const S = 24, lo = new Float64Array(S).fill(Infinity), hi = new Float64Array(S).fill(-Infinity);
      for (let i = 0; i < nV; i++) {
        const y = (pos[i * 3 + 1] - bb.min[1]) / hgt, z = (pos[i * 3 + 2] - zc) / len;
        if (y < 0.28 || y > 0.5 || Math.abs(z) > 0.2) continue;
        const k = Math.min(S - 1, Math.floor((z + 0.2) / 0.4 * S));
        lo[k] = Math.min(lo[k], pos[i * 3]); hi[k] = Math.max(hi[k], pos[i * 3]);
      }
      const pts = [];
      for (let k = 0; k < S; k++) if (Number.isFinite(lo[k]) && Number.isFinite(hi[k])) pts.push([zc + ((k + 0.5) / S * 0.4 - 0.2) * len, (lo[k] + hi[k]) / 2]);
      if (pts.length < S / 2) return null;
      // Median of pairwise slopes: a door handle or a dent in one slice does not tilt the line.
      const slopes = [];
      for (let i = 0; i < pts.length; i++) for (let j = i + S / 3; j < pts.length; j++) slopes.push((pts[j][1] - pts[i][1]) / (pts[j][0] - pts[i][0]));
      const slope = median(slopes);
      return { slope, mid: median(pts.map(([z, x]) => x - slope * (z - zc))) };
    };
    const f = fit();
    const a = f ? -Math.atan(f.slope) : 0;
    if (f && Math.abs(a) > 0.002 && Math.abs(a) < 0.12) {
      const c = Math.cos(a), sn = Math.sin(a);
      for (let i = 0; i < nV; i++) { const x = pos[i * 3], z = pos[i * 3 + 2] - zc; pos[i * 3] = x * c + z * sn; pos[i * 3 + 2] = zc - x * sn + z * c; }
      console.log(`  yaw: straightened by ${(a * 180 / Math.PI).toFixed(2)} deg`);
    }
    sideMid = fit()?.mid ?? null;
  }
  let b = bounds(pos);
  const sc = cfg.length / (b.max[2] - b.min[2]);
  // Centre on the body sides, not the bounding box: one mirror can stick out further than the other.
  const cx = sideMid ?? (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  for (let i = 0; i < nV; i++) { pos[i * 3] = (pos[i * 3] - cx) * sc; pos[i * 3 + 1] = (pos[i * 3 + 1] - b.min[1]) * sc; pos[i * 3 + 2] = (pos[i * 3 + 2] - cz) * sc; }
  b = bounds(pos);
  const H = b.max[1], L = cfg.length;

  // ---- which end is the front? Tail lamps are red.
  let flip = cfg.flip;
  if (flip === undefined) {
    let sum = 0, n = 0;
    for (let i = 0; i < nV; i++) { const y = pos[i * 3 + 1]; if (y > 0.25 * H && y < 0.8 * H && isRed(vcol[i * 3], vcol[i * 3 + 1], vcol[i * 3 + 2])) { sum += pos[i * 3 + 2]; n++; } }
    flip = n > 40 && sum / n < 0;
  }
  if (flip) for (let i = 0; i < nV; i++) { pos[i * 3] = -pos[i * 3]; pos[i * 3 + 2] = -pos[i * 3 + 2]; }

  // ---- wheels: axles from the contact patches, radius from the arch
  const paintV = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) paintV[i] = paintness(vcol[i * 3], vcol[i * 3 + 1], vcol[i * 3 + 2], key) > 0.5 ? 1 : 0;
  const axle = (front) => {
    const zs = [];
    for (let i = 0; i < nV; i++) if (pos[i * 3 + 1] < 0.03 && (pos[i * 3 + 2] < 0) === front) zs.push(pos[i * 3 + 2]);
    return median(zs);
  };
  const zF0 = cfg.wheel?.zF ?? axle(true), zR0 = cfg.wheel?.zR ?? axle(false);
  const measure = (zA) => {
    let halfW = 0;
    for (let i = 0; i < nV; i++) if (Math.abs(pos[i * 3 + 2] - zA) < 0.45 && pos[i * 3 + 1] < 0.9) halfW = Math.max(halfW, Math.abs(pos[i * 3]));
    const skin = [];
    for (let i = 0; i < nV; i++) if (paintV[i] && Math.abs(pos[i * 3]) > halfW - 0.12 && Math.abs(pos[i * 3 + 2] - zA) < 0.75 && pos[i * 3 + 1] < 1.1) skin.push(i);
    // Arch height: the lowest paint above the tyre (calipers and sills sit lower than 0.45 m and are ignored).
    const top = [];
    for (const i of skin) if (Math.abs(pos[i * 3 + 2] - zA) < 0.06 && pos[i * 3 + 1] > 0.45) top.push(pos[i * 3 + 1]);
    const yArch = top.length ? pct(top, 0.03) : 0.7;
    // Tyre height: the highest dark, unsaturated surface under the arch.
    let tyreTop = 0;
    for (let i = 0; i < nV; i++) {
      if (Math.abs(pos[i * 3]) < halfW - 0.2 || Math.abs(pos[i * 3 + 2] - zA) > 0.05 || pos[i * 3 + 1] > yArch - 0.01) continue;
      const [, sat, val] = hsv(vcol[i * 3], vcol[i * 3 + 1], vcol[i * 3 + 2]);
      if (val < 0.3 && sat < 0.45) tyreTop = Math.max(tyreTop, pos[i * 3 + 1]);
    }
    const byTyre = tyreTop / 2;
    // The catalogue radius wins: the game fits its own wheels at that size, so the arch must suit it.
    const radius = cfg.wheel?.radius ?? (byTyre > 0.4 * yArch && byTyre < 0.52 * yArch ? byTyre : 0.47 * yArch);
    const bins = Array.from({ length: 12 }, () => Infinity);
    for (const i of skin) {
      const dz = pos[i * 3 + 2] - zA, dy = pos[i * 3 + 1] - radius;
      const a = Math.atan2(dy, dz) * 180 / Math.PI;
      if (a < 20 || a > 160 || Math.hypot(dz, dy) < radius * 0.9) continue;
      const k = Math.min(11, Math.floor((a - 20) / (140 / 12)));
      bins[k] = Math.min(bins[k], Math.hypot(dz, dy));
    }
    const arch = median(bins.filter(Number.isFinite));
    const cut = cfg.wheel?.cut ?? (Number.isFinite(arch) && arch > radius * 1.04 && arch < radius * 1.45 ? arch * 0.985 : radius * 1.12);
    // The modelled tyre may be bigger than the game's wheel: the cut must clear it as well.
    const modelR = byTyre > 0.3 * yArch && byTyre < 0.55 * yArch ? byTyre : radius;
    return { halfW, yArch, radius, cut: Math.max(cut, modelR * 1.05 + Math.abs(modelR - radius)), modelR };
  };
  const mF = measure(zF0), mR = measure(zR0);
  const radius = cfg.wheel?.radius ?? (mF.radius + mR.radius) / 2;
  const tyreW = clamp(radius * 0.74, 0.2, 0.3);
  const wheels = [
    { z: zF0, cut: mF.cut, halfTrack: mF.halfW - tyreW / 2 - 0.012 },
    { z: zR0, cut: mR.cut, halfTrack: mR.halfW - tyreW / 2 - 0.012 },
  ];
  // Cut the modelled wheels out, and pull the rim of each opening onto a clean circle.
  // Everything inside the arch cylinder goes (old tyre, rim, brake), down to the inner wheel-well;
  // the shell's dark back faces then read as the well.
  const inside = (i, w) => Math.abs(pos[i * 3]) > 0.28 && Math.hypot(pos[i * 3 + 2] - w.z, pos[i * 3 + 1] - radius) < w.cut;
  const dark = (i) => paintV[i] === 0 && hsv(vcol[i * 3], vcol[i * 3 + 1], vcol[i * 3 + 2])[2] < 0.35;
  const tag = new Int8Array(nV).fill(-1);
  for (let i = 0; i < nV; i++) for (let k = 0; k < 2; k++) if (inside(i, wheels[k])) tag[i] = k;
  const keep = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], bI = idx[t + 1], c = idx[t + 2];
    if (tag[a] >= 0 && tag[bI] >= 0 && tag[c] >= 0) continue;
    // A triangle reaching into the cut from dark tyre or brake parts goes too, or snapping it would leave shards.
    if ((tag[a] >= 0 || tag[bI] >= 0 || tag[c] >= 0) && ((tag[a] < 0 && dark(a)) || (tag[bI] < 0 && dark(bI)) || (tag[c] < 0 && dark(c)))) continue;
    keep.push(a, bI, c);
  }
  const used = new Uint8Array(nV);
  for (const v of keep) used[v] = 1;
  for (let i = 0; i < nV; i++) {
    if (!used[i] || tag[i] < 0) continue;
    const w = wheels[tag[i]];
    const dz = pos[i * 3 + 2] - w.z, dy = pos[i * 3 + 1] - radius, d = Math.hypot(dz, dy) || 1;
    pos[i * 3 + 2] = w.z + (dz / d) * w.cut; pos[i * 3 + 1] = Math.max(0.02, radius + (dy / d) * w.cut);
  }
  idx = Uint32Array.from(keep);

  // ---- mid-wheelbase to z = 0
  const zMid = (zF0 + zR0) / 2;
  for (let i = 0; i < nV; i++) pos[i * 3 + 2] -= zMid;
  for (const w of wheels) w.z -= zMid;
  b = bounds(pos);

  // ---- texture-space position maps (y and z per texel), for masks that depend on where a texel sits on the car
  const Ymap = new Float32Array(T * T).fill(-1), Zmap = new Float32Array(T * T), Xmap = new Float32Array(T * T);
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    const fx = (i) => { const u = uv[i * 2]; return (u - Math.floor(u)) * T; }, fy = (i) => { const v = uv[i * 2 + 1]; return (v - Math.floor(v)) * T; };
    const x0 = fx(i0), y0 = fy(i0), x1 = fx(i1), y1 = fy(i1), x2 = fx(i2), y2 = fy(i2);
    if (Math.max(x0, x1, x2) - Math.min(x0, x1, x2) > T / 2 || Math.max(y0, y1, y2) - Math.min(y0, y1, y2) > T / 2) continue; // wraps the edge
    const den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(den) < 1e-9) continue;
    const xa = Math.max(0, Math.floor(Math.min(x0, x1, x2) - 0.5)), xb = Math.min(T - 1, Math.ceil(Math.max(x0, x1, x2) + 0.5));
    const ya = Math.max(0, Math.floor(Math.min(y0, y1, y2) - 0.5)), yb = Math.min(T - 1, Math.ceil(Math.max(y0, y1, y2) + 0.5));
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
      const px = x + 0.5, py = y + 0.5;
      const w0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / den, w1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / den, w2 = 1 - w0 - w1;
      if (w0 < -0.35 || w1 < -0.35 || w2 < -0.35) continue; // small overshoot = free edge padding
      const o = y * T + x;
      Ymap[o] = pos[i0 * 3 + 1] * w0 + pos[i1 * 3 + 1] * w1 + pos[i2 * 3 + 1] * w2;
      Zmap[o] = pos[i0 * 3 + 2] * w0 + pos[i1 * 3 + 2] * w1 + pos[i2 * 3 + 2] * w2;
      Xmap[o] = pos[i0 * 3] * w0 + pos[i1 * 3] * w1 + pos[i2 * 3] * w2;
    }
  }

  // ---- masks
  const belt = (cfg.belt ?? 0.6) * H;
  const P = new Float32Array(T * T);
  const lum = [];
  for (let o = 0; o < T * T; o++) {
    const r = raw[o * 4] / 255, g = raw[o * 4 + 1] / 255, bl = raw[o * 4 + 2] / 255;
    P[o] = paintness(r, g, bl, key);
    if (P[o] > 0.9 && Ymap[o] >= 0 && (o & 15) === 0) lum.push(s2l(Math.max(r, g, bl)));
  }
  // Baked studio highlights turn paint white and unsaturated; inside painted areas, bright
  // colourless texels are paint too. (Dark panel gaps stay as they are.)
  const blurP = boxBlur(P, T, 6);
  for (let o = 0; o < T * T; o++) {
    if (P[o] > 0.9 || Ymap[o] < 0) continue;
    const [, sat, val] = hsv(raw[o * 4] / 255, raw[o * 4 + 1] / 255, raw[o * 4 + 2] / 255);
    const hl = smooth(0.42, 0.68, blurP[o]) * smooth(0.36, 0.56, val) * (1 - smooth(0.3, 0.5, sat));
    // Shadowed or grimy patches inside a painted panel: dark, and almost entirely surrounded by paint.
    // (Thin panel gaps survive: they keep their darker shading inside the paint.)
    const dk = smooth(0.62, 0.86, blurP[o]) * (1 - smooth(0.3, 0.45, val));
    if (Math.max(hl, dk) > P[o]) P[o] = Math.max(hl, dk);
  }
  const { lamp, lamps, texels: lampTexels } = findHeadlamps({ raw, P, X: Xmap, Y: Ymap, Z: Zmap, T, H });
  console.log(`  headlamps: ${lamps.length} found (${lamps.map((k) => `x ${k[0]} y ${k[1]}`).join(', ') || 'none'}), ${lampTexels} texels`);
  // The generated lamp is a soft smudge of light and dark. Redraw it as what a lamp is made of: a
  // dark housing behind a clear lens, and a bright reflector (the game renders both glossy, and the
  // reflector as chrome). The split follows the source's own light and dark parts; a lamp that is
  // dark throughout (smoked) stays all housing.
  const { V: lampV, cut: lampCut, edge: lampEdge } = lampTone(lamp, raw, T);
  // Tail lamps: found the same way, in a view from behind (mirror z). Colour alone missed every
  // smoked or dark generated tail lamp, which then never lit, and caught red reflections in the
  // rear glass, which did.
  const negZ = Float32Array.from(Zmap, (z) => -z);
  let { lamp: tailLamp, lamps: tails, texels: tailTexels } = findHeadlamps({ raw, P, X: Xmap, Y: Ymap, Z: negZ, T, H });
  console.log(`  tail lamps: ${tails.length} found (${tails.map((k) => `x ${k[0]} y ${k[1]}`).join(', ') || 'none'}), ${tailTexels} texels`);
  if (!tails.length) {
    // Nothing lamp-shaped at the back: fall back to red texels there.
    tailLamp = new Uint8Array(T * T);
    for (let o = 0; o < T * T; o++) if (Ymap[o] >= 0 && Zmap[o] > 0.3 * L && Ymap[o] > 0.25 * H && Ymap[o] < 0.82 * H && isRed(raw[o * 4] / 255, raw[o * 4 + 1] / 255, raw[o * 4 + 2] / 255)) tailLamp[o] = 1;
  }
  const { V: tailV, cut: tailCut, edge: tailEdge } = lampTone(tailLamp, raw, T);
  const lampBox = cfg.drawLamps ? lampBoxFor({ lamp, X: Xmap, Y: Ymap, Z: Zmap, T }) : null;
  if (lampBox) console.log(`  lamp box: |x| ${lampBox[0]}..${lampBox[1]}, y ${lampBox[2]}..${lampBox[3]}, z ${lampBox[4]}..${lampBox[5]}`);
  if (lampBox) {
    // The drawn lamp is the box (the game adds a sharp bezel just outside it). The soft outline the
    // source gave beyond it becomes body paint, so no blurred dark halo shows around the bezel.
    const [bx0, bx1, by0, by1] = lampBox, m = 0.002, grey = Math.round(l2s(pct(lum, 0.6) || 0.3) * 255);
    for (let o = 0; o < T * T; o++) {
      if (!lamp[o]) continue;
      const ax = Math.abs(Xmap[o]);
      if (ax > bx0 + m && ax < bx1 - m && Ymap[o] > by0 + m && Ymap[o] < by1 - m) continue;
      lamp[o] = 0; P[o] = 1; raw[o * 4] = raw[o * 4 + 1] = raw[o * 4 + 2] = grey;
    }
  }
  // A feathered edge (2 texels), so the outline does not step along the source's blocks either.
  const lampSoft = boxBlur(Float32Array.from(lamp), T, 2);
  const tailSoft = boxBlur(Float32Array.from(tailLamp), T, 2);
  const ref = pct(lum, 0.6) || 0.3;
  const base = Buffer.alloc(T * T * 4), mask = Buffer.alloc(T * T * 3);
  for (let o = 0; o < T * T; o++) {
    let r = raw[o * 4] / 255, g = raw[o * 4 + 1] / 255, bl = raw[o * 4 + 2] / 255;
    const k = Math.min(1, lampSoft[o] * 1.2);
    if (k > 0.01) {
      // Amber and red lens sections (indicators, side markers) keep their colour.
      const [hue, sat, val] = hsv(r, g, bl);
      if (lampBox) {
        r = r * (1 - k) + 0.12 * k; g = g * (1 - k) + 0.12 * k; bl = bl * (1 - k) + 0.12 * k;
      } else if (!(lamp[o] && sat > 0.45 && val > 0.15 && (hue < 50 || hue > 330))) {
        const tone = 0.1 + (lamp[o] ? smooth(lampCut - lampEdge, lampCut + lampEdge, lampV[o]) : 0) * 0.7;
        r = r * (1 - k) + tone * k; g = g * (1 - k) + tone * k; bl = bl * (1 - k) + tone * k;
      }
      P[o] *= 1 - k;
    }
    const kT = Math.min(1, tailSoft[o] * 1.2);
    if (kT > 0.01) {
      // Tail lamps: a dark red housing behind a bright red lens; amber indicator sections stay.
      const [hue, sat, val] = hsv(r, g, bl);
      if (!(tailLamp[o] && sat > 0.45 && val > 0.15 && hue >= 20 && hue < 55)) {
        const t = tailLamp[o] ? smooth(tailCut - tailEdge, tailCut + tailEdge, tailV[o]) : 0;
        const tr = 0.16 + t * 0.66, tg = 0.025 + t * 0.06, tb = 0.025 + t * 0.04;
        r = r * (1 - kT) + tr * kT; g = g * (1 - kT) + tg * kT; bl = bl * (1 - kT) + tb * kT;
      }
      P[o] *= 1 - kT;
    }
    const p = P[o];
    const [, s, v] = hsv(r, g, bl);
    // Neutral shading for the paint: keeps creases and contact darkening, drops the key colour.
    const shade = clamp((s2l(Math.max(r, g, bl)) / ref) ** 0.45, 0.42, 1.12) * 0.86;
    const grey = l2s(shade);
    // Take key-colour spill out of whatever is not paint (edges of lamps, glass, trim).
    if (g > Math.max(r, bl)) g = Math.max(r, bl) + (g - Math.max(r, bl)) * 0.15;
    r = r * (1 - p) + grey * p; g = g * (1 - p) + grey * p; bl = bl * (1 - p) + grey * p;
    base[o * 4] = Math.round(r * 255); base[o * 4 + 1] = Math.round(g * 255); base[o * 4 + 2] = Math.round(bl * 255); base[o * 4 + 3] = Math.round(p * 255);
    const y = Ymap[o], z = Zmap[o];
    if (y < 0) continue;
    const notPaint = 1 - smooth(0.15, 0.5, p);
    const tail = kT;
    const head = k;
    const glass = y > belt && head < 0.5 ? notPaint * (1 - smooth(0.3, 0.5, s)) * (1 - tail) : 0;
    mask[o * 3] = Math.round(tail * 255); mask[o * 3 + 1] = Math.round(head * 255); mask[o * 3 + 2] = Math.round(glass * 255);
  }
  // Pad every UV island outwards so filtering and mip-maps never pull in empty texels.
  dilate(base, 4, Ymap, T, 10);
  dilate(mask, 3, Ymap, T, 10);
  // `exact`: alpha here is the paint mask, not transparency. By default the WebP encoder rewrites the
  // colour of fully transparent pixels in flat 8x8 blocks to save bytes, and every unpainted texel
  // (window seals, trim, sills, grilles) has alpha 0: that showed as torn, blocky frames.
  const baseWebp = await sharp(base, { raw: { width: T, height: T, channels: 4 } }).webp({ quality: 84, alphaQuality: 90, effort: 5, exact: true }).toBuffer();
  const M = Math.min(T, 1024);
  const maskWebp = await sharp(mask, { raw: { width: T, height: T, channels: 3 } }).blur(0.8).resize(M, M).webp({ quality: 86, effort: 5 }).toBuffer();

  // ---- lamp and attachment positions
  const centroid = (test) => {
    const acc = [[0, 0, 0, 0], [0, 0, 0, 0]];
    for (let i = 0; i < nV; i++) {
      if (!used[i]) continue;
      const o = texel(uv[i * 2], uv[i * 2 + 1]) / 4;
      if (!test(o)) continue;
      const a = acc[pos[i * 3] < 0 ? 0 : 1];
      a[0] += pos[i * 3]; a[1] += pos[i * 3 + 1]; a[2] += pos[i * 3 + 2]; a[3]++;
    }
    return acc.map((a, k) => (a[3] > 8 ? [a[0] / a[3], a[1] / a[3], a[2] / a[3]] : null)).map((p, k) => p ?? null);
  };
  const round = (p) => p.map((v) => +v.toFixed(3));
  const head = centroid((o) => mask[o * 3 + 1] > 128).map((p, k) => round(p ?? [(k ? 1 : -1) * b.max[0] * 0.72, H * 0.48, b.min[2] + 0.12]));
  const tail = centroid((o) => mask[o * 3] > 128).map((p, k) => round(p ?? [(k ? 1 : -1) * b.max[0] * 0.7, H * 0.6, b.max[2] - 0.08]));
  let plateZ = -Infinity, deckY = 0, roofY = 0, roofZ = 0, noseZ = Infinity;
  for (let i = 0; i < nV; i++) {
    if (!used[i]) continue;
    const x = Math.abs(pos[i * 3]), y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < 0.12 && y > 0.28 * H && y < 0.5 * H) { plateZ = Math.max(plateZ, z); noseZ = Math.min(noseZ, z); }
    if (x < 0.35 && z > b.max[2] - 0.3 && z < b.max[2] - 0.12) deckY = Math.max(deckY, y);
    if (x < 0.2 && y > roofY && z > -0.22 * L && z < 0.28 * L) { roofY = y; roofZ = z; } // cabin only: wings and roof spoilers sit further back
  }

  // ---- geometry: normals, levels of detail
  const paintAt = new Float32Array(pos.length / 3);
  for (let i = 0; i < pos.length / 3; i++) {
    const u = uv[i * 2], v = uv[i * 2 + 1];
    const x = Math.min(T - 1, Math.floor((u - Math.floor(u)) * T)), y = Math.min(T - 1, Math.floor((v - Math.floor(v)) * T));
    paintAt[i] = P[y * T + x];
  }
  const nrm0 = smoothNormals(pos, idx, cfg.smooth ?? 3, paintAt, cfg.fair ?? 40);
  const full = compact(pos, uv, nrm0, idx);
  const lodTris = cfg.lods ?? [70000, 16000, 3500];
  // Level 0 keeps the texture. Its UV charts stop the simplifier well above the lower targets, so
  // levels 1 and 2 are welded by position and carry colour and masks per vertex instead.
  const lod0 = (() => {
    if (full.idx.length / 3 <= lodTris[0]) return full;
    const [simplified] = MeshoptSimplifier.simplify(full.idx, full.pos, 3, lodTris[0] * 3, 0.004, []);
    return compact(full.pos, full.uv, full.nrm, simplified);
  })();
  const welded = (() => {
    const n = full.pos.length / 3, keyOf = new Map(), uid = new Uint32Array(n);
    let nU = 0;
    for (let i = 0; i < n; i++) {
      const k = `${Math.round(full.pos[i * 3] * 2e4)},${Math.round(full.pos[i * 3 + 1] * 2e4)},${Math.round(full.pos[i * 3 + 2] * 2e4)}`;
      let u = keyOf.get(k);
      if (u === undefined) { u = nU++; keyOf.set(k, u); }
      uid[i] = u;
    }
    const p = new Float32Array(nU * 3), nn = new Float32Array(nU * 3), at = new Float32Array(nU * 7), cnt = new Float32Array(nU);
    for (let i = 0; i < n; i++) {
      const u = uid[i], o = texel(full.uv[i * 2], full.uv[i * 2 + 1]) / 4;
      p.set(full.pos.subarray(i * 3, i * 3 + 3), u * 3); nn.set(full.nrm.subarray(i * 3, i * 3 + 3), u * 3);
      for (let k = 0; k < 4; k++) at[u * 7 + k] += base[o * 4 + k] / 255;
      for (let k = 0; k < 3; k++) at[u * 7 + 4 + k] += mask[o * 3 + k] / 255;
      cnt[u]++;
    }
    for (let u = 0; u < nU; u++) for (let k = 0; k < 7; k++) at[u * 7 + k] /= cnt[u] || 1;
    const ix = [];
    for (let t = 0; t < full.idx.length; t += 3) { const a = uid[full.idx[t]], bb = uid[full.idx[t + 1]], c = uid[full.idx[t + 2]]; if (a !== bb && bb !== c && a !== c) ix.push(a, bb, c); }
    return { pos: p, nrm: nn, at, idx: Uint32Array.from(ix) };
  })();
  const lowLod = (target, err) => {
    let [simplified] = MeshoptSimplifier.simplifyWithAttributes(welded.idx, welded.pos, 3, welded.at, 7, [0.25, 0.25, 0.25, 0.6, 0.4, 0.4, 0.6], null, target * 3, err, ['Prune']);
    // Pruning can drop everything on meshes made of many small islands; fall back to plain simplification.
    if (simplified.length < target * 0.5) [simplified] = MeshoptSimplifier.simplifyWithAttributes(welded.idx, welded.pos, 3, welded.at, 7, [0.25, 0.25, 0.25, 0.6, 0.4, 0.4, 0.6], null, target * 3, err * 4, []);
    const map = new Int32Array(welded.pos.length / 3).fill(-1);
    let n = 0;
    for (const v of simplified) if (map[v] < 0) map[v] = n++;
    const p = new Float32Array(n * 3), nn = new Float32Array(n * 3), col = new Float32Array(n * 4), mk = new Float32Array(n * 4); // VEC4: compressed vertex streams need 4-byte strides
    for (let i = 0; i < map.length; i++) {
      const j = map[i];
      if (j < 0) continue;
      p.set(welded.pos.subarray(i * 3, i * 3 + 3), j * 3); nn.set(welded.nrm.subarray(i * 3, i * 3 + 3), j * 3);
      // Vertex colours are linear in glTF; the texture is sRGB.
      for (let k = 0; k < 3; k++) col[j * 4 + k] = s2l(welded.at[i * 7 + k]);
      col[j * 4 + 3] = welded.at[i * 7 + 3];
      for (let k = 0; k < 3; k++) mk[j * 4 + k] = welded.at[i * 7 + 4 + k];
    }
    return { pos: p, nrm: nn, col, mk, idx: Uint32Array.from(simplified, (v) => map[v]) };
  };
  const lods = [lod0, lowLod(lodTris[1], 0.02), lowLod(lodTris[2], 0.08)];

  // ---- write
  const doc = new Document();
  doc.createExtension(EXTTextureWebP).setRequired(true);
  const buffer = doc.createBuffer();
  const tBase = doc.createTexture('base').setImage(baseWebp).setMimeType('image/webp');
  const tMask = doc.createTexture('mask').setImage(maskWebp).setMimeType('image/webp');
  const mat = doc.createMaterial('body').setBaseColorTexture(tBase).setEmissiveTexture(tMask).setEmissiveFactor([1, 1, 1]).setRoughnessFactor(0.5).setMetallicFactor(0);
  const scene = doc.createScene(cfg.id);
  let cabin = null;
  const matLow = doc.createMaterial('body-low').setRoughnessFactor(0.5).setMetallicFactor(0);
  const matGlass = doc.createMaterial('glass').setBaseColorFactor([0.05, 0.07, 0.08, 0.6]).setAlphaMode('BLEND').setRoughnessFactor(0.05);
  lods.forEach((g, k) => {
    // Glass becomes its own primitive (see-through in the game); the rest is the body.
    const glassAt = (v) => (g.uv ? mask[texel(g.uv[v * 2], g.uv[v * 2 + 1]) / 4 * 3 + 2] / 255 : g.mk[v * 4 + 2]);
    const bodyIdx = [], glassIdx = [];
    for (let t = 0; t < g.idx.length; t += 3) {
      const a = g.idx[t], b2 = g.idx[t + 1], c = g.idx[t + 2];
      const gl = (glassAt(a) + glassAt(b2) + glassAt(c)) / 3;
      (gl > 0.55 ? glassIdx : bodyIdx).push(a, b2, c);
    }
    const attrs = (prim) => {
      prim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(g.pos).setBuffer(buffer))
        .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(g.nrm).setBuffer(buffer));
      if (g.uv) prim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(g.uv).setBuffer(buffer));
      else prim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC4').setArray(g.col).setBuffer(buffer)).setAttribute('_MASK', doc.createAccessor().setType('VEC4').setArray(g.mk).setBuffer(buffer));
      return prim;
    };
    const mesh = doc.createMesh(`lod${k}`);
    mesh.addPrimitive(attrs(doc.createPrimitive()).setIndices(doc.createAccessor().setType('SCALAR').setArray(Uint32Array.from(bodyIdx)).setBuffer(buffer)).setMaterial(g.uv ? mat : matLow));
    if (glassIdx.length) mesh.addPrimitive(attrs(doc.createPrimitive()).setIndices(doc.createAccessor().setType('SCALAR').setArray(Uint32Array.from(glassIdx)).setBuffer(buffer)).setMaterial(matGlass));
    scene.addChild(doc.createNode(`lod${k}`).setMesh(mesh));
  });
  // Cabin extent from the glass: where the interior goes.
  let gz0 = Infinity, gz1 = -Infinity, gy0 = Infinity, gHalf = 0;
  for (let i = 0; i < lod0.pos.length / 3; i++) {
    if (mask[texel(lod0.uv[i * 2], lod0.uv[i * 2 + 1]) / 4 * 3 + 2] < 140) continue;
    const x = lod0.pos[i * 3], y = lod0.pos[i * 3 + 1], z = lod0.pos[i * 3 + 2];
    gz0 = Math.min(gz0, z); gz1 = Math.max(gz1, z); gy0 = Math.min(gy0, y); if (y < belt + 0.1) gHalf = Math.max(gHalf, Math.abs(x));
  }
  cabin = { z0: +gz0.toFixed(3), z1: +gz1.toFixed(3), beltY: +gy0.toFixed(3), halfWidth: +(gHalf || b.max[0] * 0.85).toFixed(3) };
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  mkdirSync(dirname(cfg.out), { recursive: true });
  const glb = await io.writeBinary(doc);
  writeFileSync(cfg.out, glb);

  const meta = {
    id: cfg.id,
    dims: { length: +(b.max[2] - b.min[2]).toFixed(3), width: +(b.max[0] * 2).toFixed(3), height: +H.toFixed(3), front: +b.min[2].toFixed(3), rear: +b.max[2].toFixed(3) },
    wheel: { radius: +radius.toFixed(3), width: +tyreW.toFixed(3), front: { z: +wheels[0].z.toFixed(3), x: +wheels[0].halfTrack.toFixed(3), arch: +wheels[0].cut.toFixed(3) }, rear: { z: +wheels[1].z.toFixed(3), x: +wheels[1].halfTrack.toFixed(3), arch: +wheels[1].cut.toFixed(3) } },
    head, tail, ...(lampBox ? { lampBox } : {}),
    plateRear: round([0, H * 0.4, plateZ]), nose: round([0, H * 0.36, noseZ]),
    deck: round([0, deckY, b.max[2] - 0.2]), roof: round([0, roofY, roofZ]), belt: +belt.toFixed(3), cabin,
    tris: lods.map((g) => g.idx.length / 3), bytes: glb.byteLength, flipped: !!flip,
  };
  writeFileSync(cfg.out.replace(/\.glb$/, '.json'), `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}
