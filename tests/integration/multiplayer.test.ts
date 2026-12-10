// End-to-end multiplayer over real WebSockets against an in-process server: 20 simulated clients
// join one room, the host manages it, everyone races, some reconnect, and the server enforces its
// rules (capacity, host-only actions, budget, locking, tokens) throughout.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createGameServer, type GameServer } from '../../server/networking/server';
import { getWorld } from '../../shared/maps/world';
import { LIMITS } from '../../shared/configuration/game';
import { Bot } from '../support/bot';

let server: GameServer;
let url = '';
let httpUrl = '';
const bots: Bot[] = [];
const bot = (name: string, o: Partial<ConstructorParameters<typeof Bot>[0]> = {}) => {
  const b = new Bot({ url, name, ...o });
  bots.push(b);
  return b;
};

beforeAll(async () => {
  getWorld();
  server = createGameServer({ port: 0, host: '127.0.0.1' });
  const port = await server.listen();
  url = `ws://127.0.0.1:${port}/ws`;
  httpUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  for (const b of bots) b.close();
  await server.close();
});

describe('rooms', () => {
  let host: Bot;
  let invite = '';
  const guests: Bot[] = [];

  it('serves health and security headers', async () => {
    const res = await fetch(`${httpUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('creates a private room with an unguessable invite', async () => {
    host = bot('Host');
    await host.create();
    invite = host.session!.invite;
    expect(invite).toMatch(/^[\w-]{16,32}$/);
    expect(host.room!.hostId).toBe(host.session!.playerId);
    expect(host.room!.inviteUrl).toContain(`/r/${invite}`);
  });

  it('admits 19 more players (20 total) and refuses the 21st', async () => {
    await Promise.all(Array.from({ length: LIMITS.MAX_PLAYERS - 1 }, async (_, i) => {
      const b = bot(`Guest ${i + 1}`, { latencyMs: 20 + (i % 5) * 15, jitterMs: 10 });
      await b.join(invite);
      guests.push(b);
    }));
    await host.until(() => host.room!.players.length === 20, 5000, '20 players');
    const extra = bot('Too Late');
    await expect(extra.join(invite)).rejects.toThrow(/full/);
  });

  it('refuses a duplicate name and an unknown invite', async () => {
    // Make room first so the name check (not capacity) is what fails.
    const leaving = guests.pop()!;
    await leaving.leave();
    await host.until(() => host.room!.players.length === 19, 5000, 'leave');
    await expect(bot('host').join(invite)).rejects.toThrow(/name-taken/);
    await expect(bot('Nobody').join('AAAAAAAAAAAAAAAAAAAAAA')).rejects.toThrow(/not-found|bad-invite|gone/);
  });

  it('only lets the host change settings, kick and start', async () => {
    const g = guests[0];
    expect((await g.act({ kind: 'settings', settings: { laps: 5 } })).code).toBe('not-host');
    expect((await g.act({ kind: 'start' })).code).toBe('not-host');
    expect((await g.act({ kind: 'kick', playerId: host.session!.playerId })).code).toBe('not-host');
    const victim = guests.pop()!;
    const res = await host.act({ kind: 'kick', playerId: victim.session!.playerId });
    expect(res.ok).toBe(true);
    await victim.until(() => victim.events.some((e) => e.kind === 'kicked'), 5000, 'kicked event');
    await host.until(() => host.room!.players.length === 18, 5000, 'kick applied');
  });

  it('validates garage purchases on the server, including the budget', async () => {
    const g = guests[1];
    expect((await g.act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'engine' } })).ok).toBe(true);
    expect((await g.act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'turbo' } })).ok).toBe(true);
    expect((await g.act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'nitrous' } })).ok).toBe(true);
    expect((await g.act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'racing-tires' } })).ok).toBe(true);
    const over = await g.act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'brakes' } });
    expect(over.ok).toBe(false);
    expect(over.code).toBe('budget');
    // A client cannot simply claim money: unknown fields and actions are ignored or refused.
    g.send({ type: 'act', id: 'x1', action: { kind: 'garage', garage: { kind: 'buy', upgrade: 'brakes' }, balance: 1e9 } as never });
    await g.until(() => true, 10);
    await host.until(() => host.room!.players.find((p) => p.id === g.session!.playerId)!.cost.remaining === 200, 3000, 'cost');
    expect((await g.act({ kind: 'grant-money' } as never)).code).toBe('bad-action');
  });

  it('runs a full drag race with 18 cars: lock, reconnect, finish, results, restart, lobby', async () => {
    const all = [host, ...guests];
    expect((await host.act({ kind: 'settings', settings: { mode: 'drag', routeId: 'drag', laps: 1 } })).ok).toBe(true);
    await Promise.all(all.map((b) => b.act({ kind: 'ready', ready: true })));
    expect((await host.act({ kind: 'start' })).ok).toBe(true);
    await host.until(() => host.room!.phase === 'countdown' || host.room!.phase === 'racing', 5000, 'countdown');
    expect(host.room!.locked).toBe(true);

    // Locked: nobody new can join and cars cannot change mid-race.
    await expect(bot('Latecomer').join(invite)).rejects.toThrow(/locked/);
    expect((await guests[2].act({ kind: 'garage', garage: { kind: 'buy', upgrade: 'ecu' } })).code).toBe('locked');

    await host.until(() => host.room!.phase === 'racing', 15000, 'racing');
    // A player drops mid-race and comes back into the same seat with their token.
    const d = guests[3];
    const slot = d.session!.slot;
    d.drop();
    await new Promise((r) => setTimeout(r, 1500));
    await d.reconnect();
    expect(d.session!.slot).toBe(slot);
    // A stolen/garbled token is useless.
    const thief = bot('Thief');
    await expect(thief.connect({ type: 'resume', invite, token: 'x'.repeat(43) })).rejects.toThrow(/bad-session/);

    // Snapshots stream at ~20 Hz to everyone.
    const before = host.stats.snapshots;
    await new Promise((r) => setTimeout(r, 2000));
    expect(host.stats.snapshots - before).toBeGreaterThanOrEqual(34);

    await host.until(() => host.room!.phase === 'results' || host.room!.phase === 'finished', 120000, 'race end');
    await host.until(() => !!host.room!.results, 15000, 'results');
    const results = host.room!.results!;
    expect(results.length).toBe(all.length);
    const finishers = results.filter((r) => !r.dnf);
    expect(finishers.length).toBeGreaterThanOrEqual(all.length - 2);
    // Positions are 1..n and finish times ascend.
    expect(results.map((r) => r.position)).toEqual(results.map((_, i) => i + 1));
    for (let i = 1; i < finishers.length; i++) expect(finishers[i].time!).toBeGreaterThanOrEqual(finishers[i - 1].time!);

    expect((await host.act({ kind: 'restart' })).ok).toBe(true);
    await host.until(() => host.room!.phase === 'countdown', 5000, 'restart countdown');
    expect((await host.act({ kind: 'lobby' })).ok).toBe(true);
    await host.until(() => host.room!.phase === 'lobby' && !host.room!.locked, 5000, 'lobby');
    expect(server.stats.maxTickMs).toBeLessThan(16);
  }, 180_000);

  it('reports a busy port instead of crashing', async () => {
    const port = Number(new URL(httpUrl).port);
    const second = createGameServer({ port, host: '127.0.0.1' });
    await expect(second.listen()).rejects.toMatchObject({ code: 'EADDRINUSE' });
    await second.close().catch(() => undefined);
  });

  it('drops malformed traffic without crashing the server', async () => {
    const ws = new WebSocket(url);
    await new Promise((r) => ws.once('open', r));
    const errors: string[] = [];
    ws.on('message', (d, bin) => { if (!bin) errors.push(JSON.parse(d.toString()).code); });
    ws.send('{not json');
    ws.send(JSON.stringify({ type: 'create', name: 123 }));
    ws.send(Buffer.from([1, 0, 0, 0, 1, 200]));
    await new Promise((r) => setTimeout(r, 300));
    ws.close();
    expect(errors).toContain('bad-json');
    const res = await fetch(`${httpUrl}/healthz`);
    expect(res.status).toBe(200);
  });
});
