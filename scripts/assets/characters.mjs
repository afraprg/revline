// Builds the pedestrian characters from MakeHuman's CC0 assets: the hm08 base mesh shaped by its
// macro targets (gender, age, ethnicity, muscle, weight, height, proportions), CC0 skins, clothes,
// shoes, hair, eyes, eyebrows and eyelashes fitted with MakeHuman's own .mhclo rules, and its
// `game_engine` skeleton (Unreal-style bone names) with MakeHuman's skin weights. No Blender add-on
// is needed: the formats are small text files and this script applies them directly.
//
//   node scripts/assets/characters.mjs           (needs the cache below; see docs/ASSETS.md)
//
// Inputs (git-ignored cache):
//   .cache/assets/src/makehuman/mpfb2            MPFB2 source tree (base mesh, targets, rigs; CC0 data)
//   .cache/assets/src/makehuman/sys              makehuman_system_assets_cc0.zip, unpacked
// Output: client/assets/characters/<id>.glb + <id>.webp (albedo atlas) + <id>_n.webp (normal atlas),
// and client/assets/manifests/characters.json.
//
// Each GLB holds one skin and three meshes (lod0 full, lod1 ~35 %, lod2 ~10 % without eyes and
// lashes) with one material. COLOR_0 carries material masks for the shader: r roughness,
// g skin, b tintable cloth, a hair. Joints have no rest rotation (only offsets), and each joint's
// `extras.tail` holds the bone's end point, which the game uses to retarget animation at load.

import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import sharp from 'sharp';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { ROOT } from './fetch.mjs';

const MH = join(ROOT, '.cache/assets/src/makehuman');
const DATA = join(MH, 'mpfb2/src/mpfb/data');
const SYS = join(MH, 'sys');
const OUT = join(ROOT, 'client/assets/characters');
const ATLAS = 2048, NATLAS = 1024;

// ---------------------------------------------------------------------------------------------
// The cast. Macro values follow MakeHuman (0..1): age 0.5 = 25 years, 1 = 90 years.
export const CAST = [
  { id: 'm-young-african', stature: 1.8, gender: 1, age: 0.52, muscle: 0.6, weight: 0.5, height: 0.6, race: { african: 1 }, skin: 'young_african_male', eyes: 'brown', brows: 'eyebrow001', lashes: 'eyelashes02', hair: 'short02', clothes: ['male_casualsuit02'], shoes: 'shoes02', walk: 'Walk_Loop' },
  { id: 'f-young-caucasian', stature: 1.67, gender: 0, age: 0.48, muscle: 0.5, weight: 0.45, height: 0.55, race: { caucasian: 1 }, skin: 'young_caucasian_female', eyes: 'blue', brows: 'eyebrow010', lashes: 'eyelashes01', hair: 'ponytail01', clothes: ['female_casualsuit01'], shoes: 'shoes05', walk: 'Walk_Loop' },
  { id: 'm-middle-asian', stature: 1.71, gender: 1, age: 0.66, muscle: 0.5, weight: 0.55, height: 0.45, race: { asian: 1 }, skin: 'middleage_asian_male', eyes: 'brown', brows: 'eyebrow003', lashes: 'eyelashes02', hair: 'short01', clothes: ['male_worksuit01'], shoes: 'shoes03', walk: 'Walk_Formal_Loop' },
  { id: 'f-young-asian', stature: 1.6, gender: 0, age: 0.5, muscle: 0.45, weight: 0.4, height: 0.45, race: { asian: 1 }, skin: 'young_asian_female', eyes: 'brownlight', brows: 'eyebrow011', lashes: 'eyelashes01', hair: 'bob02', clothes: ['female_elegantsuit01'], shoes: 'shoes06', walk: 'Walk_Formal_Loop' },
  { id: 'm-old-caucasian', stature: 1.74, gender: 1, age: 0.86, muscle: 0.4, weight: 0.6, height: 0.45, race: { caucasian: 1 }, skin: 'old_caucasian_male', eyes: 'grey', brows: 'eyebrow005', lashes: 'eyelashes02', hair: 'short04', clothes: ['male_casualsuit05'], shoes: 'shoes01', walk: 'Walk_Loop' },
  { id: 'f-middle-african', stature: 1.66, gender: 0, age: 0.65, muscle: 0.5, weight: 0.62, height: 0.5, race: { african: 1 }, skin: 'middleage_african_female', eyes: 'brown', brows: 'eyebrow009', lashes: 'eyelashes03', hair: 'afro01', clothes: ['female_casualsuit02'], shoes: 'shoes04', walk: 'Walk_Loop' },
  { id: 'm-young-caucasian', stature: 1.84, gender: 1, age: 0.45, muscle: 0.55, weight: 0.42, height: 0.65, race: { caucasian: 1 }, skin: 'young_caucasian_male', eyes: 'bluegreen', brows: 'eyebrow002', lashes: 'eyelashes02', hair: 'short03', clothes: ['male_casualsuit04'], shoes: 'shoes02', walk: 'Walk_Loop' },
  { id: 'f-middle-caucasian', stature: 1.7, gender: 0, age: 0.62, muscle: 0.55, weight: 0.5, height: 0.6, race: { caucasian: 1 }, skin: 'middleage_caucasian_female', eyes: 'green', brows: 'eyebrow006', lashes: 'eyelashes04', hair: 'long01', clothes: ['female_sportsuit01'], shoes: 'shoes05', walk: 'Walk_Loop' },
  { id: 'm-middle-african', stature: 1.77, gender: 1, age: 0.62, muscle: 0.5, weight: 0.68, height: 0.5, race: { african: 1 }, skin: 'middleage_african_male', eyes: 'brown', brows: 'eyebrow004', lashes: 'eyelashes02', hair: 'short02', clothes: ['male_elegantsuit01'], shoes: 'shoes03', walk: 'Walk_Formal_Loop' },
  { id: 'f-old-asian', stature: 1.55, gender: 0, age: 0.84, muscle: 0.4, weight: 0.5, height: 0.35, race: { asian: 1 }, skin: 'old_asian_female', eyes: 'brown', brows: 'eyebrow008', lashes: 'eyelashes01', hair: 'bob01', clothes: ['female_casualsuit01'], shoes: 'shoes06', walk: 'Walk_Loop' },
];

// ---------------------------------------------------------------------------------------------
// Readers

const text = (p) => (p.endsWith('.gz') ? gunzipSync(readFileSync(p)) : readFileSync(p)).toString('utf8');

/** OBJ: positions, uvs and faces (vertex and uv indices, 0-based) with their group. */
function readObj(path) {
  const v = [], vt = [], faces = [];
  let group = '';
  for (const line of text(path).split('\n')) {
    if (line.startsWith('v ')) { const [, x, y, z] = line.trim().split(/\s+/); v.push(+x, +y, +z); }
    else if (line.startsWith('vt ')) { const [, a, b] = line.trim().split(/\s+/); vt.push(+a, +b); }
    else if (line.startsWith('g ')) group = line.slice(2).trim();
    else if (line.startsWith('f ')) {
      const idx = line.trim().split(/\s+/).slice(1).map((s) => s.split('/'));
      faces.push({ v: idx.map((p) => +p[0] - 1), t: idx.map((p) => (p[1] ? +p[1] - 1 : -1)), g: group });
    }
  }
  return { v: Float64Array.from(v), vt: Float64Array.from(vt), faces };
}

/** A .target(.gz) file: sparse vertex offsets. */
function readTarget(path) {
  const out = [];
  for (const line of text(path).split('\n')) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const [i, x, y, z] = s.split(/\s+/);
    out.push(+i, +x, +y, +z);
  }
  return out;
}

/** A .mhclo file: header keys, vertex references and deleted base-mesh vertices. */
function readMhclo(path) {
  const o = { refs: [], del: new Set(), scale: {}, obj: null, material: null, name: '', zDepth: 50 };
  let mode = '';
  for (const raw of text(path).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const w = line.split(/\s+/);
    if (w[0] === 'verts') { mode = 'verts'; continue; }
    if (w[0] === 'delete_verts') { mode = 'del'; continue; }
    if (/^[a-z_]/i.test(w[0])) {
      if (w[0] === 'obj_file') o.obj = w[1];
      else if (w[0] === 'material') o.material = w[1];
      else if (w[0] === 'name') o.name = w[1];
      else if (w[0] === 'z_depth') o.zDepth = +w[1];
      else if (/^[xyz]_scale$/.test(w[0])) o.scale[w[0][0]] = [+w[1], +w[2], +w[3]];
      continue;
    }
    if (mode === 'verts') {
      if (w.length === 1) o.refs.push([+w[0], 0, 0, 1, 0, 0, 0, 0, 0]);
      else o.refs.push([+w[0], +w[1], +w[2], +w[3], +w[4], +w[5], +w[6], +w[7], +w[8]]);
    } else if (mode === 'del') {
      for (let k = 0; k < w.length; k++) {
        if (w[k + 1] === '-') { for (let i = +w[k]; i <= +w[k + 2]; i++) o.del.add(i); k += 2; }
        else o.del.add(+w[k]);
      }
    }
  }
  return o;
}

function readMhmat(path) {
  const o = {};
  for (const raw of text(path).split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf(' ');
    if (i > 0) o[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  return o;
}

// ---------------------------------------------------------------------------------------------
// Macro targets (the same weighting as MakeHuman / MPFB's TargetService)

const MACRO = JSON.parse(text(join(DATA, 'targets/macrodetails/macro.json')));
function components(name, value) {
  const out = [];
  for (const p of MACRO.macrotargets[name].parts) {
    if (value > p.lowest && value < p.highest) {
      const f = (value - p.lowest) / (p.highest - p.lowest);
      if (p.low) out.push([p.low, 1 - f]);
      if (p.high) out.push([p.high, f]);
    }
  }
  return out;
}

function macroStack(m) {
  const c = {};
  for (const k of ['gender', 'age', 'muscle', 'weight', 'proportions', 'height', 'cupsize', 'firmness']) c[k] = components(k, m[k] ?? 0.5);
  const t = [];
  const push = (name, w) => { if (w > 0.01) t.push([name, w]); };
  for (const [race, rw] of Object.entries(m.race)) for (const [a, aw] of c.age) for (const [g, gw] of c.gender) push(`macrodetails/${race}-${g}-${a}`, rw * gw * aw);
  for (const [g, gw] of c.gender) for (const [a, aw] of c.age) for (const [mu, mw] of c.muscle) for (const [we, ww] of c.weight) {
    const base = gw * aw * mw * ww;
    push(`macrodetails/universal-${g}-${a}-${mu}-${we}`, base);
    for (const [h, hw] of c.height) push(`macrodetails/height/${g}-${a}-${mu}-${we}-${h}`, base * hw);
    for (const [p, pw] of c.proportions) push(`macrodetails/proportions/${g}-${a}-${mu}-${we}-${p}`, base * pw);
    if (g === 'female') for (const [cu, cw] of c.cupsize) for (const [fi, fw] of c.firmness) {
      const n = `breast/${g}-${a}-${mu}-${we}-${cu}-${fi}`;
      if (!n.includes('averagecup-averagefirmness') && a !== 'baby') push(n, aw * mw * ww * cw * fw);
    }
  }
  return t;
}

// ---------------------------------------------------------------------------------------------

const BASE = readObj(join(DATA, '3dobjs/base.obj'));
const GROUPS = JSON.parse(text(join(DATA, 'mesh_metadata/basemesh_vertex_groups.json')));
const RIG = JSON.parse(text(join(DATA, 'rigs/standard/rig.game_engine.json')));
const WEIGHTS = JSON.parse(text(join(DATA, 'rigs/standard/weights.game_engine.json'))).weights;
const groupVerts = (name) => { const out = []; for (const [a, b] of GROUPS[name]) for (let i = a; i <= b; i++) out.push(i); return out; };

/** Base-mesh vertex weights: per vertex a list of [bone, weight]. */
const BONES = topo(RIG);
const BONE_INDEX = new Map(BONES.map((b, i) => [b, i]));
const VW = Array.from({ length: BASE.v.length / 3 }, () => []);
for (const [bone, list] of Object.entries(WEIGHTS)) for (const [vi, w] of list) VW[vi].push([BONE_INDEX.get(bone), w]);

function topo(rig) {
  const out = [], seen = new Set();
  const visit = (b) => { if (seen.has(b)) return; const p = rig[b].parent; if (p) visit(p); seen.add(b); out.push(b); };
  Object.keys(rig).sort().forEach(visit);
  return out;
}

function shapeBase(spec) {
  const v = Float64Array.from(BASE.v);
  for (const [name, w] of macroStack(spec)) {
    const p = join(DATA, 'targets', name + '.target.gz');
    if (!existsSync(p)) { console.warn('  missing target', name); continue; }
    const t = readTarget(p);
    for (let k = 0; k < t.length; k += 4) { const i = t[k] * 3; v[i] += t[k + 1] * w; v[i + 1] += t[k + 2] * w; v[i + 2] += t[k + 3] * w; }
  }
  return v;
}

function assetDir(kind, name) {
  if (kind === 'eyes') return join(SYS, 'eyes/low-poly');
  if (kind === 'shoes') return join(SYS, 'clothes', name);
  return join(SYS, kind, name);
}

/** Fits an .mhclo asset to the shaped base mesh: positions, faces, uvs and interpolated weights. */
function fit(kind, name, base) {
  const dir = assetDir(kind, name);
  const clo = readMhclo(join(dir, kind === 'eyes' ? 'low-poly.mhclo' : `${name}.mhclo`));
  const obj = readObj(join(dir, clo.obj));
  const sc = { x: 1, y: 1, z: 1 };
  for (const [ax, [a, b, den]] of Object.entries(clo.scale)) { const o = { x: 0, y: 1, z: 2 }[ax]; sc[ax] = Math.abs(base[a * 3 + o] - base[b * 3 + o]) / den; }
  const n = clo.refs.length;
  if (n !== obj.v.length / 3) console.warn(`  ${kind}/${name}: ${n} refs for ${obj.v.length / 3} vertices`);
  const pos = new Float64Array(n * 3);
  const weights = [];
  clo.refs.forEach(([a, b, c, wa, wb, wc, dx, dy, dz], i) => {
    for (let o = 0; o < 3; o++) pos[i * 3 + o] = wa * base[a * 3 + o] + wb * base[b * 3 + o] + wc * base[c * 3 + o];
    pos[i * 3] += dx * sc.x; pos[i * 3 + 1] += dy * sc.y; pos[i * 3 + 2] += dz * sc.z;
    const acc = new Map();
    for (const [vi, f] of [[a, wa], [b, wb], [c, wc]]) if (f) for (const [bone, w] of VW[vi]) acc.set(bone, (acc.get(bone) ?? 0) + w * f);
    weights.push([...acc]);
  });
  let mat = kind === 'eyes' ? readMhmat(join(SYS, 'eyes/materials', `${name}.mhmat`)) : readMhmat(join(dir, clo.material));
  const matDir = kind === 'eyes' ? join(SYS, 'eyes/materials') : dir;
  return { kind, name, pos, uv: obj.vt, faces: obj.faces, weights, del: clo.del, mat, matDir, zDepth: clo.zDepth };
}

/**
 * Body vertices hidden under clothing that the outfit's own delete list keeps (ankles inside
 * trouser legs, wrists inside cuffs): they poke through once the character moves. A body vertex
 * goes if it lies just inside a garment's surface with garment above and below it, so skin past a
 * hem, a cuff or a collar stays.
 */
function covered(base, bodyGroup, deleted, garments) {
  const pts = [], nrm = [];
  for (const g of garments) {
    const n = g.pos.length / 3, N = new Float64Array(n * 3);
    for (const f of g.faces) {
      const v = f.v;
      for (let k = 1; k + 1 < v.length; k++) {
        const a = v[0] * 3, b = v[k] * 3, c = v[k + 1] * 3;
        const ux = g.pos[b] - g.pos[a], uy = g.pos[b + 1] - g.pos[a + 1], uz = g.pos[b + 2] - g.pos[a + 2];
        const wx = g.pos[c] - g.pos[a], wy = g.pos[c + 1] - g.pos[a + 1], wz = g.pos[c + 2] - g.pos[a + 2];
        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
        for (const i of [v[0], v[k], v[k + 1]]) { N[i * 3] += nx; N[i * 3 + 1] += ny; N[i * 3 + 2] += nz; }
      }
    }
    for (let i = 0; i < n; i++) {
      const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
      if (!l) continue;
      pts.push([g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]]);
      nrm.push([N[i * 3] / l, N[i * 3 + 1] / l, N[i * 3 + 2] / l]);
    }
  }
  // Uniform grid over the garment vertices, 0.5 dm cells.
  const C = 0.5, grid = new Map(), key = (x, y, z) => `${Math.floor(x / C)},${Math.floor(y / C)},${Math.floor(z / C)}`;
  pts.forEach((p, i) => { const k = key(...p); (grid.get(k) ?? grid.set(k, []).get(k)).push(i); });
  const out = [];
  for (const v of bodyGroup) {
    if (deleted.has(v)) continue;
    const x = base[v * 3], y = base[v * 3 + 1], z = base[v * 3 + 2];
    let best = -1, bd = 0.35 * 0.35, above = false, below = false;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      for (const c of grid.get(key(x + i * C, y + j * C, z + k * C)) ?? []) {
        const d = (pts[c][0] - x) ** 2 + (pts[c][1] - y) ** 2 + (pts[c][2] - z) ** 2;
        if (d < bd) { bd = d; best = c; }
        if (d < 0.45 * 0.45) { if (pts[c][1] > y + 0.08) above = true; if (pts[c][1] < y - 0.08) below = true; }
      }
    }
    if (best < 0 || !above || !below) continue;
    const p = pts[best], n = nrm[best];
    if ((x - p[0]) * n[0] + (y - p[1]) * n[1] + (z - p[2]) * n[2] < 0.02) out.push(v);
  }
  return out;
}

/** Per vertex of a triangulated part: whether it belongs to an upper garment (see build()). */
function upperGarment(t, waist) {
  const n = t.P.length / 3;
  // Union-find over triangles, with vertices at the same position joined (UV seams split them).
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  for (let k = 0; k < t.I.length; k += 3) { join(t.I[k], t.I[k + 1]); join(t.I[k], t.I[k + 2]); }
  const at = new Map();
  for (let v = 0; v < n; v++) { const key = `${t.P[v * 3].toFixed(4)},${t.P[v * 3 + 1].toFixed(4)},${t.P[v * 3 + 2].toFixed(4)}`; const o = at.get(key); if (o === undefined) at.set(key, v); else join(v, o); }
  const lo = new Map(), hi = new Map();
  for (let v = 0; v < n; v++) { const r = find(v), y = t.P[v * 3 + 1]; lo.set(r, Math.min(lo.get(r) ?? Infinity, y)); hi.set(r, Math.max(hi.get(r) ?? -Infinity, y)); }
  const out = new Uint8Array(n);
  for (let v = 0; v < n; v++) {
    const r = find(v), a = lo.get(r), b = hi.get(r);
    // Decimetres: a top may hang 2.5 dm below the waist, trousers may rise 1.5 dm above it.
    out[v] = a > waist - 2.5 ? 1 : b < waist + 1.5 ? 0 : t.P[v * 3 + 1] > waist ? 1 : 0;
  }
  return out;
}

// Material masks per part: roughness, skin, cloth (tintable), hair.
const MASKS = { body: [0.55, 1, 0, 0], clothes: [0.82, 0, 1, 0], shoes: [0.45, 0, 0, 0], hair: [0.6, 0, 0, 1], eyes: [0.08, 0, 0, 0], eyebrows: [0.8, 0, 0, 1], eyelashes: [0.8, 0, 0, 1] };
const TEXSIZE = { body: 1024, clothes: 1024, hair: 512, shoes: 256, eyes: 128, eyebrows: 128, eyelashes: 128 };

/** Packs square regions into the atlas, biggest first (shelf packing). */
function pack(parts) {
  const order = [...parts].sort((a, b) => TEXSIZE[b.kind] - TEXSIZE[a.kind]);
  let x = 0, y = 0, shelf = 0;
  for (const p of order) {
    let s = TEXSIZE[p.kind];
    if (p.kind === 'clothes' && parts.filter((q) => q.kind === 'clothes').length > 1) s = 512;
    if (x + s > ATLAS) { x = 0; y += shelf; shelf = 0; }
    p.rect = { x, y, s };
    x += s; shelf = Math.max(shelf, s);
  }
  if (y + shelf > ATLAS) throw new Error('atlas overflow');
  // Only as tall as the packed rows (usually 2048 x 1536).
  const H = Math.ceil((y + shelf) / 256) * 256;
  for (const p of parts) p.rect.H = H;
  return H;
}

async function atlasImages(parts, H) {
  const albedo = [], normal = [];
  const NS = NATLAS / ATLAS;
  for (const p of parts) {
    const { x, y, s } = p.rect;
    const tex = p.mat.diffuseTexture ? join(p.matDir, p.mat.diffuseTexture) : null;
    let img = tex && existsSync(tex) ? sharp(tex).ensureAlpha().resize(s, s, { fit: 'fill' }) : sharp({ create: { width: s, height: s, channels: 4, background: { r: 200, g: 200, b: 200, alpha: 1 } } });
    const ao = p.mat.aomapTexture ? join(p.matDir, p.mat.aomapTexture) : null;
    if (ao && existsSync(ao)) {
      // Bake half of the ambient-occlusion map into the albedo: folds and seams stay readable
      // without a separate AO texture per crowd member.
      const aoBuf = await sharp(ao).greyscale().resize(s, s, { fit: 'fill' }).linear(0.5, 128).toColourspace('srgb').ensureAlpha(1).png().toBuffer();
      img = sharp(await img.png().toBuffer()).composite([{ input: aoBuf, blend: 'multiply' }]);
    }
    albedo.push({ input: await img.png().toBuffer(), left: x, top: y });
    const nrm = p.mat.normalmapTexture ? join(p.matDir, p.mat.normalmapTexture) : null;
    const ns = Math.max(8, Math.round(s * NS));
    const nimg = nrm && existsSync(nrm) ? sharp(nrm).removeAlpha().resize(ns, ns, { fit: 'fill' }) : sharp({ create: { width: ns, height: ns, channels: 3, background: { r: 128, g: 128, b: 255 } } });
    normal.push({ input: await nimg.png().toBuffer(), left: Math.round(x * NS), top: Math.round(y * NS) });
  }
  const a = await sharp({ create: { width: ATLAS, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(albedo).webp({ quality: 86, alphaQuality: 90, effort: 5 }).toBuffer();
  const n = await sharp({ create: { width: NATLAS, height: Math.round(H * NATLAS / ATLAS), channels: 3, background: { r: 128, g: 128, b: 255 } } }).composite(normal).webp({ quality: 90, effort: 5 }).toBuffer();
  return { albedo: a, normal: n };
}

/** Unrolls a part's faces into triangles with per-corner uv, remapped into its atlas region. */
function triangulate(part, keep) {
  const { pos, uv, faces, weights, rect } = part;
  const key = new Map();
  const P = [], UV = [], W = [], ORIG = [], I = [];
  const pad = 3 / ATLAS;
  const padV = 3 / rect.H;
  const u0 = rect.x / ATLAS + pad, v0 = rect.y / rect.H + padV, us = rect.s / ATLAS - 2 * pad, vs = rect.s / rect.H - 2 * padV;
  for (const f of faces) {
    if (keep && !keep(f)) continue;
    const corners = f.v.map((vi, k) => {
      const ti = f.t[k];
      const id = vi + ':' + ti;
      let n = key.get(id);
      if (n === undefined) {
        n = P.length / 3;
        key.set(id, n);
        P.push(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]);
        const u = ti >= 0 ? uv[ti * 2] : 0, v = ti >= 0 ? uv[ti * 2 + 1] : 0;
        const fu = u - Math.floor(u), fv = v - Math.floor(v);
        UV.push(u0 + (u === 1 ? 1 : fu) * us, v0 + (1 - (v === 1 ? 1 : fv)) * vs);
        W.push(weights[vi]);
        ORIG.push(vi);
      }
      return n;
    });
    for (let k = 1; k + 1 < corners.length; k++) I.push(corners[0], corners[k], corners[k + 1]);
  }
  return { P, UV, W, ORIG, I };
}

/** Smooth normals that ignore uv seams (accumulated per original vertex). */
function normals(t) {
  const acc = new Map();
  for (let k = 0; k < t.I.length; k += 3) {
    const [a, b, c] = [t.I[k], t.I[k + 1], t.I[k + 2]];
    const ax = t.P[a * 3], ay = t.P[a * 3 + 1], az = t.P[a * 3 + 2];
    const e1 = [t.P[b * 3] - ax, t.P[b * 3 + 1] - ay, t.P[b * 3 + 2] - az];
    const e2 = [t.P[c * 3] - ax, t.P[c * 3 + 1] - ay, t.P[c * 3 + 2] - az];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, c]) { const o = t.ORIG[v]; const s = acc.get(o) ?? [0, 0, 0]; s[0] += n[0]; s[1] += n[1]; s[2] += n[2]; acc.set(o, s); }
  }
  const N = [];
  for (let v = 0; v < t.P.length / 3; v++) { const s = acc.get(t.ORIG[v]) ?? [0, 1, 0]; const l = Math.hypot(...s) || 1; N.push(s[0] / l, s[1] / l, s[2] / l); }
  return N;
}

function top4(list) {
  const s = [...list].filter(([, w]) => w > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = s.reduce((a, [, w]) => a + w, 0) || 1;
  const j = [0, 0, 0, 0], w = [0, 0, 0, 0];
  s.forEach(([b, x], i) => { j[i] = b; w[i] = x / sum; });
  if (!s.length) { j[0] = BONE_INDEX.get('pelvis'); w[0] = 1; }
  // Quantised weights must still sum to 1.
  const q = w.map((x) => Math.round(x * 255));
  q[0] += 255 - q.reduce((a, b) => a + b, 0);
  return { j, w: q };
}

/** Builds one character: merged mesh, skeleton, atlas. */
async function build(spec) {
  const base = shapeBase(spec);
  const parts = [];
  const wear = [
    ['eyes', spec.eyes], ['eyebrows', spec.brows], ['eyelashes', spec.lashes], ['hair', spec.hair],
    ...spec.clothes.map((c) => ['clothes', c]), ['shoes', spec.shoes],
  ];
  const fitted = wear.map(([k, n]) => fit(k, n, base));
  const deleted = new Set();
  for (const f of fitted) if (f.kind === 'clothes' || f.kind === 'shoes') for (const d of f.del) deleted.add(d);
  const bodyGroup = new Set(groupVerts('body'));
  for (const v of covered(base, bodyGroup, deleted, fitted.filter((f) => f.kind === 'clothes' || f.kind === 'shoes'))) deleted.add(v);
  const skin = readMhmat(join(SYS, 'skins', spec.skin, `${spec.skin}.mhmat`));
  parts.push({ kind: 'body', name: spec.skin, pos: base, uv: BASE.vt, faces: BASE.faces.filter((f) => f.g === 'body' && f.v.every((v) => bodyGroup.has(v) && !deleted.has(v))), weights: VW, mat: skin, matDir: join(SYS, 'skins', spec.skin) });
  parts.push(...fitted);
  const H = pack(parts);

  // Joints from the rig's joint cubes (mean of each cube's vertices on the shaped mesh).
  const cube = (name) => { const vs = groupVerts(name); const p = [0, 0, 0]; for (const v of vs) for (let o = 0; o < 3; o++) p[o] += base[v * 3 + o] / vs.length; return p; };
  const endOf = (e) => (e.strategy === 'CUBE' ? cube(e.cube_name) : e.strategy === 'MEAN' ? e.vertex_indices.reduce((p, v) => p.map((x, o) => x + base[v * 3 + o] / e.vertex_indices.length), [0, 0, 0]) : [base[e.vertex_index * 3], base[e.vertex_index * 3 + 1], base[e.vertex_index * 3 + 2]]);
  const joints = BONES.map((b) => ({ name: b, parent: RIG[b].parent || null, head: endOf(RIG[b].head), tail: endOf(RIG[b].tail) }));

  // Merge the parts; MakeHuman units are decimetres, y up, facing +z.
  const tris = parts.map((p) => ({ p, t: triangulate(p) }));
  let minY = Infinity, bodyTop = -Infinity;
  for (const { t } of tris) for (let k = 1; k < t.P.length; k += 3) minY = Math.min(minY, t.P[k]);
  for (const { p, t } of tris) if (p.kind === 'body') for (let k = 1; k < t.P.length; k += 3) bodyTop = Math.max(bodyTop, t.P[k]);
  // Scale uniformly to the cast member's stature (crown of the head, shoes on).
  const S = spec.stature / (bodyTop - minY);
  const lift = -minY * S;
  // Tops and bottoms: each connected piece of an outfit goes by where it sits relative to the
  // waist; a piece that spans it (a dress, a one-piece suit) is split by height.
  const waist = joints.find((j) => j.name === 'pelvis').head[1] + 0.6;
  const garment = new Map();
  for (const { p, t } of tris) if (p.kind === 'clothes') garment.set(t, upperGarment(t, waist));
  const meshes = [];
  for (const lod of [0, 1, 2]) {
    const P = [], N = [], UV = [], J = [], W = [], C = [], I = [];
    for (const { p, t } of tris) {
      if (lod === 2 && (p.kind === 'eyes' || p.kind === 'eyelashes' || p.kind === 'eyebrows')) continue;
      if (lod === 1 && p.kind === 'eyelashes') continue;
      const off = P.length / 3;
      const nrm = normals(t);
      for (let v = 0; v < t.P.length / 3; v++) {
        P.push(t.P[v * 3] * S, t.P[v * 3 + 1] * S + lift, t.P[v * 3 + 2] * S);
        N.push(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]);
        UV.push(t.UV[v * 2], t.UV[v * 2 + 1]);
        const q = top4(t.W[v]); J.push(...q.j); W.push(...q.w);
        const m = MASKS[p.kind];
        // Cloth: b = 1 above the waist (tops), 0.5 below (trousers, skirts); the game recolours them apart.
        const cloth = p.kind === 'clothes' ? (garment.get(t)[v] ? 1 : 0.5) : m[2];
        C.push(Math.round(m[0] * 255), Math.round(m[1] * 255), Math.round(cloth * 255), Math.round(m[3] * 255));
      }
      for (const i of t.I) I.push(i + off);
    }
    let idx = Uint32Array.from(I);
    const pos = Float32Array.from(P);
    if (lod > 0) {
      await MeshoptSimplifier.ready;
      const target = Math.floor(idx.length * (lod === 1 ? 0.35 : 0.1) / 3) * 3;
      const attrs = new Float32Array((P.length / 3) * 5);
      for (let v = 0; v < P.length / 3; v++) { attrs.set(N.slice(v * 3, v * 3 + 3), v * 5); attrs[v * 5 + 3] = UV[v * 2]; attrs[v * 5 + 4] = UV[v * 2 + 1]; }
      const [res] = MeshoptSimplifier.simplifyWithAttributes(idx, pos, 3, attrs, 5, [0.5, 0.5, 0.5, 2, 2], null, target, lod === 1 ? 0.01 : 0.04, []);
      idx = res;
    }
    if (lod > 0) {
      // Drop the vertices the simplified mesh no longer uses.
      const map = new Int32Array(P.length / 3).fill(-1);
      let n = 0;
      for (const i of idx) if (map[i] < 0) map[i] = n++;
      const pick = (arr, k) => { const out = new arr.constructor(n * k); for (let v = 0; v < map.length; v++) if (map[v] >= 0) for (let o = 0; o < k; o++) out[map[v] * k + o] = arr[v * k + o]; return out; };
      const out = { lod, P: pick(pos, 3), N: pick(Float32Array.from(N), 3), UV: pick(Float32Array.from(UV), 2), J: pick(Uint8Array.from(J), 4), W: pick(Uint8Array.from(W), 4), C: pick(Uint8Array.from(C), 4), I: idx.map((i) => map[i]) };
      meshes.push(out);
      continue;
    }
    meshes.push({ lod, P: pos, N: Float32Array.from(N), UV: Float32Array.from(UV), J: Uint8Array.from(J), W: Uint8Array.from(W), C: Uint8Array.from(C), I: idx });
  }
  for (const j of joints) { j.head = [j.head[0] * S, j.head[1] * S + lift, j.head[2] * S]; j.tail = [j.tail[0] * S, j.tail[1] * S + lift, j.tail[2] * S]; }
  const img = await atlasImages(parts, H);
  return { meshes, joints, img, height: Math.max(...tris.flatMap(({ t }) => t.P.filter((_, i) => i % 3 === 1))) * S + lift };
}

async function writeGlb(spec, r) {
  const doc = new Document();
  const buf = doc.createBuffer();
  // Meshopt compression without quantisation: positions stay in metres, which the GPU crowd's own
  // skinning (bone texture with inverse binds of the rest pose) relies on.
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.FILTER });
  const scene = doc.createScene(spec.id);
  const nodes = new Map();
  for (const j of r.joints) {
    const parent = j.parent ? r.joints.find((q) => q.name === j.parent) : null;
    const t = parent ? j.head.map((x, o) => x - parent.head[o]) : j.head;
    const n = doc.createNode(j.name).setTranslation(t).setExtras({ tail: j.tail.map((x) => +x.toFixed(5)), head: j.head.map((x) => +x.toFixed(5)) });
    nodes.set(j.name, n);
    if (parent) nodes.get(parent.name).addChild(n); else scene.addChild(n);
  }
  const ibm = new Float32Array(r.joints.length * 16);
  r.joints.forEach((j, i) => { ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -j.head[0], -j.head[1], -j.head[2], 1], i * 16); });
  const skin = doc.createSkin('skin').setInverseBindMatrices(doc.createAccessor().setType('MAT4').setArray(ibm).setBuffer(buf)).setSkeleton(nodes.get(r.joints[0].name));
  for (const j of r.joints) skin.addJoint(nodes.get(j.name));
  // The atlases ship as separate WebP files and are bound by the game (see manifests/characters.json).
  const mat = doc.createMaterial('character').setRoughnessFactor(1).setMetallicFactor(0).setAlphaMode('MASK').setAlphaCutoff(0.5).setDoubleSided(true);
  for (const m of r.meshes) {
    const acc = (type, arr, norm = false) => doc.createAccessor().setType(type).setArray(arr).setNormalized(norm).setBuffer(buf);
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', acc('VEC3', m.P))
      .setAttribute('NORMAL', acc('VEC3', m.N))
      .setAttribute('TEXCOORD_0', acc('VEC2', m.UV))
      .setAttribute('JOINTS_0', acc('VEC4', m.J))
      .setAttribute('WEIGHTS_0', acc('VEC4', m.W, true))
      .setAttribute('COLOR_0', acc('VEC4', m.C, true))
      .setIndices(acc('SCALAR', m.I.length / 3 < 65535 && m.P.length / 3 < 65535 ? Uint16Array.from(m.I) : m.I))
      .setMaterial(mat);
    const mesh = doc.createMesh(`lod${m.lod}`).addPrimitive(prim);
    scene.addChild(doc.createNode(`lod${m.lod}`).setMesh(mesh).setSkin(skin));
  }
  await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions([EXTMeshoptCompression]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const glb = await io.writeBinary(doc);
  writeFileSync(join(OUT, `${spec.id}.glb`), glb);
  writeFileSync(join(OUT, `${spec.id}.webp`), r.img.albedo);
  writeFileSync(join(OUT, `${spec.id}_n.webp`), r.img.normal);
  return glb.length;
}

async function main() {
  if (!existsSync(join(DATA, '3dobjs/base.obj')) || !existsSync(join(SYS, 'skins'))) {
    console.error('Missing MakeHuman sources. See docs/ASSETS.md, "Pedestrians".');
    process.exit(1);
  }
  mkdirSync(OUT, { recursive: true });
  const only = process.argv.slice(2);
  const manifest = { note: 'Written by scripts/assets/characters.mjs. MakeHuman CC0 assets (see docs/ASSETS.md).', bones: BONES, characters: {} };
  const manifestPath = join(ROOT, 'client/assets/manifests/characters.json');
  if (only.length && existsSync(manifestPath)) Object.assign(manifest.characters, JSON.parse(readFileSync(manifestPath, 'utf8')).characters);
  for (const spec of CAST) {
    if (only.length && !only.includes(spec.id)) continue;
    const t0 = Date.now();
    const r = await build(spec);
    const bytes = await writeGlb(spec, r);
    const tris = r.meshes.map((m) => m.I.length / 3);
    manifest.characters[spec.id] = {
      url: `/characters/${spec.id}.glb`, albedo: `/characters/${spec.id}.webp`, normal: `/characters/${spec.id}_n.webp`,
      gender: spec.gender > 0.5 ? 'male' : 'female', age: Math.round(spec.age < 0.5 ? 1 + spec.age / 0.5 * 24 : 25 + (spec.age - 0.5) / 0.5 * 65),
      height: +r.height.toFixed(3), tris, walk: spec.walk,
      bytes: bytes + statSync(join(OUT, `${spec.id}.webp`)).size + statSync(join(OUT, `${spec.id}_n.webp`)).size,
      parts: { skin: spec.skin, hair: spec.hair, clothes: spec.clothes, shoes: spec.shoes, eyes: spec.eyes, eyebrows: spec.brows, eyelashes: spec.lashes },
      source: { kind: 'licensed', url: 'https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html', licence: 'CC0-1.0', author: 'MakeHuman team (Data Collection AB, Joel Palmius, Jonas Hauquier)', modified: 'shaped with MakeHuman macro targets, clothes fitted, atlased, simplified LODs, recompressed' },
    };
    console.log(`${spec.id}: ${tris.join('/')} tris, ${(manifest.characters[spec.id].bytes / 1024).toFixed(0)} KB, ${r.height.toFixed(2)} m, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
}

main().catch((e) => { console.error(e); process.exit(1); });
