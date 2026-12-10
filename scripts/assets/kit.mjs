// Prepares a modular building kit (Poly Haven "Modular Urban Apartments Facade", CC0) for the game:
// every part is moved to its own origin (the source lays them out side by side), simplified to a
// few millimetres of error (the flat wall panels are tessellated for displacement and lose almost
// all of their triangles), and written as one meshopt-compressed GLB with WebP textures:
// client/assets/kits/<out>.glb, plus a JSON list of parts with their bounds.
//
//   node scripts/assets/kit.mjs
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, simplifyPrimitive, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');
const KITS = [
  {
    id: 'urban-facade',
    src: '.cache/assets/src/polyhaven/models/modular_urban_apartments_facade-1k/modular_urban_apartments_facade.gltf',
    source: { kind: 'licensed', url: 'https://polyhaven.com/a/modular_urban_apartments_facade', licence: 'CC0-1.0', attribution: 'Modular Urban Apartments Facade, Poly Haven (CC0). Simplified and recompressed.' },
    error: 0.0015,
    coarse: 0.005,
  },
];

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
mkdirSync(join(ROOT, 'client/assets/kits'), { recursive: true });

for (const kit of KITS) {
  const doc = await io.read(join(ROOT, kit.src));
  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  let before = 0, after = 0;
  const parts = {};
  await doc.transform(weld({ tolerance: 0.0001 }));
  for (const n of root.listNodes()) {
    const mesh = n.getMesh();
    if (!mesh) continue;
    // Each part keeps rotation and scale but loses the layout offset.
    n.setTranslation([0, 0, 0]);
    if (n.getParentNode()) { n.getParentNode().removeChild(n); scene.addChild(n); }
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let tris = 0;
    for (const p of mesh.listPrimitives()) {
      before += (p.getIndices()?.getCount() ?? 0) / 3;
      // Window and door joinery and the parapet carry millimetre bevels nobody sees from a car: coarser.
      const coarse = /^(window|door|crown)/.test(n.getName());
      simplifyPrimitive(p, { simplifier: MeshoptSimplifier, ratio: 0, error: coarse ? kit.coarse : kit.error, lockBorder: !coarse });
      const c = (p.getIndices()?.getCount() ?? 0) / 3;
      after += c;
      tris += c;
      const a = p.getAttribute('POSITION'), v = [0, 0, 0];
      for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], v[k]); max[k] = Math.max(max[k], v[k]); } }
    }
    parts[n.getName()] = { tris, min: min.map((x) => +x.toFixed(3)), max: max.map((x) => +x.toFixed(3)), materials: mesh.listPrimitives().map((p) => p.getMaterial()?.getName()) };
  }
  await doc.transform(
    dedup(), prune({ keepLeaves: true }),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 85 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  const out = join(ROOT, `client/assets/kits/${kit.id}.glb`);
  await io.write(out, doc);
  const meta = { id: kit.id, url: `/kits/${kit.id}.glb`, source: kit.source, bytes: statSync(out).size, tris: { before, after }, parts };
  writeFileSync(join(ROOT, `client/assets/kits/${kit.id}.json`), `${JSON.stringify(meta, null, 1)}\n`);
  console.log(`  ${kit.id}: ${Object.keys(parts).length} parts, ${before} -> ${after} triangles, ${(meta.bytes / 1024).toFixed(0)} KB`);
}
