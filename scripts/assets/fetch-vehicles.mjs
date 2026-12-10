// Downloads the licensed car bodies listed in sources.mjs (entries with a `download` URL) into
// .cache/assets/src/<src>, once: a file already in the cache is reused. Development only; the game
// ships the processed copies from import.ts and never contacts these sites.
//
//   node scripts/assets/fetch-vehicles.mjs
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { fetchFile, SRC } from './fetch.mjs';
import { VEHICLE_SOURCES } from './sources.mjs';

let fetched = 0, bytes = 0;
for (const s of VEHICLE_SOURCES) {
  if (!s.download) continue;
  const r = await fetchFile(s.download, join(SRC, s.src));
  const size = statSync(r.path).size;
  if (!r.cached) { fetched++; bytes += size; }
  console.log(`  ${s.vehicle.padEnd(16)} ${r.cached ? 'cached    ' : 'downloaded'} ${(size / 1048576).toFixed(1)} MB  ${s.src}`);
}
console.log(`  ${fetched} downloaded, ${(bytes / 1048576).toFixed(1)} MB`);
