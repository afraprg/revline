import { describe, expect, it } from 'vitest';
import { decodeInputs, decodeSnapshot, encodeInputs, encodeSnapshot, quantizeInput, DecodeError, type InputFrame } from '../../shared/protocol/binary';
import { createState } from '../../shared/physics/vehicle';
import { TokenBucket, cleanName, isInvite, isToken, originAllowed, secureId } from '../../server/security/security';
import type { IncomingMessage } from 'node:http';

const frame = (o: Partial<InputFrame> = {}): InputFrame => ({ throttle: 0.5, brake: 0, steer: -0.25, handbrake: false, nitro: true, horn: false, lights: true, ...o });

describe('binary protocol', () => {
  it('round-trips input batches exactly as quantised', () => {
    const frames = [frame(), frame({ throttle: 1, steer: 1, handbrake: true }), frame({ brake: 0.33, steer: -1 })];
    const out = decodeInputs(encodeInputs(41, frames), 8);
    expect(out.firstSeq).toBe(41);
    expect(out.frames).toEqual(frames.map(quantizeInput));
  });

  it('rejects malformed and oversized input packets', () => {
    const buf = new Uint8Array(encodeInputs(1, [frame(), frame()]));
    expect(() => decodeInputs(buf.slice(0, 7), 8)).toThrow(DecodeError);
    expect(() => decodeInputs(encodeInputs(1, Array.from({ length: 9 }, () => frame())), 8)).toThrow(DecodeError);
    const bad = buf.slice(); bad[0] = 99;
    expect(() => decodeInputs(bad, 8)).toThrow(DecodeError);
  });

  it('round-trips snapshots with the receiver\'s own full state', () => {
    const own = createState(10, 2, -30, 0.7);
    own.v = [3, 0, -4];
    const snap = decodeSnapshot(encodeSnapshot(1234, 99, [{
      slot: 3, flags: 1, p: [1.5, 2, -3], q: [0, 0.2, 0, 0.98], v: [10, 0, -2], w: [0, 0.4, 0],
      steer: 0.3, throttle: 1, rpm: 6200, gear: 3, nitro: 0.5, damage: 0.1, boost: 0.2,
    }], own));
    expect(snap.tick).toBe(1234);
    expect(snap.ack).toBe(99);
    expect(snap.cars[0].slot).toBe(3);
    expect(snap.cars[0].p[0]).toBeCloseTo(1.5, 2);
    expect(snap.cars[0].gear).toBe(3);
    expect(snap.own!.p[2]).toBeCloseTo(-30, 4);
    expect(snap.own!.v[2]).toBeCloseTo(-4, 4);
  });
});

describe('security helpers', () => {
  it('generates unguessable ids that pass validation', () => {
    const a = secureId(16), b = secureId(24);
    expect(isInvite(a)).toBe(true);
    expect(isToken(b)).toBe(true);
    expect(a).not.toBe(secureId(16));
    expect(isInvite('../../etc/passwd')).toBe(false);
    expect(isToken({})).toBe(false);
  });

  it('sanitises display names', () => {
    expect(cleanName('  Nova   <b>Racer</b> ')).toBe('Nova bRacer/b');
    expect(cleanName('x'.repeat(50)).length).toBeLessThanOrEqual(18);
    expect(() => cleanName('a')).toThrow();
    expect(() => cleanName(42)).toThrow();
  });

  it('rate-limits with a token bucket', () => {
    let now = 0;
    const b = new TokenBucket(10, 5, () => now);
    for (let i = 0; i < 5; i++) expect(b.take()).toBe(true);
    expect(b.take()).toBe(false);
    now += 500;
    expect(b.take()).toBe(true);
  });

  it('only accepts WebSocket origins of this server or its public URL', () => {
    const req = (origin: string | undefined, host = 'localhost:8080') => ({ headers: { origin, host } }) as unknown as IncomingMessage;
    expect(originAllowed(req('http://localhost:8080'), null)).toBe(true);
    expect(originAllowed(req('https://evil.example'), null)).toBe(false);
    expect(originAllowed(req('https://abc.ngrok-free.app'), 'https://abc.ngrok-free.app')).toBe(true);
    expect(originAllowed(req('not a url'), null)).toBe(false);
  });

  it('carries the manual gearbox and requested gear (reverse too) in the input flags', () => {
    const base = { throttle: 1, brake: 0, steer: 0, handbrake: true, nitro: false, horn: false, lights: true };
    const frames: InputFrame[] = [{ ...base }, { ...base, manual: true, gear: 3 }, { ...base, manual: true, gear: -1 }, { ...base, manual: true, gear: 7 }];
    const out = decodeInputs(encodeInputs(1, frames), 8);
    expect(out.frames.map((f) => [f.manual ?? false, f.gear, f.handbrake, f.lights])).toEqual([[false, undefined, true, true], [true, 3, true, true], [true, -1, true, true], [true, 7, true, true]]);
    expect(quantizeInput(frames[2]).gear).toBe(-1);
  });
});
