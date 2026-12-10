// Load test: 20 headless clients join one room over real WebSockets, buy upgrades, ready up and
// race a full event with simulated latency, jitter and mid-race disconnects/reconnects.
//
//   npm run loadtest                       # in-process server on a free port
//   npm run loadtest -- --url ws://localhost:8080/ws --bots 20 --latency 60 --jitter 25
//
// Options: --bots N (default 20), --route id (downtown), --laps N (1), --latency ms (40),
//          --jitter ms (15), --drops N bots that drop and reconnect mid-race (3), --url ws://…,
//          --traffic off|light|normal (light), --wear off|on|one-stop (on)

import { createGameServer } from '../server/networking/server';
import { getWorld } from '../shared/maps/world';
import { Bot } from '../tests/support/bot';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args.set(a.slice(2), process.argv[i + 1]?.startsWith('--') || process.argv[i + 1] === undefined ? 'true' : process.argv[++i]);
}
const num = (k: string, d: number) => (args.has(k) ? Number(args.get(k)) : d);
const BOTS = num('bots', 20), LAPS = num('laps', 1), LAT = num('latency', 40), JIT = num('jitter', 15), DROPS = num('drops', 3);
const ROUTE = args.get('route') ?? 'downtown';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = performance.now();
const stamp = () => `${((performance.now() - t0) / 1000).toFixed(1)}s`.padStart(7);
const say = (m: string) => console.log(`${stamp()}  ${m}`);

async function main() {
  let url = args.get('url');
  let server: ReturnType<typeof createGameServer> | null = null;
  if (!url) {
    getWorld();
    server = createGameServer({ port: 0, host: '127.0.0.1' });
    const port = await server.listen();
    url = `ws://127.0.0.1:${port}/ws`;
    say(`in-process server on ${url}`);
  }

  const bots: Bot[] = [];
  const host = new Bot({ url, name: 'Host Bot', latencyMs: LAT, jitterMs: JIT });
  await host.create();
  bots.push(host);
  const invite = host.session!.invite;
  say(`room ${invite.slice(0, 6)}… created`);
  const joinStart = performance.now();
  await Promise.all(Array.from({ length: BOTS - 1 }, async (_, i) => {
    const b = new Bot({ url: url!, name: `Bot ${String(i + 2).padStart(2, '0')}`, latencyMs: LAT, jitterMs: JIT, aggression: 0.85 + Math.random() * 0.2 });
    await b.join(invite);
    bots.push(b);
  }));
  await host.until(() => host.room?.players.length === BOTS, 10000, 'all players');
  say(`${BOTS} players joined in ${Math.round(performance.now() - joinStart)} ms`);

  // Over-the-budget purchase must be refused by the server.
  const vehicles = ['vanta-pulse', 'orion-sabre', 'hakuto-ryu', 'brava-stallion', 'strada-veloce', 'nimbus-aero'];
  await Promise.all(bots.map(async (b, i) => {
    await b.act({ kind: 'garage', garage: { kind: 'vehicle', vehicleId: vehicles[i % vehicles.length] } }).catch(() => undefined);
    await b.act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'ecu' } }).catch(() => undefined);
    await b.act({ kind: 'ready', ready: true });
  }));
  const refused = await host.act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'definitely-not-real' } });
  say(`garage done; bogus purchase ${refused.ok ? 'ACCEPTED (bug!)' : `refused (${refused.code})`}`);

  const set = await host.act({ kind: 'settings', settings: { mode: 'circuit', routeId: ROUTE, laps: LAPS, collisions: true, traffic: (args.get('traffic') ?? 'light') as 'off' | 'light' | 'normal', wear: (args.get('wear') ?? 'on') as 'off' | 'on' | 'one-stop' } });
  if (!set.ok) throw new Error(`settings refused: ${set.error}`);
  const start = await host.act({ kind: 'start' });
  if (!start.ok) throw new Error(`start refused: ${start.error}`);
  await host.until(() => host.room?.phase === 'racing', 15000, 'racing');
  say(`race started: ${ROUTE}, ${LAPS} lap(s), ${BOTS} cars, latency ${LAT}±${JIT} ms`);

  const raceStart = performance.now();
  const snaps0 = bots.map((b) => b.stats.snapshots);
  const bytes0 = bots.map((b) => b.stats.bytesIn);
  // Some bots drop and reconnect mid-race.
  const droppers = bots.slice(1, 1 + DROPS);
  setTimeout(async () => {
    for (const b of droppers) b.drop();
    say(`${droppers.length} bots dropped their connection`);
    await sleep(3000);
    await Promise.all(droppers.map((b) => b.reconnect()));
    say(`${droppers.length} bots reconnected into their seats`);
  }, 15000);

  let lastReport = performance.now();
  const timeout = 60_000 * (4 + LAPS * 2);
  while (host.room?.phase === 'racing' || host.room?.phase === 'countdown') {
    await sleep(1000);
    if (performance.now() - lastReport > 10000) {
      lastReport = performance.now();
      const done = host.standings.filter((s) => s.finished || s.dnf).length;
      const lead = host.standings[0];
      say(`racing… finished ${done}/${BOTS}, leader progress ${Math.round((lead?.progress ?? 0) * 100)}%` + (server ? `, server tick ${server.stats.tickMs.toFixed(2)} ms avg / ${server.stats.maxTickMs.toFixed(2)} ms max` : ''));
    }
    if (performance.now() - raceStart > timeout) { say('timeout; ending race'); await host.act({ kind: 'lobby' }); break; }
  }
  const secs = (performance.now() - raceStart) / 1000;
  await host.until(() => !!host.room?.results, 15000, 'results').catch(() => undefined);
  const results = host.room?.results ?? [];
  const fin = results.filter((r) => !r.dnf).length;
  const snapRates = bots.map((b, i) => (b.stats.snapshots - snaps0[i]) / secs);
  const kbps = bots.map((b, i) => ((b.stats.bytesIn - bytes0[i]) * 8) / 1000 / secs);
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  console.log('\n──────── load test summary ────────');
  console.log(`players            ${BOTS} (latency ${LAT}±${JIT} ms, ${DROPS} reconnects)`);
  console.log(`race               ${ROUTE}, ${LAPS} lap(s), ${secs.toFixed(0)} s`);
  console.log(`finished           ${fin}/${results.length} (${results.length - fin} DNF)`);
  // Pit stops, from the host's event feed (every client sees every event).
  const pitOuts = host.events.filter((e): e is Extract<typeof e, { kind: 'pit-out' }> => e.kind === 'pit-out');
  const stoppers = new Set(pitOuts.map((e) => e.slot)).size;
  console.log(`pit stops          ${pitOuts.length} by ${stoppers} car(s)${pitOuts.length ? `, ${avg(pitOuts.map((e) => e.time)).toFixed(1)} s avg` : ''} (wear ${args.get('wear') ?? 'on'})`);
  console.log(`winner             ${results[0] ? `${results[0].name} ${(((results[0].time ?? 0) / 1000)).toFixed(2)} s` : '-'}`);
  console.log(`snapshots/s/client ${avg(snapRates).toFixed(1)} (min ${Math.min(...snapRates).toFixed(1)})`);
  console.log(`downstream/client  ${avg(kbps).toFixed(1)} kbit/s`);
  console.log(`rtt (bots)         ${avg(bots.map((b) => b.stats.rtt)).toFixed(0)} ms avg`);
  if (server) console.log(`server tick        ${server.stats.tickMs.toFixed(2)} ms avg, ${server.stats.maxTickMs.toFixed(2)} ms max (budget ${(1000 / 60).toFixed(1)} ms)`);
  const errs = bots.flatMap((b) => b.stats.errors);
  console.log(`errors             ${errs.length ? errs.slice(0, 5).join('; ') : 'none'}`);
  for (const b of bots) b.close();
  await server?.close();
  process.exit(fin > 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
