// Street furniture from Poly Haven (CC0): each model is flattened, joined per material, simplified
// to a triangle budget a prop seen from a car needs, centred on its footprint and grounded, then
// written with WebP textures and meshopt compression to client/assets/props/<id>.glb. The list,
// with bounds, sizes and licences, goes to client/assets/manifests/props.json.
//
//   node scripts/assets/props.mjs
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, flatten, join as joinPrims, meshopt, prune, simplifyPrimitive, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { polyHavenInfo, polyHavenModel, ROOT } from './fetch.mjs';

/** Game prop kind -> Poly Haven model and triangle budget. */
const PROPS = [
  // The sources hold variants side by side (clean and aged); `keep` picks one assembly.
  { kind: 'hydrant', id: 'fire_hydrant', tris: 2400, keep: /^fire_hydrant(_cap_0\d|_chain)?$/ },
  { kind: 'bin', id: 'metal_trash_can', tris: 1200, keep: /^metal_trash_can(_handle_(left|right))?$/ },
  { kind: 'utility', id: 'utility_box_02', tris: 1600 },
  // Garage equipment (the garage preview loads the 'garage' group only).
  { kind: 'welder', id: 'portable_welding_cart', tris: 3000, group: 'garage' },
  { kind: 'generator', id: 'portable_generator', tris: 2600, group: 'garage' },
  { kind: 'toolbox', id: 'metal_toolbox', tris: 1600, group: 'garage' },
  { kind: 'crate', id: 'plastic_crate_03', tris: 1400, group: 'garage' },
  { kind: 'box', id: 'cardboard_box_01', tris: 900, group: 'garage' },
  { kind: 'barrel', id: 'barrel_03', tris: 1500, group: 'garage' },
];

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const outDir = join(ROOT, 'client/assets/props');
mkdirSync(outDir, { recursive: true });
const manifest = { note: 'Written by scripts/assets/props.mjs. Street furniture (Poly Haven, CC0).', props: {} };

for (const p of PROPS) {
  const src = await polyHavenModel(p.id, '1k');
  const info = await polyHavenInfo(p.id);
  const doc = await io.read(src);
  const root = doc.getRoot();
  if (p.keep) for (const n of root.listNodes()) if (n.getMesh() && !p.keep.test(n.getName())) n.dispose();
  await doc.transform(prune(), flatten(), joinPrims({ keepNamed: false }), weld({ tolerance: 0.0001 }));
  // Bake node transforms into the vertices so the prop sits at a plain origin.
  const prims = [];
  for (const n of root.listNodes()) {
    const mesh = n.getMesh();
    if (!mesh) continue;
    const m = n.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const a = prim.getAttribute('POSITION'), N = prim.getAttribute('NORMAL'), v = [0, 0, 0];
      for (let i = 0; i < a.getCount(); i++) {
        a.getElement(i, v);
        a.setElement(i, [m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12], m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13], m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]]);
        if (N) {
          N.getElement(i, v);
          const x = m[0] * v[0] + m[4] * v[1] + m[8] * v[2], y = m[1] * v[0] + m[5] * v[1] + m[9] * v[2], z = m[2] * v[0] + m[6] * v[1] + m[10] * v[2];
          const l = Math.hypot(x, y, z) || 1;
          N.setElement(i, [x / l, y / l, z / l]);
        }
      }
      prims.push(prim);
    }
    n.setMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  const count = () => prims.reduce((s, q) => s + (q.getIndices()?.getCount() ?? 0) / 3, 0);
  const before = count();
  for (const prim of prims) simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio: Math.min(1, p.tris / before), error: 0.05 });
  const after = count();
  // Centre the footprint on the origin and stand it on y = 0.
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], v = [0, 0, 0];
  for (const prim of prims) { const a = prim.getAttribute('POSITION'); for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], v[k]); max[k] = Math.max(max[k], v[k]); } } }
  const off = [-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2];
  for (const prim of prims) { const a = prim.getAttribute('POSITION'); for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); a.setElement(i, [v[0] + off[0], v[1] + off[1], v[2] + off[2]]); } }
  await doc.transform(
    dedup(), prune(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [512, 512], quality: 82 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  const out = join(outDir, `${p.kind}.glb`);
  await io.write(out, doc);
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]].map((x) => +x.toFixed(3));
  manifest.props[p.kind] = {
    url: `/props/${p.kind}.glb`, group: p.group ?? 'street', size, tris: Math.round(after), bytes: statSync(out).size,
    source: { kind: 'licensed', url: `https://polyhaven.com/a/${p.id}`, licence: 'CC0-1.0', author: Object.keys(info.authors ?? {}).join(', '), name: info.name, modified: 'simplified, recentred, recompressed' },
  };
  console.log(`  ${p.kind.padEnd(8)} ${p.id.padEnd(24)} ${before} -> ${Math.round(after)} tris  size ${size.join(' x ')} m  ${(statSync(out).size / 1024).toFixed(0)} KB`);
}
writeFileSync(join(ROOT, 'client/assets/manifests/props.json'), `${JSON.stringify(manifest, null, 2)}\n`);
