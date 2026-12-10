// Fuel, tyre and pit-stop bench: bots drive real races in the city with race wear on and report
// the finish time, fuel left, tyre wear and pit stops. Styles: "clean" is the autopilot as is;
// "hard" holds nitrous whenever it has any (nitrous fitted) and full throttle wherever the bot asks
// for more than half; "sloppy" also yanks the handbrake through every bend, so the car slides.
// Bots plan their own stops (shared/race/autopilot.ts); the server's rule for starting a stop is
// applied here too. "--nopit" runs the same races with bots that never stop, for comparison.
//
//   npx tsx scripts/racewear.ts [--cars id,id] [--routes id:laps,id:laps] [--wear on|one-stop] [--nopit]

import { VEHICLE_BY_ID } from '../shared/vehicle-catalog/vehicles';
import { computeSpec } from '../shared/physics/spec';
import { createState } from '../shared/physics/vehicle';
import { stepCar, DT } from '../shared/physics/car-step';
import { getWorld } from '../shared/maps/world';
import { getRoute } from '../shared/maps/routes';
import { newProgress, advance } from '../shared/race/progress';
import { drive, newAutopilot } from '../shared/race/autopilot';
import { limpSpeed, pitEntry, raceDistance, wearDistance } from '../shared/race/wear';
import type { WearMode } from '../shared/configuration/game';

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : ''; };
const cars = arg('cars') ? arg('cars').split(',') : ['vanta-pulse', 'ironclad-brute', 'strada-veloce', 'kaido-drift'];
const routes = (arg('routes') || 'downtown:3,grandloop:1,harbor:2,coast:1').split(',').map((x) => { const [id, l] = x.split(':'); return { id, laps: Number(l || 1) }; });
const wear = (arg('wear') || 'on') as WearMode;
const noPit = process.argv.includes('--nopit');
const w = getWorld();

for (const { id, laps } of routes) {
  const r = getRoute(id);
  const dist = raceDistance(r, laps);
  const stint = wearDistance(r.loop ? 'circuit' : 'sprint', r, laps, wear);
  console.log(`\n${r.name}, ${laps} lap(s), ${(dist / 1000).toFixed(1)} km, wear ${wear}${stint !== dist ? ` (stint ${(stint / 1000).toFixed(1)} km)` : ''}${noPit ? ', no stops' : ''}`);
  for (const carId of cars) {
    const row: string[] = [];
    for (const style of ['clean', 'hard', 'sloppy'] as const) {
      const spec = computeSpec(VEHICLE_BY_ID.get(carId)!, style === 'clean' ? [] : ['nitrous']);
      const g = r.grid[0];
      const s = createState(g.x, w.heightAt(g.x, g.z) + spec.cgHeight + spec.wheelRadius + 0.2, g.z, g.yaw);
      s.raceLen = stint;
      s.limp = limpSpeed(r);
      const p = newProgress(0);
      const ap = newAutopilot();
      let t = 0, dry = false, armed = true, stops = 0, pitTicks = 0;
      for (; t < 60 * 900 && !p.finished; t++) {
        const ax = s.p[0], az = s.p[2];
        const done = r.loop ? (p.lapStarted ? p.lap * r.length + r.s[ap.hint] : 0) : r.s[ap.hint];
        const inp = { ...drive(ap, r, s, DT, noPit ? undefined : { remaining: Math.max(0, dist - done) }) };
        if (style !== 'clean') { if (inp.throttle > 0.5) inp.throttle = 1; inp.nitro = inp.nitro || (s.nitro > 0.05 && ap.pit === 'none'); }
        if (style === 'sloppy' && Math.abs(inp.steer) > 0.25 && Math.hypot(s.v[0], s.v[2]) > 12 && ap.pit === 'none') inp.handbrake = t % 30 < 10;
        stepCar(spec, s, inp, w, false);
        if (s.pit > 0) pitTicks++;
        const entry = pitEntry(r.pit, s, armed);
        if (entry === 'outside') armed = true;
        if (entry === 'start') { s.pit = 1e-4; armed = false; stops++; }
        if (s.fuel <= 0) dry = true;
        advance(p, r, laps, ax, az, s.p[0], s.p[2], t);
      }
      const pits = stops ? ` ${stops} stop${stops > 1 ? 's' : ''} ${(pitTicks / 60).toFixed(1)}s` : '';
      row.push(`${style} ${p.finished ? (t / 60).toFixed(0) + 's' : 'DNF'} fuel ${(s.fuel * 100).toFixed(0)}% wear ${(s.wear * 100).toFixed(0)}%${pits}${dry ? ' DRY' : ''}`);
    }
    console.log(`  ${carId.padEnd(15)} ${row.join(' | ')}`);
  }
}
