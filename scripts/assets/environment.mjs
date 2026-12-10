// Downloads the HDR environments the game lights its world with (Poly Haven, CC0) into
// client/assets/hdri/ and writes client/assets/manifests/environment.json with each one's source,
// author and licence. The game loads only the one the current time of day and weather needs.
//
//   node scripts/assets/environment.mjs
import { copyFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { polyHavenHdri, polyHavenInfo, ROOT } from './fetch.mjs';

/** Lighting condition -> Poly Haven HDRI. Urban scenes, so reflections show streets and buildings. */
const ENVIRONMENTS = {
  day: 'wide_street_01', // midday, clear, city street
  morning: 'wide_street_02', // morning, clear, city street
  overcast: 'urban_street_01', // overcast street (cloudy, rain, fog)
  sunset: 'sunset_jhbcentral', // city rooftops at sunset
  night: 'hansaplatz', // night, shops and street lights
  garage: 'autoshop_01', // car workshop interior (garage preview)
};

const out = join(ROOT, 'client/assets/hdri');
mkdirSync(out, { recursive: true });
const manifest = { note: 'Written by scripts/assets/environment.mjs. HDR environments (Poly Haven, CC0).', environments: {} };
for (const [key, id] of Object.entries(ENVIRONMENTS)) {
  const src = await polyHavenHdri(id, '1k');
  const info = await polyHavenInfo(id);
  const dest = join(out, `${id}_1k.hdr`);
  copyFileSync(src, dest);
  manifest.environments[key] = {
    url: `/hdri/${id}_1k.hdr`, id, bytes: statSync(dest).size,
    source: { kind: 'licensed', url: `https://polyhaven.com/a/${id}`, licence: 'CC0-1.0', author: Object.keys(info.authors ?? {}).join(', '), name: info.name },
  };
  console.log(`  ${key.padEnd(9)} ${id.padEnd(20)} ${(statSync(dest).size / 1024).toFixed(0)} KB  by ${manifest.environments[key].source.author}`);
}
writeFileSync(join(ROOT, 'client/assets/manifests/environment.json'), `${JSON.stringify(manifest, null, 2)}\n`);
