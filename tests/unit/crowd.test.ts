import { describe, it, expect, beforeAll } from 'vitest';
import { CrowdSim, walkSignal, signalPhase, type Car } from '../../client/game/world/crowd/sim';
import { getWorld } from '../../shared/maps/world';

// Pedestrian simulation (client-side and cosmetic): navigation graph, signals, locomotion and
// knock-down recovery, on the real city.

describe('pedestrian signals', () => {
  it('follow the city lights: walking along z with z traffic green, along x with x traffic green', () => {
    for (let t = 0; t < 28; t += 0.5) {
      const phase = signalPhase(t);
      // cityView.ts: lights facing ±z (v = 0) are green in phases 0-2, ±x (v = 1) in 4-6.
      expect(walkSignal('z', t) === 'walk').toBe(phase < 3);
      expect(walkSignal('x', t) === 'walk').toBe(phase >= 4 && phase < 7);
      // Never both directions at once.
      expect(walkSignal('x', t) === 'walk' && walkSignal('z', t) === 'walk').toBe(false);
    }
  });
});

describe('navigation graph', () => {
  const sim = new CrowdSim(getWorld());
  const { nav } = sim;

  it('covers the pavements with lanes joined at junctions', () => {
    expect(nav.lanes.length).toBeGreaterThan(100);
    const links = nav.nodes.flatMap((n) => n.links);
    expect(links.filter((l) => l.kind === 'cross').length).toBeGreaterThan(50);
    expect(links.filter((l) => l.kind === 'corner').length).toBeGreaterThan(50);
    expect(links.some((l) => l.signal)).toBe(true);
    for (const l of nav.lanes) expect(l.s1).toBeGreaterThan(l.s0);
  });

  it('keeps lanes off other roads and out of junction boxes', () => {
    const world = getWorld();
    for (const lane of nav.lanes) {
      for (const node of lane.nodes) {
        const hit = world.roadIndex.nearest(node.x, node.z, (r) => r !== lane.road);
        if (hit) expect(hit.dist).toBeGreaterThan(hit.road.width / 2);
      }
    }
  });
});

describe('crowd behaviour', () => {
  let sim: CrowdSim;
  const cam = { x: 0, z: 0 };
  beforeAll(() => {
    sim = new CrowdSim(getWorld());
    const lane = sim.nav.lanes[Math.floor(sim.nav.lanes.length / 2)];
    cam.x = lane.nodes[0].x; cam.z = lane.nodes[0].z;
  });

  it('fills to the target, never walks backwards and never jumps', () => {
    let backwards = 0, moving = 0, jumps = 0;
    const last = new Map<number, { x: number; z: number }>();
    for (let f = 0; f < 60 * 40; f++) {
      sim.clock = f / 60;
      sim.update(1 / 60, cam.x, cam.z, 0, 1, 60, [], []);
      for (const a of sim.agents) {
        const p = last.get(a.id);
        last.set(a.id, { x: a.x, z: a.z });
        // Close to the camera everyone moves every frame (further out, the renderer interpolates).
        if (!p || f < 120 || a.dist > 40) continue;
        const dx = a.x - p.x, dz = a.z - p.z, sp = Math.hypot(dx, dz) * 60;
        if (sp > 6) jumps++;
        if (sp < 0.4 || (a.state !== 'walk' && a.state !== 'cross')) continue;
        moving++;
        // Movement against the facing direction (heading 0 faces +z).
        if ((dx * Math.sin(a.heading) + dz * Math.cos(a.heading)) / (sp / 60) < -0.2) backwards++;
      }
    }
    expect(sim.agents.length).toBe(60);
    expect(moving).toBeGreaterThan(1000);
    expect(backwards / moving).toBeLessThan(0.002);
    expect(jumps).toBe(0);
  });

  it('plays locomotion within each clip\'s range, so feet do not slide', () => {
    for (const a of sim.agents) expect(a.rate).toBeGreaterThanOrEqual(0.6 - 1e-9);
    for (const a of sim.agents) expect(a.rate).toBeLessThanOrEqual(1.6 + 1e-9);
  });

  it('knocks down someone a fast car runs into, who gets up and walks on', () => {
    const a = sim.agents.find((x) => x.state === 'walk' && x.dist < 60)!;
    expect(a).toBeTruthy();
    const id = a.id;
    // A car at 20 m/s, 0.4 s away, heading straight at them.
    const car: Car = { x: a.x - 8, z: a.z, vx: 20, vz: 0, yaw: Math.PI / 2 };
    const seen = new Set<string>();
    for (let f = 0; f < 60 * 25; f++) {
      sim.clock += 1 / 60;
      const t = f / 60;
      const cars = t < 1 ? [{ ...car, x: car.x + car.vx * t }] : [];
      sim.update(1 / 60, cam.x, cam.z, 0, 1, 60, cars, []);
      const b = sim.agents.find((x) => x.id === id);
      if (!b) break;
      seen.add(b.state);
    }
    expect(seen.has('fall') || seen.has('stumble')).toBe(true);
    const b = sim.agents.find((x) => x.id === id);
    if (b) expect(['walk', 'cross', 'react', 'idle', 'waitCross', 'talk']).toContain(b.state);
  });

  it('lets someone who sees a slow car coming step out of the way', () => {
    const a = sim.agents.find((x) => x.state === 'walk' && x.dist < 60)!;
    const id = a.id;
    const car: Car = { x: a.x - 16, z: a.z, vx: 7, vz: 0, yaw: Math.PI / 2 };
    const seen = new Set<string>();
    for (let f = 0; f < 60 * 4; f++) {
      sim.clock += 1 / 60;
      const t = f / 60;
      sim.update(1 / 60, cam.x, cam.z, 0, 1, 60, [{ ...car, x: car.x + car.vx * t }], []);
      const b = sim.agents.find((x) => x.id === id);
      if (b) seen.add(b.state);
    }
    expect(seen.has('flee')).toBe(true);
    expect(seen.has('fall')).toBe(false);
  });
});
