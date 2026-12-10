// Duel bench: two bots race in a real server room (collisions on, no traffic) on a circuit. The
// "leader" starts ahead; the "chaser" is quicker (a higher autopilot aggression) and starts a
// moment later. Reports, per run, passes per lap, contacts between the two and the result, so
// racecraft (passing, defending) can be measured.
//
//   npx tsx scripts/duel.ts [--route downtown] [--laps 3] [--delay 1.5] [--aggr 1.12] [--runs 6]
//                           [--defend] [--car vanta-pulse] [--chasecar strada-veloce] [--trace]

import { Room } from '../server/rooms/room';
import { getRoute } from '../shared/maps/routes';
import { raceDistance } from '../shared/race/wear';
import { drive, newAutopilot, type Rival } from '../shared/race/autopilot';
import { DT } from '../shared/physics/car-step';
import { quantizeInput } from '../shared/protocol/binary';
import type { GameEvent, ServerMessage } from '../shared/protocol/messages';

const arg = (n: string, d: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const routeId = arg('route', 'downtown');
const laps = Number(arg('laps', '3'));
const delays = arg('delay', '0.6,1.0,1.4,1.8,2.2,2.6').split(',').map(Number);
const aggr = Number(arg('aggr', '1.12'));
const car = arg('car', 'vanta-pulse');
const chaseCar = arg('chasecar', car);
// Defending is off by default for bots; --defend turns it on for the leader (and the chaser).
const defend = process.argv.includes('--defend');
const trace = process.argv.includes('--trace');
// --blind: the bots are not told about each other (how they raced before racecraft).
const blind = process.argv.includes('--blind');
const route = getRoute(routeId);
const total = raceDistance(route, laps);

import type { VehicleState } from '../shared/physics/vehicle';
import { rotate } from '../shared/math/vec';

/** Whether two cars' ground footprints overlap (separating axis test on 4.5 × 1.9 m boxes). */
function overlap(a: VehicleState, b: VehicleState) {
  const axes = (s: VehicleState) => { const f = rotate(s.q, [0, 0, 1]); const L = Math.hypot(f[0], f[2]) || 1; return [[f[0] / L, f[2] / L], [-f[2] / L, f[0] / L]]; };
  const [fa, ra] = axes(a), [fb, rb] = axes(b);
  const d = [b.p[0] - a.p[0], b.p[2] - a.p[2]];
  const half = [2.25, 0.95];
  const proj = (ax: number[], f: number[], r: number[]) => half[0] * Math.abs(f[0] * ax[0] + f[1] * ax[1]) + half[1] * Math.abs(r[0] * ax[0] + r[1] * ax[1]);
  for (const ax of [fa, ra, fb, rb]) if (Math.abs(d[0] * ax[0] + d[1] * ax[1]) > proj(ax, fa, ra) + proj(ax, fb, rb)) return false;
  return true;
}

const held: number[] = [];
let passes = 0, lastLapPasses = 0, contacts = 0, chaserWins = 0, runs = 0;
for (const delay of delays) {
  const events: GameEvent[] = [];
  // Every event goes to both players: keep the leader's copy only.
  let leadId = '';
  const send = (id: string, m: ServerMessage | ArrayBuffer) => { if (id === leadId && !(m instanceof ArrayBuffer) && m.type === 'event') events.push(m.event); };
  let now = 1e6;
  const room = new Room(send, { now: () => now }, () => 0.5);
  const lead = room.join('Leader'), chase = room.join('Chaser');
  leadId = lead.id;
  for (const p of [lead, chase]) room.connect(p.id);
  room.act(lead.id, { kind: 'garage', garage: { kind: 'vehicle', vehicleId: car } } as never);
  room.act(chase.id, { kind: 'garage', garage: { kind: 'vehicle', vehicleId: chaseCar } } as never);
  room.act(lead.id, { kind: 'settings', settings: { mode: 'circuit', routeId, laps, wear: 'off', traffic: 'off', gridOrder: 'join', collisions: true } } as never);
  room.act(lead.id, { kind: 'start' });
  const bots = [
    { p: lead, ap: newAutopilot(1), seq: 0, wait: 0 },
    { p: chase, ap: newAutopilot(aggr), seq: 0, wait: delay },
  ];
  for (const b of bots) b.ap.defend = defend;
  let leader = -1, racing = 0, touches = 0, touching = false, caught = -1;
  for (let t = 0; t < 60 * 600; t++) {
    const st = room.race?.standings(room.sim.positions(), room.tick) ?? [];
    for (const b of bots) {
      const c = room.sim.cars.get(b.p.slot)!;
      const mine = st.find((x) => x.slot === b.p.slot);
      const rivals: Rival[] = [...room.sim.cars.values()].filter((o) => o.slot !== b.p.slot).map((o) => ({ x: o.state.p[0], z: o.state.p[2], vx: o.state.v[0], vz: o.state.v[2] }));
      let inp = drive(b.ap, route, c.state, DT, { remaining: (1 - (mine?.progress ?? 0)) * total, rivals: blind ? [] : rivals });
      if (room.phase === 'racing' && racing < b.wait * 60) inp = { ...inp, throttle: 0, brake: 0, handbrake: true, nitro: false };
      room.input(b.p.id, ++b.seq, [quantizeInput({ ...inp, horn: false, lights: false })]);
    }
    if (room.phase === 'racing') racing++;
    const tr = process.env.TRACE_FROM ? Number(process.env.TRACE_FROM) : -1;
    if (tr >= 0 && racing / 60 >= tr && racing / 60 <= tr + 3 && racing % 6 === 0) {
      const latOf = (p: number[]) => {
        let bi = 0, bd = Infinity;
        for (let i = 0; i < route.x.length; i++) { const d = (route.x[i] - p[0]) ** 2 + (route.z[i] - p[2]) ** 2; if (d < bd) { bd = d; bi = i; } }
        const j = (bi + 1) % route.x.length, dx = route.x[j] - route.x[bi], dz = route.z[j] - route.z[bi], L = Math.hypot(dx, dz);
        return [route.s[bi] + ((p[0] - route.x[bi]) * dx + (p[2] - route.z[bi]) * dz) / L, ((p[0] - route.x[bi]) * -dz + (p[2] - route.z[bi]) * dx) / L];
      };
      const [l, c] = bots.map((x) => latOf(room.sim.cars.get(x.p.slot)!.state.p));
      console.log(`t ${(racing / 60).toFixed(2)} s ${(l[0] - c[0]).toFixed(1)} m ahead | L lat ${l[1].toFixed(1)} ${bots[0].ap.craft} lane ${bots[0].ap.lane.toFixed(1)} | C lat ${c[1].toFixed(1)} ${bots[1].ap.craft} lane ${bots[1].ap.lane.toFixed(1)}→${bots[1].ap.laneWant.toFixed(1)} pass ${bots[1].ap.passSide}${overlap(...bots.map((x) => room.sim.cars.get(x.p.slot)!.state) as [VehicleState, VehicleState]) ? '  CONTACT' : ''}`);
    }
    if (trace && room.phase === 'racing' && racing % 30 === 0 && st.length === 2) {
      const [L, C] = bots.map((x) => st.find((y) => y.slot === x.p.slot)!);
      const lc = bots.map((x) => `${x.ap.craft.padEnd(6)} lane ${x.ap.lane.toFixed(1).padStart(5)}→${x.ap.laneWant.toFixed(1).padStart(5)} v ${Math.hypot(room.sim.cars.get(x.p.slot)!.state.v[0], room.sim.cars.get(x.p.slot)!.state.v[2]).toFixed(1)}`);
      console.log(`t ${(racing / 60).toFixed(1).padStart(6)}  gap ${((L.progress - C.progress) * total).toFixed(1).padStart(6)} m | L ${lc[0]} | C ${lc[1]}`);
    }
    // Contact: the two cars' footprints (4.5 × 1.9 m boxes) overlap.
    const [sa, sb] = bots.map((x) => room.sim.cars.get(x.p.slot)!.state);
    const near = overlap(sa, sb);
    if (near && !touching && room.phase === 'racing') {
      touches++;
      if (process.argv.includes('--contacts')) {
        const [L, C] = bots.map((x) => st.find((y) => y.slot === x.p.slot)!);
        const d = bots.map((x) => `${x.ap.craft}/${x.ap.lane.toFixed(1)}→${x.ap.laneWant.toFixed(1)} v${Math.hypot(room.sim.cars.get(x.p.slot)!.state.v[0], room.sim.cars.get(x.p.slot)!.state.v[2]).toFixed(1)}`);
        console.log(`  contact t ${(racing / 60).toFixed(1)} gap ${((L.progress - C.progress) * total).toFixed(1)} m  L ${d[0]}  C ${d[1]}`);
      }
    }
    touching = near;
    now += 1000 / 60;
    room.step();
    // A pass: the other car is clearly (8 m) ahead of the one that led.
    if (room.phase === 'racing' && st.length === 2 && !st.some((x) => x.finished)) {
      const [p, q] = [...st].sort((a, b) => b.progress - a.progress);
      if (leader < 0) leader = p.slot;
      // Caught: the trailing car within 15 m of the leader.
      if (caught < 0 && p.slot === leader && (p.progress - q.progress) * total < 15 && racing > 60 * 4) caught = racing;
      if (p.slot !== leader && (p.progress - q.progress) * total > 8) {
        if (caught >= 0) held.push((racing - caught) / 60);
        caught = -1;
        passes++;
        if ((1 - p.progress) * total <= route.length) lastLapPasses++;
        leader = p.slot;
      }
    }
    if (room.phase === 'results' || room.phase === 'finished') break;
  }
  const fin = events.filter((e): e is Extract<GameEvent, { kind: 'finish' }> => e.kind === 'finish');
  const winner = fin.find((e) => e.position === 1)?.slot;
  const gap = fin.length === 2 ? Math.abs(fin[1].time - fin[0].time) / 1000 : NaN;
  contacts += touches;
  if (winner === chase.slot) chaserWins++;
  runs++;
  console.log(`delay ${delay.toFixed(1)}s: ${winner === chase.slot ? 'chaser' : 'leader'} wins by ${gap.toFixed(2)}s`);
}
console.log(`\n${route.name}, ${laps} laps, ${car} leads, ${chaseCar} chases at aggression ${aggr}, defending ${defend ? 'on' : 'off'}: ${runs} runs`);
const avg = held.length ? held.reduce((a, b) => a + b, 0) / held.length : NaN;
console.log(`time from catching (within 15 m) to passing: ${held.length ? `avg ${avg.toFixed(1)}s [${held.map((h) => h.toFixed(1)).join(' ')}]` : 'no passes'}`);
console.log(`lead changes ${passes} (${lastLapPasses} on the last lap), contacts ${contacts}, chaser won ${chaserWins}/${runs}`);
