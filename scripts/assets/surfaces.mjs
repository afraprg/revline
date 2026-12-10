// Downloads the photographic ground surfaces (Poly Haven, CC0) and packs them for the ground
// shader: an albedo WebP, and a detail WebP whose red/green hold the tangent-space normal and
// blue the roughness offset from the surface's mean. Writes client/assets/manifests/surfaces.json
// with each surface's real-world size, mean brightness, source, author and licence.
//
//   node scripts/assets/surfaces.mjs
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { polyHavenInfo, polyHavenTexture, ROOT } from './fetch.mjs';

/** Ground kind (see client/game/world/groundShader.ts) -> Poly Haven texture. */
const SURFACES = {
  asphalt: 'asphalt_02', // worn grey road asphalt with sealed cracks
  paving: 'concrete_pavement', // rectangular concrete slabs (pavements, plazas)
  concrete: 'rough_concrete', // kerbs and walls
};
const SIZE = 1024;

const out = join(ROOT, 'client/assets/surfaces');
mkdirSync(out, { recursive: true });
const manifest = { note: 'Written by scripts/assets/surfaces.mjs. Ground surface photographs (Poly Haven, CC0).', surfaces: {} };
for (const [kind, id] of Object.entries(SURFACES)) {
  const maps = await polyHavenTexture(id, '1k', ['Diffuse', 'nor_gl', 'arm']);
  const info = await polyHavenInfo(id);
  const read = async (f) => (await sharp(f).resize(SIZE, SIZE).removeAlpha().raw().toBuffer());
  const albedo = await read(maps.Diffuse);
  const nor = await read(maps.nor_gl);
  const arm = maps.arm ? await read(maps.arm) : null; // red ambient occlusion, green roughness, blue metal
  let lum = 0, rough = 0;
  const n = SIZE * SIZE;
  const s2l = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  for (let i = 0; i < n; i++) {
    lum += 0.2126 * s2l(albedo[i * 3] / 255) + 0.7152 * s2l(albedo[i * 3 + 1] / 255) + 0.0722 * s2l(albedo[i * 3 + 2] / 255);
    if (arm) rough += arm[i * 3 + 1] / 255;
  }
  lum /= n; rough /= n;
  const detail = Buffer.alloc(n * 3);
  for (let i = 0; i < n; i++) {
    detail[i * 3] = nor[i * 3];
    detail[i * 3 + 1] = nor[i * 3 + 1];
    const r = arm ? arm[i * 3 + 1] / 255 : rough;
    detail[i * 3 + 2] = Math.max(0, Math.min(255, Math.round((0.5 + (r - rough) / 0.7) * 255)));
  }
  const raw = { raw: { width: SIZE, height: SIZE, channels: 3 } };
  const fa = join(out, `${id}-albedo.webp`), fd = join(out, `${id}-detail.webp`);
  await sharp(albedo, raw).webp({ quality: 86 }).toFile(fa);
  await sharp(detail, raw).webp({ quality: 92 }).toFile(fd);
  const [wmm] = info.dimensions ?? [2000];
  manifest.surfaces[kind] = {
    id, albedo: `/surfaces/${id}-albedo.webp`, detail: `/surfaces/${id}-detail.webp`,
    metres: Math.round(wmm / 100) / 10, mean: Math.round(lum * 1e4) / 1e4, roughness: Math.round(rough * 100) / 100,
    bytes: statSync(fa).size + statSync(fd).size,
    source: { kind: 'licensed', url: `https://polyhaven.com/a/${id}`, licence: 'CC0-1.0', author: Object.keys(info.authors ?? {}).join(', '), name: info.name },
  };
  const e = manifest.surfaces[kind];
  console.log(`  ${kind.padEnd(9)} ${id.padEnd(18)} ${e.metres} m  mean ${e.mean}  rough ${e.roughness}  ${(e.bytes / 1024).toFixed(0)} KB  by ${e.source.author}`);
}
writeFileSync(join(ROOT, 'client/assets/manifests/surfaces.json'), `${JSON.stringify(manifest, null, 2)}\n`);
