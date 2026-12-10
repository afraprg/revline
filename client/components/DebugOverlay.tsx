import { useEffect, useRef } from 'react';
import { game } from '../game/Game';
import { getState } from '../state/store';
import { NET } from '../../shared/configuration/game';

export function DebugOverlay() {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const id = setInterval(() => {
      const m = game.metrics;
      const st = getState();
      if (!ref.current) return;
      ref.current.textContent = [
        `FPS        ${m.fps}`,
        `frame      ${m.frameMs} ms (render)`,
        `draw calls ${m.calls}`,
        `triangles  ${(m.triangles / 1000).toFixed(0)}k`,
        `latency    ${m.rtt} ms RTT`,
        `snapshots  ${m.snapshotsPerSec}/s (server ${NET.SNAPSHOT_HZ}/s)`,
        `down       ${m.kbpsIn} kbit/s`,
        `sim        ${NET.SIM_HZ} Hz · tick ${m.serverTick}`,
        `interp     ${m.renderDelayMs} ms behind`,
        `res scale  ${Math.round(m.renderScale * 100)}%`,
        `pending in ${m.pendingInputs}`,
        `corrections ${m.corrections} (last ${m.lastCorrection} m)`,
        `cars       ${m.cars} · players ${st.room?.players.length ?? 0}`,
        `preset     ${st.settings.graphics}`,
      ].join('\n');
    }, 250);
    return () => clearInterval(id);
  }, []);
  return <pre className="debug" ref={ref} />;
}
