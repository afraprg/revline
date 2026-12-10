import { describe, it, expect } from 'vitest';
import { QualityGovernor, PRESETS, PRESET_ORDER, resolveQuality } from '../../client/game/rendering/quality';
import { presetForTier } from '../../client/state/settings';

/** Feeds the governor `secs` seconds of frames of `ms` each; returns the number of changes. */
function run(g: QualityGovernor, ms: number, secs: number, start = { t: 0 }) {
  let changes = 0;
  const end = start.t + secs * 1000;
  while (start.t < end) { start.t += ms; if (g.push(ms, start.t)) changes++; }
  return changes;
}

describe('graphics presets', () => {
  it('each preset costs at least as much as the one below it', () => {
    for (let i = 1; i < PRESET_ORDER.length; i++) {
      const a = PRESETS[PRESET_ORDER[i - 1]], b = PRESETS[PRESET_ORDER[i]];
      expect(b.pixelRatio).toBeGreaterThanOrEqual(a.pixelRatio);
      expect(b.viewDistance).toBeGreaterThanOrEqual(a.viewDistance);
      expect(b.pedestrians).toBeGreaterThanOrEqual(a.pedestrians);
      expect(b.particles).toBeGreaterThanOrEqual(a.particles);
      expect(b.ao).toBeGreaterThanOrEqual(a.ao);
    }
  });

  it('player options override the preset', () => {
    const p = resolveQuality('high', { shadows: 'off', aa: 'fxaa', pedestrians: 0, viewDistance: 0.5 });
    expect(p.shadows).toBe(false);
    expect(p.aa).toBe('fxaa');
    expect(p.pedestrians).toBe(0);
    expect(p.nearCharacters).toBe(0);
    expect(p.viewDistance).toBe(PRESETS.high.viewDistance * 0.5);
    expect(resolveQuality('high')).toEqual(PRESETS.high);
  });
});

describe('adaptive quality governor', () => {
  it('keeps the resolution when the CPU, not the GPU, is the limit', () => {
    const g = new QualityGovernor();
    g.gpuMs = 5; // the GPU is mostly idle
    run(g, 26, 60);
    expect(g.state.scale).toBe(1);
    expect(g.state.shed).toBe(0);
    expect(g.state.crowd).toBe(0.4);
    const gpu = new QualityGovernor();
    gpu.gpuMs = 24; // the GPU is the limit
    run(gpu, 26, 60);
    expect(gpu.state.scale).toBeLessThan(1);
  });

  it('leaves a machine that holds its target alone', () => {
    const g = new QualityGovernor();
    expect(run(g, 16.7, 60)).toBe(0);
    expect(g.state).toEqual({ scale: 1, crowd: 1, shed: 0 });
  });

  it('steps down render scale first, then crowd, then effects', () => {
    const g = new QualityGovernor();
    const t = { t: 0 };
    run(g, 26, 8, t);
    expect(g.state.scale).toBeLessThan(1);
    expect(g.state.crowd).toBe(1);
    run(g, 26, 40, t);
    expect(g.state.scale).toBe(0.6);
    expect(g.state.crowd).toBe(0.4);
    expect(g.state.shed).toBe(2);
  });

  it('ignores a lone stall but reacts to a machine that is that slow', () => {
    const g = new QualityGovernor();
    const t = { t: 0 };
    run(g, 16.7, 5, t);
    t.t += 900; g.push(900, t.t); // one long frame (tab switch, upload)
    run(g, 16.7, 5, t);
    expect(g.changes).toBe(0);
    // Software rendering: every frame takes ~400 ms.
    run(g, 400, 20, t);
    expect(g.state.scale).toBe(0.6);
  });

  it('does not oscillate on a load just over the edge', () => {
    // Cost scales with render scale: 18.5 ms at full scale, under target once scale is lowered.
    const g = new QualityGovernor();
    let t = 0, changes = 0;
    for (let i = 0; i < 60 * 300; i++) {
      const ms = 6 + 12.5 * g.state.scale * g.state.scale;
      t += ms;
      if (g.push(ms, t)) changes++;
    }
    // A few steps to settle and the odd probe back up, not a change every few seconds.
    expect(changes).toBeLessThan(10);
  });

  it('climbs back once the load goes away', () => {
    const g = new QualityGovernor();
    const t = { t: 0 };
    run(g, 30, 20, t);
    expect(g.state.scale).toBeLessThan(1);
    run(g, 10, 600, t);
    expect(g.state).toEqual({ scale: 1, crowd: 1, shed: 0 });
  });
});

describe('first preset for the hardware', () => {
  it('starts a fast GPU on High with WebGPU and on Medium on the WebGL 2 fallback', () => {
    expect(presetForTier('high', 'webgpu')).toBe('high');
    expect(presetForTier('high', 'webgl2')).toBe('medium');
    expect(presetForTier('mid', 'webgl2')).toBe('medium');
    expect(presetForTier('low')).toBe('low');
    expect(presetForTier('software', 'webgpu')).toBe('low');
  });
});
