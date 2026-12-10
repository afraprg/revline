// Renders asset previews (six views per GLB) with the dev server's /preview.html.
//   npx tsx scripts/assets/preview.ts <file.glb>... [--out docs/assets-preview] [--port 8080]
// A path inside client/assets is served as-is; anything else goes through Vite's /@fs/ route.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const opt = (n: string, d: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const files = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1] ?? '').startsWith('--'));
const out = resolve(opt('out', 'docs/assets-preview'));
const port = opt('port', '8080');
const extra = opt('query', '');
mkdirSync(out, { recursive: true });
const pub = resolve('client/assets');
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 760 } });
for (const f of files) {
  const abs = resolve(f);
  const src = abs.startsWith(pub) ? abs.slice(pub.length) : `/@fs${abs}`;
  await page.goto(`http://localhost:${port}/preview.html?src=${encodeURIComponent(src)}${extra ? `&${extra}` : ''}`);
  await page.waitForFunction('window.__preview', undefined, { timeout: 60_000 });
  const info = await page.evaluate('window.__preview');
  const dest = join(out, `${basename(f).replace(/\.(glb|gltf)$/, '')}.jpg`);
  await page.screenshot({ path: dest, type: 'jpeg', quality: 86 });
  console.log(dest, JSON.stringify(info));
}
await browser.close();
