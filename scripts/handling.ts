// Handling test bench: drives every car through a set of manoeuvres on a flat pad with the shared
// simulation and prints what happened. Used to tune the physics and to compare before and after.
//
//   npx tsx scripts/handling.ts [--cars id,id] [--upgrades id,id] [--trace]
//
// --trace prints, for the first car, yaw rate and slide every 0.1 s through the step steer and
// slide every 0.2 s through a one-second handbrake turn.
//
// Steering goes through the same keyboard ramp the game uses, so the numbers describe what a
// keyboard player gets. Slide is the angle between where the car points and where it travels.

import { VEHICLES, VEHICLE_BY_ID } from '../shared/vehicle-catalog/vehicles';
import { computeSpec } from '../shared/physics/spec';
import { createState, makeStepOut, stepVehicle, type PhysicsWorld, type VehicleInput, type VehicleState } from '../shared/physics/vehicle';
import { rotate, dot } from '../shared/math/vec';
import { Surface } from '../shared/maps/terrain';
import type { UpgradeId } from '../shared/upgrade-catalog/upgrades';

const flat: PhysicsWorld = { heightAt: () => 0, normalAt: () => [0, 1, 0], surfaceAt: () => Surface.Road };
const DT = 1 / 60;
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : ''; };
const ids = arg('cars') ? arg('cars').split(',') : VEHICLES.map((v) => v.id);
const upgrades = (arg('upgrades') ? arg('upgrades').split(',') : []) as UpgradeId[];

/** Keyboard steering ramp, as in client/game/controls/input.ts. */
class Wheel {
  v = 0;
  step(target: number) {
    const rate = target === 0 ? 7 : Math.sign(target) !== Math.sign(this.v) ? 9 : 4.2;
    this.v += Math.max(-rate * DT, Math.min(rate * DT, target - this.v));
    return this.v;
  }
}

function kin(s: VehicleState) {
  const f = rotate(s.q, [0, 0, -1]), r = rotate(s.q, [1, 0, 0]);
  const vf = dot(s.v, f), vl = dot(s.v, r);
  return { vf, vl, kmh: Math.hypot(vf, vl) * 3.6, slide: Math.abs(vf) > 2 ? (Math.atan2(vl, Math.abs(vf)) * 180) / Math.PI : 0, yaw: s.w[1], heading: Math.atan2(-f[0], -f[2]) };
}

/** Brings a car up to speed in a straight line (gearbox and all) and returns it. */
function atSpeed(spec: ReturnType<typeof computeSpec>, kmh: number) {
  const s = createState(0, 0.7, 0, 0);
  const out = makeStepOut();
  for (let i = 0; i < 60; i++) stepVehicle(spec, s, { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false }, flat, DT, out);
  for (let i = 0; i < 60 * 40 && kin(s).kmh < kmh; i++) stepVehicle(spec, s, { throttle: 1, brake: 0, steer: 0, handbrake: false, nitro: false }, flat, DT, out);
  return s;
}

/** Throttle that holds a speed (simple proportional cruise control). */
const cruise = (s: VehicleState, kmh: number) => Math.max(0, Math.min(1, 0.35 + (kmh - kin(s).kmh) * 0.08));

type Script = (t: number, s: VehicleState) => { steer: number; throttle: number; brake?: number; handbrake?: boolean };

function run(spec: ReturnType<typeof computeSpec>, kmh: number, secs: number, script: Script) {
  const s = atSpeed(spec, kmh);
  const out = makeStepOut();
  const wheel = new Wheel();
  const h0 = kin(s).heading;
  let maxSlide = 0, maxYaw = 0, maxLat = 0;
  const trace: { t: number; slide: number; yaw: number; kmh: number; steer: number; thr: number }[] = [];
  for (let i = 0; i < secs * 60; i++) {
    const t = i * DT;
    const c = script(t, s);
    const input: VehicleInput = { throttle: c.throttle, brake: c.brake ?? 0, steer: wheel.step(c.steer), handbrake: !!c.handbrake, nitro: false };
    const v0 = [...s.v];
    stepVehicle(spec, s, input, flat, DT, out);
    const k = kin(s);
    const r = rotate(s.q, [1, 0, 0]);
    maxLat = Math.max(maxLat, Math.abs(((s.v[0] - v0[0]) * r[0] + (s.v[2] - v0[2]) * r[2]) / DT / 9.81));
    maxSlide = Math.max(maxSlide, Math.abs(k.slide));
    maxYaw = Math.max(maxYaw, Math.abs(k.yaw));
    trace.push({ t, slide: k.slide, yaw: k.yaw, kmh: k.kmh, steer: s.steer, thr: input.throttle });
  }
  const end = kin(s);
  let dh = end.heading - h0;
  while (dh > Math.PI) dh -= 2 * Math.PI;
  while (dh < -Math.PI) dh += 2 * Math.PI;
  return { maxSlide, maxYaw, maxLat, end, headingDeg: (dh * 180) / Math.PI, trace };
}

const f1 = (x: number) => x.toFixed(1).padStart(5);
const rows: string[] = [];
rows.push(`${'car'.padEnd(15)} | step 100: yaw pk/ss  over  slide | lane 120: slide  yawEnd  hdg | lift 90: slide | power 50: slide | hbrake 60: slide  end | latG`);
for (const id of ids) {
  const v = VEHICLE_BY_ID.get(id)!;
  const spec = computeSpec(v, upgrades);
  // Step steer: full right at 100 km/h, speed held.
  const step = run(spec, 100, 4, (t, s) => ({ steer: t > 0.3 ? 1 : 0, throttle: cruise(s, 100) }));
  const ss = step.trace.slice(-30).reduce((a, x) => a + Math.abs(x.yaw), 0) / 30;
  // Lane change at 120 km/h, then hands off.
  const lane = run(spec, 120, 5, (t, s) => ({ steer: t < 0.45 ? 1 : t < 1.15 ? -1 : t < 1.5 ? 1 : 0, throttle: cruise(s, 120) }));
  const yawEnd = lane.trace.slice(-30).reduce((a, x) => Math.max(a, Math.abs(x.yaw)), 0);
  // Lift-off mid-corner at 90 km/h.
  const lift = run(spec, 90, 4, (t, s) => ({ steer: 1, throttle: t < 1.5 ? cruise(s, 90) : 0 }));
  // Full throttle out of a tight corner at 50 km/h.
  const power = run(spec, 50, 3, () => ({ steer: 1, throttle: 1 }));
  // Handbrake turn at 60 km/h: yank, release, drive out straight.
  const hb = run(spec, 60, 4, (t) => ({ steer: t < 1.2 ? 1 : 0, throttle: t < 0.6 ? 0 : 0.6, handbrake: t < 0.6 }));
  const hbEnd = Math.abs(hb.end.slide);
  rows.push(`${id.padEnd(15)} |        ${f1(step.maxYaw)}/${f1(ss)} ${f1(step.maxYaw / Math.max(ss, 0.01))} ${f1(step.maxSlide)} |        ${f1(lane.maxSlide)}  ${f1(yawEnd)} ${f1(lane.headingDeg)} |         ${f1(lift.maxSlide)} |          ${f1(power.maxSlide)} |           ${f1(hb.maxSlide)} ${f1(hbEnd)} | ${step.maxLat.toFixed(2)}`);
}
console.log(rows.join('\n'));

if (process.argv.includes('--trace')) {
  const spec = computeSpec(VEHICLE_BY_ID.get(ids[0])!, upgrades);
  const step = run(spec, 100, 3, (t, s) => ({ steer: t > 0.3 ? 1 : 0, throttle: cruise(s, 100) }));
  console.log('step 100 kmh/steer/thr every 0.1 s:', step.trace.filter((_, i) => i % 6 === 0).map((x) => `${x.kmh.toFixed(0)}/${x.steer.toFixed(3)}/${x.thr.toFixed(2)}`).join(' '));
  console.log('step 100 yaw/slide every 0.1 s:', step.trace.filter((_, i) => i % 6 === 0).map((x) => `${x.yaw.toFixed(2)}/${x.slide.toFixed(0)}`).join(' '));
  const hb = run(spec, 60, 4, (t) => ({ steer: t < 1.5 ? 1 : 0, throttle: t < 1 ? 0 : 0.6, handbrake: t < 1 }));
  console.log('handbrake turn (1 s) heading change', hb.headingDeg.toFixed(0), 'deg; slide every 0.2 s:', hb.trace.filter((_, i) => i % 12 === 0).map((x) => x.slide.toFixed(0)).join(' '));
}
