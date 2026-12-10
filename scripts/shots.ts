// Captures comparable gameplay screenshots from a running dev server (npm run dev) with a real
// GPU-backed Chromium, for before/after visual review.
//
//   npx tsx scripts/shots.ts --label before [--preset high] [--url http://localhost:8080] [--only night,rain]
//
// Images land in docs/screenshots/<label>/ together with a metrics.json (fps, draw calls, triangles).

import { chromium, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const label = arg('label', 'current');
const preset = arg('preset', 'high');
const url = arg('url', 'http://localhost:8080');
const only = arg('only', '').split(',').filter(Boolean);
const out = join('docs', 'screenshots', label);
mkdirSync(out, { recursive: true });

interface Shot { variants?: Record<string, string>[]; name: string; settings?: Record<string, unknown>; vehicle?: string; drive?: number; cam?: { yaw: number; pitch: number; dist: number; fov: number } | null; cosmetics?: Record<string, string>; steer?: 'left' | 'right' }

const SHOTS: Shot[] = [
  { name: 'day-chase', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, drive: 5 },
  { name: 'day-car-front', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 2.5, pitch: 0.16, dist: 6.2, fov: 38 } },
  { name: 'day-car-rear', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 0.6, pitch: 0.2, dist: 6.4, fov: 38 } },
  { name: 'day-car-side', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 1.57, pitch: 0.08, dist: 7, fov: 34 } },
  { name: 'day-street', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 0.2, pitch: 0.5, dist: 26, fov: 55 } },
  { name: 'district', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 2.2, pitch: 0.06, dist: 14, fov: 60 } },
  { name: 'district-wide', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 3.1, pitch: 0.12, dist: 30, fov: 55 } },
  { name: 'pavement', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, drive: 3, cam: { yaw: 1.25, pitch: 0.22, dist: 11, fov: 62 } },
  { name: 'sunset-harbor', settings: { mode: 'circuit', routeId: 'harbor', timeOfDay: 'sunset' }, drive: 5 },
  { name: 'night-chase', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'night' }, drive: 5 },
  { name: 'night-car', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'night' }, cam: { yaw: 2.4, pitch: 0.18, dist: 6.5, fov: 40 } },
  { name: 'rain-chase', settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day', weather: 'rain' }, drive: 5 },
  { name: 'highway', settings: { mode: 'drag', routeId: 'drag', timeOfDay: 'day' }, drive: 6 },
  { name: 'residential', settings: { mode: 'circuit', routeId: 'grandloop', timeOfDay: 'morning' }, cam: { yaw: 0.4, pitch: 0.35, dist: 22, fov: 55 } },
  { name: 'muscle-car', vehicle: 'brava-stallion', settings: { mode: 'circuit', routeId: 'harbor', timeOfDay: 'day' }, cam: { yaw: 2.3, pitch: 0.14, dist: 6.6, fov: 38 } },
  { name: 'hero-car', vehicle: 'nimbus-aero', settings: { mode: 'circuit', routeId: 'harbor', timeOfDay: 'day' }, cam: { yaw: 2.3, pitch: 0.14, dist: 7, fov: 38 } },
  { name: 'sports-car', vehicle: 'strada-veloce', settings: { mode: 'circuit', routeId: 'harbor', timeOfDay: 'sunset' }, cam: { yaw: 2.3, pitch: 0.14, dist: 6.4, fov: 38 } },
  { name: 'suv', vehicle: 'taiga-ranger', settings: { mode: 'sprint', routeId: 'coast', timeOfDay: 'day' }, cam: { yaw: 0.8, pitch: 0.16, dist: 7, fov: 38 } },
];

// --cars id,id adds a close-up of each listed car (same street, same camera) for side-by-side checks.
for (const id of (process.argv.includes('--cars') ? process.argv[process.argv.indexOf('--cars') + 1] : '').split(',').filter(Boolean)) {
  // --close frames the cabin instead (window frames, pillars and roof seams).
  // --lamps frames the front end (headlamps, grille), by day and at night.
  // --rear frames the tail (tail lamps, by day and at night).
  if (process.argv.includes('--rear')) for (const tod of ['day', 'night']) SHOTS.push({ name: `rear-${tod}-${id}`, vehicle: id, settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: tod }, cam: { yaw: -0.39, pitch: 0.12, dist: 4.6, fov: 30 } });
  else if (process.argv.includes('--lamps')) for (const tod of ['day', 'night']) SHOTS.push({ name: `lamp-${tod}-${id}`, vehicle: id, settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: tod }, cam: { yaw: 2.75, pitch: 0.1, dist: 4.4, fov: 28 } });
  // --rimboard shoots the front wheel once per bought rim and tyre look, in one race: the local
  // player's cosmetics are swapped in the page (dev build only), so the game rebuilds the car.
  // With --far, from 36 m (the far wheels).
  else if (process.argv.includes('--rimboard')) SHOTS.push({ name: `rims-${id}`, vehicle: id, settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: process.argv.includes('--far') ? { yaw: 2.95, pitch: 0.05, dist: 36, fov: 9 } : { yaw: 2.05, pitch: 0.05, dist: 4.4, fov: 26 },
    variants: process.argv.includes('--paint') ? [{ rims: 'five-spoke', rimColor: '#d01818' }, { rims: 'mesh', rimColor: '#151515' }, { rims: 'deep-dish', rimColor: '#c9a45c' }, { rims: 'turbine', rimColor: '#2457c5' }, { rims: 'split', rimColor: '#f2f2f2' }, { rims: 'five-spoke', rimColor: '#e2c044' }, { rims: 'mesh', rimColor: '#7ac943' }, { rims: 'turbine', rimColor: '#151515' }, { rims: 'stock', rimColor: '#d01818' }] : [{ rims: 'stock' }, { rims: 'five-spoke' }, { rims: 'mesh' }, { rims: 'deep-dish' }, { rims: 'turbine' }, { rims: 'split' }, { rims: 'stock', tires: 'whitewall' }, { rims: 'five-spoke', tires: 'lettered' }, { rims: 'stock', tires: 'offroad' }] });
  // --far views the car from 36 m through a long lens (the far level of detail, wheels included).
  else if (process.argv.includes('--far')) SHOTS.push({ name: `far-${id}`, vehicle: id, settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 2.95, pitch: 0.05, dist: 36, fov: 9 } });
  // --wheels frames a front wheel turned to full lock (rim, caliper, arch clearance).
  else if (process.argv.includes('--wheels')) SHOTS.push({ name: `wheel-${id}`, vehicle: id, settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 2.25, pitch: 0.04, dist: 4.6, fov: 30 }, drive: 1.2, steer: 'left' });
  else if (process.argv.includes('--close')) SHOTS.push({ name: `cab-${id}`, vehicle: id, settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 2.0, pitch: 0.22, dist: 3.9, fov: 30 } });
  else SHOTS.push({ name: `car-${id}`, vehicle: id, settings: { mode: 'circuit', routeId: 'downtown', timeOfDay: 'day' }, cam: { yaw: 2.35, pitch: 0.12, dist: 6.8, fov: 38 } });
}

async function js<T>(page: Page, fn: string): Promise<T> { return page.evaluate(`(async () => { ${fn} })()`) as Promise<T>; }

async function main() {
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(`try { const k='revline:settings:v1'; const s=JSON.parse(localStorage.getItem(k)||'{}'); s.graphics='${preset}'; s.dynamicResolution=false; s.volumes={master:0,engine:0,environment:0,music:0,sfx:0}; localStorage.setItem(k, JSON.stringify(s)); } catch {}`);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  page.on('console', (m) => { if (m.text().startsWith('district:')) console.log(m.text()); if (m.type() === 'error') console.error('[console]', m.text().slice(0, 900)); });
  await page.goto(url);
  await page.waitForFunction('window.revline && window.revline.game.ready', undefined, { timeout: 120_000 });
  const gpu = await js<string>(page, `const gl = document.createElement('canvas').getContext('webgl2'); const i = gl.getExtension('WEBGL_debug_renderer_info'); return i ? gl.getParameter(i.UNMASKED_RENDERER_WEBGL) : 'unknown';`);
  console.log('renderer:', gpu);
  // A partial run (--only) updates the existing file instead of replacing it.
  const prev = existsSync(join(out, 'metrics.json')) ? JSON.parse(readFileSync(join(out, 'metrics.json'), 'utf8')) : {};
  const metrics: Record<string, unknown> = { ...prev, gpu, preset };
  await page.waitForTimeout(2500);
  if (!only.length || only.includes('menu')) await page.screenshot({ path: join(out, '00-menu.png') });
  await js(page, `revlineSession.createRoom('Nova'); await new Promise(r => setTimeout(r, 1500));`);
  if (!only.length || only.includes('lobby')) await page.screenshot({ path: join(out, '01-lobby.png') });
  if (!only.length || only.includes('garage')) {
    await page.getByTestId('open-garage').click();
    await page.waitForTimeout(3500);
    await page.screenshot({ path: join(out, '01-garage.png') });
    await page.getByTestId('view-rear').click();
    await page.waitForTimeout(1800);
    await page.screenshot({ path: join(out, '01-garage-rear.png') });
    await page.getByTestId('garage-back').click();
    await page.waitForTimeout(600);
  }
  let n = 2;
  for (const s of SHOTS) {
    const idx = String(n++).padStart(2, '0');
    if (only.length && !only.includes(s.name)) continue;
    const res = await js<string>(page, `
      const S = revlineSession, G = revline.game;
      await S.act({ kind: 'lobby' }).catch(() => {});
      await new Promise(r => setTimeout(r, 400));
      ${s.vehicle ? `await S.act({ kind: 'garage', garage: { kind: 'vehicle', vehicleId: '${s.vehicle}' } });` : `await S.act({ kind: 'garage', garage: { kind: 'vehicle', vehicleId: 'orion-sabre' } });`}
      const a = await S.act({ kind: 'settings', settings: ${JSON.stringify({ laps: 2, weather: 'clear', ...s.settings })} });
      const b = await S.act({ kind: 'start' });
      G.debugCam = ${JSON.stringify(s.cam ?? null)};
      ${s.steer ? `dispatchEvent(new KeyboardEvent('keydown', { code: '${s.steer === 'left' ? 'KeyA' : 'KeyD'}' }));` : ''}
      await new Promise(r => setTimeout(r, 7600));
      ${s.drive ? `dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' })); await new Promise(r => setTimeout(r, ${s.drive * 1000}));` : `await new Promise(r => setTimeout(r, 1200));`}
      return JSON.stringify({ a: a.ok || a.error, b: b.ok || b.error, fps: G.metrics.fps, frameMs: G.metrics.frameMs, calls: G.metrics.calls, tris: G.metrics.triangles });
    `);
    await page.screenshot({ path: join(out, `${idx}-${s.name}.png`) });
    for (const [k, v] of (s.variants ?? []).entries()) {
      await js(page, `
        const st = revline.getState(), me = st.room.players.find((p) => p.slot === st.slot);
        me.config = { ...me.config, cosmetics: { ...me.config.cosmetics, rims: 'stock', tires: 'stock', rimColor: 'stock', ...${JSON.stringify(v)} } };
        await new Promise(r => setTimeout(r, 900));
      `);
      await page.screenshot({ path: join(out, `${idx}-${s.name}-${k}-${Object.values(v).join('-').replace(/#/g, '')}.png`) });
    }
    await js(page, `for (const code of ['KeyW', 'KeyA', 'KeyD']) dispatchEvent(new KeyboardEvent('keyup', { code }));`);
    metrics[s.name] = JSON.parse(res);
    console.log(idx, s.name, res);
  }
  writeFileSync(join(out, 'metrics.json'), JSON.stringify(metrics, null, 2));
  await browser.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
