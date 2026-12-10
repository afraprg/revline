// Prepares production assets for the game from cached sources (.cache/assets/src):
//   vehicles  generated or licensed car bodies -> client/assets/vehicles/<id>.glb (generated ones also
//             write <id>.json beside it, a copy of their manifest entry)
// and writes client/assets/manifests/vehicles.json, which the game reads at start-up, with each
// asset's source, licence and attribution. Free and offline: paid generation happens only in
// generate.mjs, downloads only in fetch.mjs and fetch-vehicles.mjs.
//
//   npx tsx scripts/assets/import.ts [--only id,id]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { VEHICLES } from '../../shared/vehicle-catalog/vehicles';
// @ts-expect-error plain ES module without types
import { processVehicle } from './vehicle.mjs';
// @ts-expect-error plain ES module without types
import { processSceneVehicle } from './scene-vehicle.mjs';
// @ts-expect-error plain ES module without types
import { VEHICLE_SOURCES } from './sources.mjs';

const ROOT = join(import.meta.dirname, '../..');
const OUT = join(ROOT, 'client/assets/vehicles');
const MANIFEST = join(ROOT, 'client/assets/manifests/vehicles.json');
const LEDGER = join(ROOT, 'client/assets/manifests/generated.json');
const args = process.argv.slice(2);
const only = (args[args.indexOf('--only') + 1] ?? '').split(',').filter((s) => args.includes('--only') && s);

interface Source { vehicle: string; src: string; kind: 'generated' | 'licensed'; reference?: string; licence?: string; attribution?: string; url?: string; wheel?: object; flip?: boolean; belt?: number; drawLamps?: boolean; scene?: Record<string, unknown> }

const ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) : { assets: {} };
const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : { version: 1, vehicles: {} };
manifest.note = 'Written by scripts/assets/import.ts. Optional: a car not listed here keeps its procedural body.';
mkdirSync(OUT, { recursive: true });

for (const s of VEHICLE_SOURCES as Source[]) {
  if (only.length && !only.includes(s.vehicle)) continue;
  const def = VEHICLES.find((v) => v.id === s.vehicle);
  if (!def) throw new Error(`unknown vehicle ${s.vehicle}`);
  const src = join(ROOT, '.cache/assets/src', s.src);
  if (!existsSync(src)) { console.log(`  ${s.vehicle}: source ${s.src} not in the cache, skipped`); continue; }
  const t = Date.now();
  const out = join(OUT, `${s.vehicle}.glb`);
  const meta = s.scene
    ? await processSceneVehicle({ ...s.scene, src, out, length: def.length, width: def.width + 0.06 })
    : await processVehicle({ id: s.vehicle, src, out, length: def.length, wheel: { radius: def.wheelRadius, ...(s.wheel ?? {}) }, flip: s.flip, belt: s.belt, drawLamps: s.drawLamps });
  const gen = s.kind === 'generated' ? ledger.assets[s.src.replace(/^generated3d\//, '').replace(/\.glb$/, '')] : null;
  const ref = gen?.reference ?? s.reference;
  manifest.vehicles[s.vehicle] = {
    url: `/vehicles/${s.vehicle}.glb`,
    meta,
    source: s.kind === 'generated'
      ? { kind: 'generated', model: gen?.model, reference: ref, referencePrompt: ledger.assets[ref ?? '']?.prompt, costUsd: gen?.costUsd, licence: 'Generated for this project (Runware, TRELLIS.2 image-to-3D from a FLUX.2 [klein] reference render). Output owned by the account holder under the Runware terms; the TRELLIS.2 model is MIT-licensed.' }
      : { kind: 'licensed', url: s.url, licence: s.licence, attribution: s.attribution },
  };
  console.log(`  ${s.vehicle.padEnd(16)} ${(meta.bytes / 1024).toFixed(0).padStart(5)} KB  tris ${meta.tris.join(' / ')}  ${Date.now() - t} ms`);
}
writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`  manifest: ${Object.keys(manifest.vehicles).length} vehicles`);
