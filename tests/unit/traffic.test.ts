import { describe, expect, it } from 'vitest';
import { WorldSim } from '../../server/simulation/world-sim';
import { decodeSnapshot } from '../../shared/protocol/binary';
import { isTrafficSlot, TRAFFIC_DENSITY, trafficLook } from '../../shared/race/traffic';
import { VEHICLE_BY_ID } from '../../shared/vehicle-catalog/vehicles';

function simWithPlayer() {
  const sim = new WorldSim();
  const sp = sim.world.spawns[0];
  sim.spawn(0, 'vanta-pulse', [], sp.x, sp.z, sp.yaw);
  return sim;
}

describe('traffic (server-authoritative)', () => {
  it('spawns out of sight, up to the density, and only on roads', () => {
    const sim = simWithPlayer();
    sim.traffic.setLevel('normal');
    for (let t = 0; t < 60 * 3; t++) sim.step();
    expect(sim.traffic.cars.length).toBe(TRAFFIC_DENSITY.normal);
    const me = sim.cars.get(0)!.state.p;
    for (const c of sim.traffic.cars) {
      // Spawned at least 140 m away; three seconds of driving cannot close more than ~80 m.
      expect(Math.hypot(c.state.p[0] - me[0], c.state.p[2] - me[2])).toBeGreaterThan(60);
      expect(sim.world.roadIndex.nearest(c.state.p[0], c.state.p[2])!.dist).toBeLessThan(8);
    }
  });

  it('drives along its lane and is sent to nearby players in the snapshot', () => {
    const sim = simWithPlayer();
    sim.traffic.setLevel('light');
    for (let t = 0; t < 60; t++) sim.step();
    const c = sim.traffic.cars[0];
    const s0 = c.s;
    for (let t = 0; t < 120; t++) sim.step();
    if (!c.wreck) expect(Math.abs(c.s - s0)).toBeGreaterThan(5);
    const snap = decodeSnapshot(sim.snapshotFor(null, 1, 0));
    expect(snap.cars.filter((x) => isTrafficSlot(x.slot)).length).toBe(sim.traffic.cars.length);
    expect(VEHICLE_BY_ID.has(trafficLook(c.slot).vehicleId)).toBe(true);
  });

  it('can be switched off', () => {
    const sim = simWithPlayer();
    sim.traffic.setLevel('normal');
    for (let t = 0; t < 30; t++) sim.step();
    sim.traffic.setLevel('off');
    for (let t = 0; t < 30; t++) sim.step();
    expect(sim.traffic.cars.length).toBe(0);
  });

  it('is solid: a player driving into a traffic car is stopped and the car is knocked', () => {
    const sim = simWithPlayer();
    sim.traffic.setLevel('light');
    for (let t = 0; t < 30; t++) sim.step();
    const target = sim.traffic.cars[0];
    // Put the player 8 m behind the traffic car, aimed at it, at 25 m/s.
    const me = sim.cars.get(0)!;
    const tq = target.state.q;
    const fx = -2 * (tq[0] * tq[2] + tq[3] * tq[1]), fz = -(1 - 2 * (tq[0] * tq[0] + tq[1] * tq[1]));
    me.state.p = [target.state.p[0] - fx * 8, target.state.p[1], target.state.p[2] - fz * 8];
    me.state.q = [...tq] as typeof me.state.q;
    me.state.v = [fx * 25, 0, fz * 25];
    let hit = false;
    sim.onCollision = () => { hit = true; };
    for (let t = 0; t < 60; t++) sim.step();
    expect(hit).toBe(true);
    expect(target.wreck).toBe(true);
    expect(Math.hypot(me.state.v[0], me.state.v[2])).toBeLessThan(20);
  });
});
