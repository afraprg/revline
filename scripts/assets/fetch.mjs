// Downloads source assets into .cache/assets/src/ (never into the game). Every file is fetched
// once and reused; the importer (import.mjs) then optimises what it needs into client/assets.
// Sources are public, licence-clear libraries; the licence travels with each catalogue entry.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const SRC = join(ROOT, '.cache/assets/src');
const UA = 'revline-asset-importer/1.0';

export async function fetchFile(url, dest, { expectSize } = {}) {
  if (existsSync(dest) && statSync(dest).size > 0 && (!expectSize || statSync(dest).size === expectSize)) return { path: dest, cached: true };
  mkdirSync(dirname(dest), { recursive: true });
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (expectSize && buf.length !== expectSize) throw new Error(`size mismatch for ${url}: ${buf.length} != ${expectSize}`);
      writeFileSync(dest, buf);
      return { path: dest, cached: false, bytes: buf.length };
    } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 800 * (attempt + 1))); }
  }
  throw lastErr;
}

async function json(url, cachePath) {
  if (existsSync(cachePath)) return JSON.parse(readFileSync(cachePath, 'utf8'));
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const data = await res.json();
  mkdirSync(dirname(cachePath), { recursive: true });
  writeFileSync(cachePath, JSON.stringify(data));
  return data;
}

/** Poly Haven model as glTF + bin + textures. Returns the local .gltf path. */
export async function polyHavenModel(id, res = '1k') {
  const dir = join(SRC, 'polyhaven', 'models', `${id}-${res}`);
  const files = await json(`https://api.polyhaven.com/files/${id}`, join(dir, 'files.json'));
  const entry = files.gltf?.[res]?.gltf;
  if (!entry) throw new Error(`polyhaven model ${id}: no ${res} glTF`);
  const main = join(dir, `${id}.gltf`);
  await fetchFile(entry.url, main, { expectSize: entry.size });
  for (const [rel, inc] of Object.entries(entry.include ?? {})) await fetchFile(inc.url, join(dir, rel), { expectSize: inc.size });
  return main;
}

/** Poly Haven PBR texture set. `maps` picks from Diffuse, nor_gl, arm, Rough, AO, Displacement. */
export async function polyHavenTexture(id, res = '1k', maps = ['Diffuse', 'nor_gl', 'arm']) {
  const dir = join(SRC, 'polyhaven', 'textures', `${id}-${res}`);
  const files = await json(`https://api.polyhaven.com/files/${id}`, join(dir, 'files.json'));
  const out = {};
  for (const map of maps) {
    const e = files[map]?.[res]?.jpg ?? files[map]?.[res]?.png;
    if (!e) continue;
    const dest = join(dir, `${map}${e.url.endsWith('.png') ? '.png' : '.jpg'}`);
    await fetchFile(e.url, dest, { expectSize: e.size });
    out[map] = dest;
  }
  if (!out.Diffuse) throw new Error(`polyhaven texture ${id}: no diffuse map at ${res}`);
  return out;
}

/** Poly Haven HDRI (.hdr, Radiance RGBE). */
export async function polyHavenHdri(id, res = '1k') {
  const dir = join(SRC, 'polyhaven', 'hdris', `${id}-${res}`);
  const files = await json(`https://api.polyhaven.com/files/${id}`, join(dir, 'files.json'));
  const e = files.hdri?.[res]?.hdr;
  if (!e) throw new Error(`polyhaven hdri ${id}: no ${res} hdr`);
  const dest = join(dir, `${id}.hdr`);
  await fetchFile(e.url, dest, { expectSize: e.size });
  return dest;
}

export async function polyHavenInfo(id) {
  return json(`https://api.polyhaven.com/info/${id}`, join(SRC, 'polyhaven', 'info', `${id}.json`));
}

/** Any other direct URL (GitHub raw, etc.). */
export async function urlFile(url, name) {
  const key = createHash('sha256').update(url).digest('hex').slice(0, 12);
  return (await fetchFile(url, join(SRC, 'url', key, name))).path;
}
