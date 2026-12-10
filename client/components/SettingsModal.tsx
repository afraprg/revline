import { useState } from 'react';
import { getState, setState, useStore } from '../state/store';
import { ACTION_LABELS, DEFAULT_BINDINGS, type BindAction, type CameraMode, type GraphicsPreset } from '../state/settings';
import { CAMERA_ORDER, CAMERA_LABEL } from '../game/cameras/cameraRig';
import { game } from '../game/Game';
import { keyLabel } from './format';

type Tab = 'graphics' | 'audio' | 'controls' | 'camera';
const PRESET_INFO: Record<GraphicsPreset, string> = {
  low: 'No shadows or post-processing, shorter view distance. For phones and older laptops.',
  medium: 'Shadows, bloom and anti-aliasing. A good default for most laptops.',
  high: 'Ambient occlusion, speed blur, sharper shadows, longer view distance.',
  ultra: 'Full resolution, largest shadow maps, maximum detail and view distance.',
};

export function SettingsModal() {
  const s = useStore((st) => st.settings);
  const [tab, setTab] = useState<Tab>('graphics');
  const [waiting, setWaiting] = useState<BindAction | null>(null);
  const put = (patch: Partial<typeof s>) => setState({ settings: { ...s, ...patch } });

  const rebind = (a: BindAction) => {
    setWaiting(a);
    game.input.capture = (code) => {
      setWaiting(null);
      if (code === 'Escape' && a !== 'menu') return;
      const cur = getState().settings;
      const bindings = { ...cur.bindings };
      // A key can only do one thing: take it away from other actions.
      for (const k of Object.keys(bindings) as BindAction[]) if (k !== a) bindings[k] = bindings[k].filter((c) => c !== code);
      bindings[a] = [code, ...bindings[a].filter((c) => c !== code)].slice(0, 2);
      setState({ settings: { ...cur, bindings } });
    };
  };

  return (
    <div className="modal-back" onClick={() => setState({ settingsOpen: false })}>
      <div className="modal panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <div className="modal-head">
          <h2>Settings</h2>
          <button className="icon-btn" onClick={() => setState({ settingsOpen: false })} aria-label="Close">✕</button>
        </div>
        <div className="tabs">
          {(['graphics', 'audio', 'controls', 'camera'] as Tab[]).map((t) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}
        </div>
        <div className="modal-body">
          {tab === 'graphics' && (
            <>
              <div className="preset-grid">
                {(['low', 'medium', 'high', 'ultra'] as GraphicsPreset[]).map((p) => (
                  <button key={p} className={`preset ${s.graphics === p ? 'on' : ''}`} onClick={() => put({ graphics: p })} data-testid={`preset-${p}`}>
                    <b>{p[0].toUpperCase() + p.slice(1)}</b><small>{PRESET_INFO[p]}</small>
                  </button>
                ))}
              </div>
              <label className="toggle"><input type="checkbox" checked={s.cityLife} onChange={(e) => put({ cityLife: e.target.checked })} data-testid="city-life" /> City life (pedestrians on the pavements)</label>
              <label className="toggle"><input type="checkbox" checked={s.dynamicResolution} onChange={(e) => put({ dynamicResolution: e.target.checked })} data-testid="dynamic-res" /> Dynamic resolution (lower the render scale to hold 60 fps)</label>
              <label className="toggle"><input type="checkbox" checked={s.showFps} onChange={(e) => put({ showFps: e.target.checked })} /> Show performance overlay (F3)</label>
            </>
          )}
          {tab === 'audio' && (
            <div className="sliders">
              <label className="toggle"><input type="checkbox" checked={s.muted} onChange={(e) => put({ muted: e.target.checked })} data-testid="mute" /> Mute all sound</label>
              {(['master', 'engine', 'environment', 'music', 'sfx'] as const).map((k) => (
                <label key={k} className="slider">
                  <span>{k === 'sfx' ? 'Effects' : k[0].toUpperCase() + k.slice(1)}</span>
                  <input type="range" min={0} max={1} step={0.05} value={s.volumes[k]} onChange={(e) => put({ volumes: { ...s.volumes, [k]: Number(e.target.value) } })} />
                  <b>{Math.round(s.volumes[k] * 100)}%</b>
                </label>
              ))}
            </div>
          )}
          {tab === 'controls' && (
            <>
              <div className="seg-row">
                <span>Gearbox</span>
                <div className="seg">
                  <button className={s.transmission === 'auto' ? 'on' : ''} onClick={() => put({ transmission: 'auto' })} data-testid="gearbox-auto">Automatic</button>
                  <button className={s.transmission === 'manual' ? 'on' : ''} onClick={() => put({ transmission: 'manual' })} data-testid="gearbox-manual">Manual</button>
                </div>
              </div>
              <p className="hint">{s.transmission === 'auto'
                ? 'Shifts for you. Hold brake at a standstill to reverse.'
                : `Shift with ${keyLabel(s.bindings.shiftUp[0] ?? 'KeyE')} / ${keyLabel(s.bindings.shiftDown[0] ?? 'KeyQ')} (RB / LB on a pad). Shift down from 1st at a standstill for reverse. Downshifts that would over-rev are refused.`}</p>
              <div className="keys-grid">
                {(Object.keys(ACTION_LABELS) as BindAction[]).map((a) => (
                  <div key={a} className="key-row">
                    <span>{ACTION_LABELS[a]}</span>
                    <button className={`rebind ${waiting === a ? 'waiting' : ''}`} onClick={() => rebind(a)}>
                      {waiting === a ? 'Press a key…' : s.bindings[a].map((k) => <kbd key={k}>{keyLabel(k)}</kbd>)}
                    </button>
                  </div>
                ))}
              </div>
              <button className="btn ghost" onClick={() => put({ bindings: structuredClone(DEFAULT_BINDINGS) })}>Restore default keys</button>
            </>
          )}
          {tab === 'camera' && (
            <>
              <div className="preset-grid">
                {CAMERA_ORDER.map((c: CameraMode) => (
                  <button key={c} className={`preset ${s.camera === c ? 'on' : ''}`} onClick={() => { put({ camera: c }); game.setCamera(c); }}>
                    <b>{CAMERA_LABEL[c]}</b>
                  </button>
                ))}
              </div>
              <div className="sliders">
                {([['distance', 'Chase distance', 0.7, 1.6], ['follow', 'Follow speed', 0.4, 2], ['shake', 'Camera shake', 0, 1.5], ['fov', 'Speed zoom', 0, 1.5]] as const).map(([k, label, min, max]) => (
                  <label key={k} className="slider">
                    <span>{label}</span>
                    <input type="range" min={min} max={max} step={0.05} value={s.cameraFeel[k]} onChange={(e) => put({ cameraFeel: { ...s.cameraFeel, [k]: Number(e.target.value) } })} data-testid={`cam-${k}`} />
                    <b>{Math.round(s.cameraFeel[k] * 100)}%</b>
                  </label>
                ))}
              </div>
              <label className="toggle"><input type="checkbox" checked={s.mirror} onChange={(e) => put({ mirror: e.target.checked })} data-testid="mirror" /> Rear-view mirror (top of the screen, chase and in-car views)</label>
              <button className="btn ghost" onClick={() => put({ cameraFeel: { distance: 1, follow: 1, shake: 1, fov: 1 } })}>Reset camera</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
