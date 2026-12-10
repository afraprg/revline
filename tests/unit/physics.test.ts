import { describe, expect, it } from 'vitest';
import { cloneState, createState, type PhysicsWorld, type VehicleInput } from '../../shared/physics/vehicle';
import { stepCar, DT } from '../../shared/physics/car-step';
import { computeSpec } from '../../shared/physics/spec';
import { measure } from '../../shared/physics/measure';
import { VEHICLE_BY_ID, VEHICLES } from '../../shared/vehicle-catalog/vehicles';

const flat: PhysicsWorld = { heightAt: () => 0, normalAt: () => [0, 1, 0], surfaceAt: () => 1 as never };
const go = (o: Partial<VehicleInput> = {}): VehicleInput => ({ throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false, ...o });
const speed = (s: { v: number[] }) => Math.hypot(s.v[0], s.v[2]);

function run(id: string, inputs: (t: number) => VehicleInput, ticks: number, upgrades: string[] = []) {
  const spec = computeSpec(VEHICLE_BY_ID.get(id)!, upgrades as never);
  const s = createState(0, spec.cgHeight + spec.wheelRadius, 0, 0);
  for (let t = 0; t < ticks; t++) stepCar(spec, s, inputs(t), flat, false);
  return s;
}

describe('vehicle physics', () => {
  it('is deterministic: identical inputs give bit-identical states (needed for prediction)', () => {
    const inputs = (t: number) => go({ throttle: t % 90 < 60 ? 1 : 0, steer: Math.sin(t / 40), brake: t % 200 > 180 ? 1 : 0 });
    const a = run('hakuto-ryu', inputs, 900);
    const b = run('hakuto-ryu', inputs, 900);
    expect(cloneState(a)).toEqual(cloneState(b));
  });

  it('accelerates, brakes to a stop and limits reverse speed', () => {
    const fast = run('vanta-pulse', () => go({ throttle: 1 }), 60 * 8);
    expect(speed(fast)).toBeGreaterThan(30);
    const stopped = run('vanta-pulse', (t) => (t < 300 ? go({ throttle: 1 }) : go({ brake: 1 })), 300 + 60 * 6);
    // Holding brake at a standstill engages reverse, which tops out around 35 km/h.
    const rev = run('vanta-pulse', () => go({ brake: 1 }), 60 * 15);
    expect(rev.gear).toBe(-1);
    expect(speed(rev)).toBeLessThan(10.5);
    expect(speed(stopped)).toBeLessThan(10.5);
  });

  it('stays numerically stable through a long full-lock turn at speed', () => {
    const s = run('vanta-pulse', (t) => (t < 60 * 6 ? go({ throttle: 1 }) : go({ throttle: 0.5, steer: 1 })), 60 * 8);
    const r = Math.hypot(s.p[0], s.p[2]);
    expect(r).toBeGreaterThan(0); // finished turning without NaNs
    expect(Number.isFinite(s.p[0] + s.p[1] + s.p[2])).toBe(true);
  });

  it('upgrades change measured performance in the expected direction', () => {
    const v = VEHICLE_BY_ID.get('orion-sabre')!;
    const stock = measure(computeSpec(v, []));
    const tuned = measure(computeSpec(v, ['engine', 'turbo'] as never));
    expect(tuned.zeroTo100).toBeLessThan(stock.zeroTo100);
    const grippy = measure(computeSpec(v, ['racing-tires'] as never));
    expect(grippy.lateralG).toBeGreaterThan(stock.lateralG);
  });

  it('every car reaches 100 km/h in a plausible time', () => {
    for (const v of VEHICLES) {
      const p = measure(computeSpec(v, []));
      expect(p.zeroTo100, v.id).toBeGreaterThan(3);
      expect(p.zeroTo100, v.id).toBeLessThan(12);
    }
  });

  it('runs the per-tick step fast enough for 20 cars at 60 Hz', () => {
    const spec = computeSpec(VEHICLE_BY_ID.get('vanta-pulse')!, []);
    const s = createState(0, spec.cgHeight + spec.wheelRadius, 0, 0);
    const t0 = performance.now();
    for (let t = 0; t < 6000; t++) stepCar(spec, s, go({ throttle: 1, steer: 0.3 }), flat, false);
    const perStep = (performance.now() - t0) / 6000;
    expect(perStep * 20).toBeLessThan(1000 / 60 / 4); // under a quarter of the tick budget
    expect(DT).toBeCloseTo(1 / 60);
  });

  it('manual gearbox: holds the chosen gear, refuses an over-revving downshift, reverses only when stopped', () => {
    const spec = computeSpec(VEHICLE_BY_ID.get('vanta-pulse')!, []);
    const s = createState(0, spec.cgHeight + spec.wheelRadius, 0, 0);
    // In 1st the car stays in 1st at full throttle (no auto upshift).
    for (let t = 0; t < 60 * 3; t++) stepCar(spec, s, go({ throttle: 1, manual: true, gear: 1 }), flat, false);
    expect(s.gear).toBe(1);
    for (let t = 0; t < 60 * 6; t++) stepCar(spec, s, go({ throttle: 1, manual: true, gear: Math.min(4, 2 + Math.floor(t / 90)) }), flat, false);
    expect(s.gear).toBe(4);
    // Asking for 1st at this speed would blow the engine: refused.
    for (let t = 0; t < 30; t++) stepCar(spec, s, go({ manual: true, gear: 1 }), flat, false);
    expect(s.gear).toBe(4);
    // Reverse is refused while rolling, taken at a standstill, and the throttle then drives backwards.
    for (let t = 0; t < 30; t++) stepCar(spec, s, go({ manual: true, gear: -1 }), flat, false);
    expect(s.gear).toBeGreaterThan(0);
    for (let t = 0; t < 60 * 8; t++) stepCar(spec, s, go({ brake: 1, manual: true, gear: 1 }), flat, false);
    for (let t = 0; t < 60 * 2; t++) stepCar(spec, s, go({ throttle: 1, manual: true, gear: -1 }), flat, false);
    expect(s.gear).toBe(-1);
    expect(speed(s)).toBeGreaterThan(3);
  });

  it('stability aid: no car spins in a quick lane change at 120 km/h', () => {
    for (const v of VEHICLES) {
      const spec = computeSpec(v, []);
      const s = createState(0, spec.cgHeight + spec.wheelRadius, 0, 0);
      let t = 0;
      while (speed(s) < 120 / 3.6 && t < 60 * 30) { stepCar(spec, s, go({ throttle: 1 }), flat, false); t++; }
      let steer = 0;
      for (let k = 0; k < 60 * 4; k++) {
        const tt = k / 60, want = tt < 0.45 ? 1 : tt < 1.15 ? -1 : tt < 1.5 ? 1 : 0;
        steer += Math.max(-9 / 60, Math.min(9 / 60, want - steer));
        stepCar(spec, s, go({ steer, throttle: 0.3 }), flat, false);
      }
      // Heading stays within 30° of the original after the manoeuvre (it spun 80-95° before).
      const fwdZ = 1 - 2 * (s.q[0] * s.q[0] + s.q[1] * s.q[1]);
      expect(Math.acos(Math.min(1, Math.abs(fwdZ))) * 57.3, v.id).toBeLessThan(30);
    }
  });

  it('feels heavy at speed: a fast turn-in builds smoothly without darting past the steady turn', () => {
    for (const id of ['vanta-pulse', 'ironclad-brute']) {
      const spec = computeSpec(VEHICLE_BY_ID.get(id)!, []);
      const s = createState(0, spec.cgHeight + spec.wheelRadius, 0, 0);
      for (let t = 0; t < 60 * 40 && speed(s) < 160 / 3.6; t++) stepCar(spec, s, go({ throttle: 1 }), flat, false);
      let key = 0;
      const yaw: number[] = [];
      for (let t = 0; t < 150; t++) {
        key = Math.min(0.5, key + 4.2 / 60);
        stepCar(spec, s, go({ steer: key, throttle: Math.max(0, Math.min(1, 0.3 + (160 / 3.6 - speed(s)) * 0.3)) }), flat, false);
        yaw.push(-s.w[1]);
      }
      const steady = yaw.slice(110).reduce((a, b) => a + b, 0) / 40;
      expect(Math.max(...yaw) / steady, id).toBeLessThan(1.25); // was 1.5-1.7
      expect(yaw.findIndex((y) => y >= steady * 0.63) / 60, id).toBeGreaterThan(0.14); // was 0.08 s
    }
  });

  it('engine braking: lifting off slows the car, harder in a lower gear, and not at all near idle', () => {
    const spec = computeSpec(VEHICLE_BY_ID.get('vanta-pulse')!, []);
    const kmh = (st: ReturnType<typeof createState>) => speed(st) * 3.6;
    const lift = (gear: number) => {
      const s = createState(0, spec.cgHeight + spec.wheelRadius, 900, 0);
      for (let t = 0; t < 60 * 30 && kmh(s) < 100; t++) stepCar(spec, s, go({ throttle: 1, manual: true, gear: Math.min(gear, 1 + Math.floor(t / 60)) }), flat, false);
      const v0 = kmh(s);
      for (let t = 0; t < 120; t++) stepCar(spec, s, go({ manual: true, gear }), flat, false);
      return v0 - kmh(s);
    };
    const third = lift(3), fifth = lift(5);
    expect(fifth).toBeGreaterThan(2.5); // drag and rolling alone lose about 1.7 km/h here
    expect(third).toBeGreaterThan(fifth * 1.5);
    // Rolling at walking pace in gear: the engine is at idle and does not hold the car back.
    const s = createState(0, spec.cgHeight + spec.wheelRadius, 0, 0);
    s.v[2] = -2;
    for (let t = 0; t < 30; t++) stepCar(spec, s, go({ manual: true, gear: 1 }), flat, false);
    expect(speed(s)).toBeGreaterThan(1.7);
  });

  it('tyres lose some grip at high speed', () => {
    const spec = computeSpec(VEHICLE_BY_ID.get('strada-veloce')!, []);
    const skid = (target: number) => {
      const s = createState(0, spec.cgHeight + spec.wheelRadius, 1000, 0);
      for (let t = 0; t < 60 * 40 && speed(s) < target / 3.6; t++) stepCar(spec, s, go({ throttle: 1 }), flat, false);
      let best = 0;
      for (let t = 0; t < 240; t++) {
        stepCar(spec, s, go({ steer: 0.6, throttle: Math.max(0, Math.min(1, 0.5 + (target / 3.6 - speed(s)) * 0.5)) }), flat, false);
        if (t > 150) best = Math.max(best, (Math.abs(s.w[1]) * speed(s)) / 9.81);
      }
      return best;
    };
    const slow = skid(90), fast = skid(210);
    expect(fast).toBeLessThan(slow * 0.97);
    expect(fast).toBeGreaterThan(slow * 0.8);
  });

  it('race wear: fuel burns with distance and effort, tyres wear faster when sliding, nothing outside races', () => {
    const spec = computeSpec(VEHICLE_BY_ID.get('vanta-pulse')!, []);
    const drive = (raceLen: number, inp: (t: number) => VehicleInput, ticks: number) => {
      const s = createState(0, spec.cgHeight + spec.wheelRadius, 0, 0);
      s.raceLen = raceLen;
      let dist = 0;
      for (let t = 0; t < ticks; t++) { stepCar(spec, s, inp(t), flat, false); dist += speed(s) / 60; }
      return { s, dist };
    };
    // Free roam / lobby: no fuel use, no wear.
    const off = drive(0, () => go({ throttle: 1, steer: 0.4 }), 60 * 10);
    expect(off.s.fuel).toBe(1);
    expect(off.s.wear).toBe(0);
    // Fuel: a race's load lasts its distance at moderate effort, with some to spare.
    const cruise = drive(2000, (t) => go({ throttle: t < 300 ? 1 : 0.4 }), 60 * 40);
    const usedPerRace = ((1 - cruise.s.fuel) / cruise.dist) * 2000;
    expect(usedPerRace).toBeGreaterThan(0.6);
    expect(usedPerRace).toBeLessThan(1);
    // Tyres: sliding through a turn wears far more per metre than rolling straight.
    const straight = drive(6000, () => go({ throttle: 0.5 }), 60 * 15);
    const slide = drive(6000, (t) => go({ throttle: 1, steer: 1, handbrake: t % 120 < 25 }), 60 * 15);
    expect(slide.s.wear / slide.dist).toBeGreaterThan((straight.s.wear / straight.dist) * 4);
    expect(slide.s.wear).toBeLessThanOrEqual(1);
  });

  it('race wear: worn tyres corner slower, a light car accelerates harder, a dry tank limps', () => {
    const spec = computeSpec(VEHICLE_BY_ID.get('vanta-pulse')!, []);
    const run = (fuel: number, wear: number, ticks: number, inp: VehicleInput, rolling = 0) => {
      const s = createState(0, spec.cgHeight + spec.wheelRadius, 0, 0);
      s.v[2] = -rolling; // rolling start (m/s), so the run is not limited by wheelspin
      s.raceLen = 1e9; // a long race: barely any change during the test itself
      s.fuel = fuel; s.wear = wear;
      for (let t = 0; t < ticks; t++) stepCar(spec, s, inp, flat, false);
      return s;
    };
    const skid = (wear: number) => {
      const s = run(1, wear, 60 * 6, go({ throttle: 0.5 }));
      let best = 0;
      for (let t = 0; t < 60 * 4; t++) { stepCar(spec, s, go({ steer: 1, throttle: Math.max(0, Math.min(1, 0.5 + (60 / 3.6 - speed(s)) * 0.5)) }), flat, false); if (t > 120) best = Math.max(best, (Math.abs(s.w[1]) * speed(s)) / 9.81); }
      return best;
    };
    expect(skid(1)).toBeLessThan(skid(0) * 0.95);
    const full = speed(run(1, 0, 60 * 4, go({ throttle: 1 }), 20));
    const light = speed(run(0.01, 0, 60 * 4, go({ throttle: 1 }), 20));
    expect(light).toBeGreaterThan(full);
    // Dry: limp mode. From rest it crawls up to about 45 km/h and no faster, flat out.
    const dry = speed(run(0, 0, 60 * 20, go({ throttle: 1 })));
    expect(dry * 3.6).toBeGreaterThan(30);
    expect(dry * 3.6).toBeLessThan(47);
    // A route can set its own limit (the Grand Loop allows 60 km/h).
    const s60 = createState(0, spec.cgHeight + spec.wheelRadius, 0, 0);
    s60.raceLen = 1e9; s60.fuel = 0; s60.limp = 60 / 3.6;
    for (let t = 0; t < 60 * 25; t++) stepCar(spec, s60, go({ throttle: 1 }), flat, false);
    expect(speed(s60) * 3.6).toBeGreaterThan(47);
    expect(speed(s60) * 3.6).toBeLessThan(62);
    // ...and still climbs the steepest grade in the city (10%, Serpent Pass) from a standstill.
    const g = 0.1, nl = Math.hypot(g, 1);
    const hill = { heightAt: (_x: number, z: number) => -z * g, normalAt: () => [0, 1 / nl, g / nl] as [number, number, number], surfaceAt: () => 1 as never };
    for (const v of VEHICLES) {
      const sp = computeSpec(v, []);
      const s = createState(0, sp.cgHeight + sp.wheelRadius, 0, 0);
      s.raceLen = 1e9; s.fuel = 0;
      for (let t = 0; t < 60 * 15; t++) stepCar(sp, s, go({ throttle: 1 }), hill, false);
      expect(-s.p[2], v.id).toBeGreaterThan(50);
    }
  });
});
