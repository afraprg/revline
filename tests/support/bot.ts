// A headless game client for load tests and integration tests. It speaks the real protocol over a
// real WebSocket: joins a room, buys upgrades, readies up and drives races with the shared
// autopilot, using the server's own-car state from each snapshot. Optional latency, jitter and
// disconnects emulate bad networks. Nothing here is trusted by the server.

import WebSocket from 'ws';
import { TRAFFIC_SLOT_BASE } from '../../shared/race/traffic';
import { NET } from '../../shared/configuration/game';
import { decodeSnapshot, encodeInputs, quantizeInput, MSG_SNAPSHOT, type InputFrame, type Snapshot } from '../../shared/protocol/binary';
import type { Action, ClientMessage, RoomView, ServerMessage, Standing, GameEvent } from '../../shared/protocol/messages';
import { getRoute } from '../../shared/maps/routes';
import { drive, newAutopilot, type Autopilot } from '../../shared/race/autopilot';
import { DT } from '../../shared/physics/car-step';
import { raceDistance } from '../../shared/race/wear';

export interface BotOptions {
  url: string; // ws://host:port/ws
  name: string;
  latencyMs?: number; // one-way
  jitterMs?: number;
  aggression?: number;
  log?: (m: string) => void;
}

export interface BotStats { snapshots: number; bytesIn: number; bytesOut: number; inputsSent: number; rtt: number; reconnects: number; errors: string[] }

export class Bot {
  ws: WebSocket | null = null;
  room: RoomView | null = null;
  session: { invite: string; token: string; playerId: string; slot: number } | null = null;
  standings: Standing[] = [];
  events: GameEvent[] = [];
  last: Snapshot | null = null;
  stats: BotStats = { snapshots: 0, bytesIn: 0, bytesOut: 0, inputsSent: 0, rtt: 0, reconnects: 0, errors: [] };
  private seq = 0;
  private frames: InputFrame[] = [];
  private firstSeq = 1;
  private ap: Autopilot;
  private routeId: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private ping: NodeJS.Timeout | null = null;
  private pending = new Map<string, (m: Extract<ServerMessage, { type: 'ack' }>) => void>();
  private ackId = 0;
  private outClock = 0;
  private inClock = 0;
  private listeners = new Set<() => void>();
  driving = true;
  closed = false;

  constructor(public opts: BotOptions) { this.ap = newAutopilot(opts.aggression ?? 1); }

  private delay(clock: 'out' | 'in') {
    const base = this.opts.latencyMs ?? 0, j = this.opts.jitterMs ?? 0;
    if (!base && !j) return 0;
    // Jitter without reordering (TCP keeps order): never schedule before the previous message.
    const now = performance.now();
    const at = Math.max(now + base + (Math.random() * 2 - 1) * j, clock === 'out' ? this.outClock : this.inClock);
    if (clock === 'out') this.outClock = at; else this.inClock = at;
    return at - now;
  }

  private sendRaw(data: string | ArrayBuffer) {
    const ws = this.ws;
    const go = () => { if (ws && ws.readyState === WebSocket.OPEN) { ws.send(data); this.stats.bytesOut += typeof data === 'string' ? data.length : data.byteLength; } };
    const d = this.delay('out');
    if (d > 0) setTimeout(go, d); else go();
  }

  send(m: ClientMessage) { this.sendRaw(JSON.stringify(m)); }

  /** Open a socket and send `hello`; resolves when the server answers with a session. */
  connect(hello: ClientMessage): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.opts.url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      let settled = false;
      ws.on('open', () => this.send(hello));
      ws.on('message', (data: ArrayBuffer | string, isBinary: boolean) => {
        const handle = () => {
          if (isBinary) this.onBinary(data as ArrayBuffer);
          else {
            const text = data.toString();
            this.stats.bytesIn += text.length;
            const m = JSON.parse(text) as ServerMessage;
            this.onMessage(m);
            if (!settled && m.type === 'session') { settled = true; resolve(); }
            if (!settled && m.type === 'error') { settled = true; reject(new Error(`${m.code}: ${m.error}`)); }
          }
        };
        const d = this.delay('in');
        if (d > 0) setTimeout(handle, d); else handle();
      });
      ws.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
      ws.on('close', () => { if (!settled) { settled = true; reject(new Error('closed before session')); } });
    }).then(() => this.startLoops());
  }

  create() { return this.connect({ type: 'create', name: this.opts.name }); }
  join(invite: string) { return this.connect({ type: 'join', invite, name: this.opts.name }); }

  /** Drop the connection abruptly (no 'leave'), as a network failure would. */
  drop() { this.stopLoops(); this.ws?.terminate(); this.ws = null; }

  /** Reconnect into the same seat with the session token. */
  async reconnect() {
    if (!this.session) throw new Error('no session');
    this.stats.reconnects++;
    this.frames = [];
    await this.connect({ type: 'resume', invite: this.session.invite, token: this.session.token });
  }

  async leave() {
    this.send({ type: 'leave' });
    // Let the (possibly latency-delayed) send queue drain before closing.
    await new Promise((r) => setTimeout(r, Math.max(0, this.outClock - performance.now()) + 50));
    this.close();
  }

  close() { this.closed = true; this.stopLoops(); this.ws?.close(); this.ws = null; }

  act(action: Action, timeoutMs = 5000): Promise<Extract<ServerMessage, { type: 'ack' }>> {
    const id = `b${++this.ackId}`;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`act ${action.kind} timed out`)); }, timeoutMs);
      this.pending.set(id, (m) => { clearTimeout(t); resolve(m); });
      this.send({ type: 'act', id, action });
    });
  }

  /** Wait until `pred` holds (checked whenever a message arrives). */
  until(pred: () => boolean, timeoutMs = 10000, what = 'condition'): Promise<void> {
    if (pred()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const check = () => { if (pred()) { this.listeners.delete(check); clearTimeout(t); resolve(); } };
      const t = setTimeout(() => { this.listeners.delete(check); reject(new Error(`${this.opts.name}: timed out waiting for ${what}`)); }, timeoutMs);
      this.listeners.add(check);
    });
  }

  myStanding() { return this.session ? this.standings.find((s) => s.slot === this.session!.slot) ?? null : null; }

  private notify() { for (const l of [...this.listeners]) l(); }

  private onMessage(m: ServerMessage) {
    switch (m.type) {
      case 'session': this.session = { invite: m.invite, token: m.token, playerId: m.playerId, slot: m.slot }; break;
      case 'room':
        this.room = m;
        if (m.race && m.race.settings.routeId !== this.routeId) { this.routeId = m.race.settings.routeId; this.ap = newAutopilot(this.opts.aggression ?? 1); }
        if (m.phase === 'lobby') this.standings = [];
        break;
      case 'race': this.standings = m.standings; break;
      case 'event': this.events.push(m.event); if (this.events.length > 500) this.events.splice(0, 250); break;
      case 'ack': { const cb = this.pending.get(m.id); if (cb) { this.pending.delete(m.id); cb(m); } break; }
      case 'pong': this.stats.rtt = performance.now() - m.t; break;
      case 'error': this.stats.errors.push(`${m.code}: ${m.error}`); this.opts.log?.(`${this.opts.name} error ${m.code}: ${m.error}`); break;
    }
    this.notify();
  }

  private onBinary(data: ArrayBuffer) {
    this.stats.bytesIn += data.byteLength;
    const u8 = new Uint8Array(data);
    if (u8[0] !== MSG_SNAPSHOT) return;
    this.last = decodeSnapshot(data);
    this.stats.snapshots++;
    this.notify();
  }

  private startLoops() {
    this.stopLoops();
    // 60 Hz input ticks, sent in batches like the browser client.
    let acc = 0, prev = performance.now();
    this.timer = setInterval(() => {
      const now = performance.now();
      acc += now - prev; prev = now;
      while (acc >= DT * 1000) { acc -= DT * 1000; this.tickInput(); }
    }, 8);
    this.ping = setInterval(() => this.send({ type: 'ping', t: performance.now(), rtt: Math.round(this.stats.rtt) }), NET.PING_MS);
  }

  private stopLoops() {
    if (this.timer) clearInterval(this.timer);
    if (this.ping) clearInterval(this.ping);
    this.timer = this.ping = null;
  }

  private tickInput() {
    const own = this.last?.own;
    const race = this.room?.race;
    let f: InputFrame = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false, horn: false, lights: false };
    if (own && race && this.driving) {
      const route = getRoute(race.settings.routeId);
      // The distance left, from the server's standings, lets the bot plan pit stops and its
      // nitrous; the other racers in the snapshot (not traffic) let it pass and defend.
      const mine = this.standings.find((st) => st.slot === this.session?.slot);
      const remaining = mine ? (1 - mine.progress) * raceDistance(route, race.settings.laps) : raceDistance(route, race.settings.laps);
      const rivals = (this.last?.cars ?? [])
        .filter((c) => c.slot !== this.session?.slot && c.slot < TRAFFIC_SLOT_BASE)
        .map((c) => ({ x: c.p[0], z: c.p[2], vx: c.v[0], vz: c.v[2] }));
      const v = drive(this.ap, route, own, DT, { remaining, rivals });
      f = { ...v, horn: false, lights: race.settings.timeOfDay === 'night' || race.settings.timeOfDay === 'sunset' };
    }
    f = quantizeInput(f);
    this.seq++;
    if (!this.frames.length) this.firstSeq = this.seq;
    this.frames.push(f);
    if (this.frames.length >= NET.INPUT_BATCH) {
      this.sendRaw(encodeInputs(this.firstSeq, this.frames));
      this.stats.inputsSent += this.frames.length;
      this.frames = [];
    }
  }
}
