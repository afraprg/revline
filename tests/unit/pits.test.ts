import { describe, expect, it } from 'vitest';
import { Room } from '../../server/rooms/room';
import { getRoute, inPitBox, ROUTE_DEFS } from '../../shared/maps/routes';
import { getWorld } from '../../shared/maps/world';
import { PIT } from '../../shared/configuration/game';
import { limpSpeed, wearDistance, raceDistance } from '../../shared/race/wear';
import { drive, newAutopilot } from '../../shared/race/autopilot';
import { DT } from '../../shared/physics/car-step';
import { quantizeInput, type InputFrame } from '../../shared/protocol/binary';
import type { GameEvent, ServerMessage } from '../../shared/protocol/messages';

const fakeClock = () => { let t = 1_000_000; return { now: () => t, advance: (ms: number) => { t += ms; } }; };

describe('pit stops', () => {
  it('every circuit has a pit box on the road; sprints have none', () => {
    const w = getWorld();
    for (const d of ROUTE_DEFS) {
      const r = getRoute(d.id);
      if (!d.loop) { expect(r.pit).toBeNull(); continue; }
      expect(r.pit).not.toBeNull();
      const p = r.pit!;
      expect(w.surfaceAt(p.x, p.z)).toBe(1);
      expect(w.surfaceAt(p.x + p.dx * p.halfLen, p.z + p.dz * p.halfLen)).toBe(1);
      expect(w.surfaceAt(p.x - p.dx * p.halfLen, p.z - p.dz * p.halfLen)).toBe(1);
      expect(inPitBox(p, p.x, p.z)).toBe(true);
      expect(inPitBox(p, p.x + p.dz * 4, p.z - p.dx * 4)).toBe(false);
    }
  });

  it('one-stop races size each stint to half the laps (rounded up), only where a stop is possible', () => {
    const downtown = getRoute('downtown');
    expect(wearDistance('circuit', downtown, 3, 'one-stop')).toBeCloseTo(downtown.length * 2 * 1.1);
    expect(wearDistance('circuit', downtown, 4, 'one-stop')).toBeCloseTo(downtown.length * 2 * 1.1);
    expect(wearDistance('circuit', downtown, 1, 'one-stop')).toBeCloseTo(raceDistance(downtown, 1));
    expect(wearDistance('sprint', getRoute('coast'), 1, 'one-stop')).toBeCloseTo(getRoute('coast').length);
    expect(wearDistance('circuit', downtown, 3, 'off')).toBe(0);
    expect(wearDistance('drag', getRoute('drag'), 1, 'on')).toBe(0);
  });

  it('stopping in the box refuels and changes tyres; throttle leaves early once the jacks are down', () => {
    const events: GameEvent[] = [];
    const send = (_id: string, m: ServerMessage | ArrayBuffer) => { if (!(m instanceof ArrayBuffer) && m.type === 'event') events.push(m.event); };
    const clock = fakeClock();
    const room = new Room(send, clock, () => 0.5);
    const p = room.join('Pitter');
    room.connect(p.id);
    room.act(p.id, { kind: 'settings', settings: { mode: 'circuit', routeId: 'downtown', laps: 3, wear: 'one-stop', traffic: 'off' } } as never);
    room.act(p.id, { kind: 'start' });
    for (let i = 0; i < 60 * 12 && room.phase !== 'racing'; i++) { clock.advance(1000 / 60); room.step(); }
    expect(room.phase).toBe('racing');
    const car = room.sim.cars.get(p.slot)!;
    expect(car.state.raceLen).toBeCloseTo(getRoute('downtown').length * 2 * 1.1);
    expect(car.state.limp * 3.6).toBeCloseTo(45); // Downtown: the default limp-mode limit
    expect(limpSpeed(getRoute('grandloop')) * 3.6).toBeCloseTo(60);

    const pit = getRoute('downtown').pit!;
    const service = (fuel: number, wear: number, leaveAfter: number | null) => {
      room.sim.teleport(p.slot, pit.x, pit.z, Math.atan2(-pit.dx, -pit.dz));
      car.state.fuel = fuel; car.state.wear = wear;
      events.length = 0;
      let seq = car.lastSeq;
      for (let i = 0; i < 60 * 15; i++) {
        const inPit = car.state.pit;
        const throttle = leaveAfter !== null && inPit >= leaveAfter ? 1 : 0;
        const f: InputFrame = quantizeInput({ throttle, brake: throttle ? 0 : 1, steer: 0, handbrake: false, nitro: false, horn: false, lights: false });
        room.input(p.id, ++seq, [f]);
        clock.advance(1000 / 60);
        room.step();
        if (events.some((e) => e.kind === 'pit-out')) break;
      }
      return events;
    };

    // A full service: 0.3 fuel needs 0.7 × FUEL_TIME; worn tyres are done meanwhile.
    const ev = service(0.3, 0.6, null);
    expect(ev.find((e) => e.kind === 'pit-in')).toBeTruthy();
    const out = ev.find((e) => e.kind === 'pit-out') as Extract<GameEvent, { kind: 'pit-out' }>;
    expect(out).toBeTruthy();
    expect(out.time).toBeGreaterThan(0.7 * PIT.FUEL_TIME - 0.2);
    expect(out.time).toBeLessThan(0.7 * PIT.FUEL_TIME + 0.5);
    expect(car.state.fuel).toBe(1);
    expect(car.state.wear).toBe(0);
    expect(car.state.pit).toBe(0);

    // Sitting on in the box does not start another stop; the car has to leave and come back.
    for (let i = 0; i < 60; i++) { clock.advance(1000 / 60); room.step(); }
    expect(car.state.pit).toBe(0);

    // Leaving early keeps what was filled so far.
    room.sim.teleport(p.slot, pit.x + pit.dz * 30, pit.z - pit.dx * 30, 0);
    room.step();
    const ev2 = service(0.1, 0.9, PIT.MIN_TIME);
    const out2 = ev2.find((e) => e.kind === 'pit-out') as Extract<GameEvent, { kind: 'pit-out' }>;
    expect(out2.time).toBeLessThan(PIT.MIN_TIME + 0.3);
    expect(car.state.fuel).toBeGreaterThan(0.35);
    expect(car.state.fuel).toBeLessThan(0.5);
    expect(car.state.wear).toBeGreaterThan(0.2);
    expect(car.state.wear).toBeLessThan(0.9 - PIT.MIN_TIME / PIT.TYRE_TIME + 0.05);
  });

  it('a bot makes one stop in a one-stop race, through the real room, and finishes without running dry', () => {
    const events: GameEvent[] = [];
    const send = (_id: string, m: ServerMessage | ArrayBuffer) => { if (!(m instanceof ArrayBuffer) && m.type === 'event') events.push(m.event); };
    const clock = fakeClock();
    const room = new Room(send, clock, () => 0.5);
    const p = room.join('Bot');
    room.connect(p.id);
    const laps = 2;
    room.act(p.id, { kind: 'settings', settings: { mode: 'circuit', routeId: 'downtown', laps, wear: 'one-stop', traffic: 'off' } } as never);
    room.act(p.id, { kind: 'start' });
    const route = getRoute('downtown');
    const car = room.sim.cars.get(p.slot)!;
    const ap = newAutopilot();
    let seq = 0, minFuel = 1, finished = false;
    for (let t = 0; t < 60 * 300 && !finished; t++) {
      const st = room.race?.standings(room.sim.positions(), room.tick).find((x) => x.slot === p.slot);
      const remaining = (1 - (st?.progress ?? 0)) * raceDistance(route, laps);
      const f = quantizeInput({ ...drive(ap, route, car.state, DT, { remaining }), horn: false, lights: false });
      room.input(p.id, ++seq, [f]);
      clock.advance(1000 / 60);
      room.step();
      minFuel = Math.min(minFuel, car.state.fuel);
      finished = events.some((e) => e.kind === 'finish' && e.slot === p.slot);
    }
    expect(finished).toBe(true);
    expect(events.filter((e) => e.kind === 'pit-in').length).toBe(1);
    expect(events.filter((e) => e.kind === 'pit-out').length).toBe(1);
    expect(minFuel).toBeGreaterThan(0);
  });
});
