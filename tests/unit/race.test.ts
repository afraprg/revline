import { describe, expect, it } from 'vitest';
import { getRoute, ROUTE_DEFS } from '../../shared/maps/routes';
import { getWorld } from '../../shared/maps/world';
import { advance, crossesGate, newProgress, rank, wrongWay, type Progress } from '../../shared/race/progress';
import { createState } from '../../shared/physics/vehicle';
import { stepCar, DT } from '../../shared/physics/car-step';
import { computeSpec } from '../../shared/physics/spec';
import { VEHICLE_BY_ID } from '../../shared/vehicle-catalog/vehicles';
import { drive, newAutopilot } from '../../shared/race/autopilot';

/** Drive through every gate centre in order, a few metres either side of it. */
function passGate(p: Progress, route: ReturnType<typeof getRoute>, laps: number, gi: number, tick: number) {
  const g = route.gates[gi];
  return advance(p, route, laps, g.x - g.dx * 2, g.z - g.dz * 2, g.x + g.dx * 2, g.z + g.dz * 2, tick);
}

describe('checkpoints and laps', () => {
  const route = getRoute('downtown');

  it('only counts gates crossed forwards and inside their width', () => {
    const g = route.gates[3];
    expect(crossesGate(g, g.x - g.dx, g.z - g.dz, g.x + g.dx, g.z + g.dz)).toBe(true);
    expect(crossesGate(g, g.x + g.dx, g.z + g.dz, g.x - g.dx, g.z - g.dz)).toBe(false); // backwards
    const off = g.halfWidth + 5;
    expect(crossesGate(g, g.x - g.dx - g.dz * off, g.z - g.dz + g.dx * off, g.x + g.dx - g.dz * off, g.z + g.dz + g.dx * off)).toBe(false);
  });

  it('ignores out-of-order gates, so shortcuts do not count', () => {
    const p = newProgress(0);
    passGate(p, route, 2, 0, 1); // start line: lap 1 begins
    expect(passGate(p, route, 2, 5, 2)).toEqual([]);
    expect(p.nextGate).toBe(1);
  });

  it('counts laps and finishes after the configured number', () => {
    const p = newProgress(0);
    let tick = 0;
    passGate(p, route, 2, 0, tick++);
    for (let lap = 0; lap < 2; lap++) for (let gi = 1; gi <= route.gates.length; gi++) passGate(p, route, 2, gi % route.gates.length, (tick += 60));
    expect(p.lap).toBe(2);
    expect(p.finished).toBe(true);
    expect(p.bestLap).toBeGreaterThan(0);
  });

  it('ranks finishers first, then by distance, DNF last', () => {
    const mk = (o: Partial<Progress>) => ({ ...newProgress(0), ...o });
    const order = rank([
      { slot: 1, p: mk({ dnf: true }), distance: 900, joinOrder: 0 },
      { slot: 2, p: mk({}), distance: 500, joinOrder: 1 },
      { slot: 3, p: mk({ finished: true, finishTick: 900 }), distance: 0, joinOrder: 2 },
      { slot: 4, p: mk({ finished: true, finishTick: 800 }), distance: 0, joinOrder: 3 },
      { slot: 5, p: mk({}), distance: 700, joinOrder: 4 },
    ]).map((e) => e.slot);
    expect(order).toEqual([4, 3, 5, 2, 1]);
  });

  it('detects driving the wrong way', () => {
    const i = 40;
    const dx = route.x[i + 2] - route.x[i], dz = route.z[i + 2] - route.z[i];
    expect(wrongWay(route, route.x[i], route.z[i], dx * 5, dz * 5)).toBe(false);
    expect(wrongWay(route, route.x[i], route.z[i], -dx * 5, -dz * 5)).toBe(true);
  });
});

describe('city and routes', () => {
  it('builds the world quickly and deterministically', () => {
    const w = getWorld();
    expect(w.roads.length).toBeGreaterThan(30);
    expect(w.heightAt(0, 0)).toBe(getWorld().heightAt(0, 0));
  });

  it('every route is drivable: no steps or cliffs along the racing line', () => {
    const w = getWorld();
    for (const d of ROUTE_DEFS) {
      const r = getRoute(d.id);
      expect(r.gates.length, d.id).toBeGreaterThan(2);
      expect(r.grid.length, d.id).toBe(20);
      let worst = 0;
      for (let i = 0; i + 1 < r.x.length; i++) {
        const L = Math.hypot(r.x[i + 1] - r.x[i], r.z[i + 1] - r.z[i]);
        if (L < 0.5) continue;
        worst = Math.max(worst, Math.abs(w.heightAt(r.x[i + 1], r.z[i + 1]) - w.heightAt(r.x[i], r.z[i])) / L);
      }
      expect(worst, d.id).toBeLessThan(0.2);
    }
  });

  it.each(['downtown', 'drag', 'coast'])('a bot can complete the %s route', (id) => {
    const w = getWorld();
    const r = getRoute(id);
    const spec = computeSpec(VEHICLE_BY_ID.get('vanta-pulse')!, []);
    const g = r.grid[0];
    const s = createState(g.x, w.heightAt(g.x, g.z) + spec.cgHeight + spec.wheelRadius + 0.2, g.z, g.yaw);
    const p = newProgress(0);
    const ap = newAutopilot();
    for (let t = 0; t < 60 * 240 && !p.finished; t++) {
      const ax = s.p[0], az = s.p[2];
      stepCar(spec, s, drive(ap, r, s, DT), w, false);
      advance(p, r, 1, ax, az, s.p[0], s.p[2], t);
    }
    expect(p.finished).toBe(true);
  });
});
