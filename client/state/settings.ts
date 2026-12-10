// Local player settings (graphics, audio, controls), persisted in localStorage.

export type GraphicsPreset = 'low' | 'medium' | 'high' | 'ultra';
export type CameraMode = 'chase' | 'close' | 'hood' | 'cockpit' | 'cinematic';
export type BindAction =
  | 'throttle' | 'brake' | 'left' | 'right' | 'handbrake' | 'nitro' | 'shiftUp' | 'shiftDown' | 'camera' | 'horn' | 'lights' | 'lookback' | 'reset' | 'map' | 'menu' | 'debug';

export interface Settings {
  graphics: GraphicsPreset;
  /** Lower the render resolution automatically to hold the frame rate. */
  dynamicResolution: boolean;
  volumes: { master: number; engine: number; environment: number; music: number; sfx: number };
  muted: boolean;
  bindings: Record<BindAction, string[]>;
  camera: CameraMode;
  /** Chase camera feel: distance and shake are multipliers, follow is how quickly it swings behind the car. */
  cameraFeel: { distance: number; follow: number; shake: number; fov: number };
  showFps: boolean;
  /** Decorative street life (pedestrians). Client only; traffic is a room setting. */
  cityLife: boolean;
  /** Gearbox: automatic (brake at a standstill to reverse) or manual (shift up/down yourself). */
  transmission: 'auto' | 'manual';
  /** Rear-view mirror at the top of the screen while driving. */
  mirror: boolean;
  units: 'kmh';
  touchSteering: 'buttons';
}

export const DEFAULT_BINDINGS: Record<BindAction, string[]> = {
  throttle: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  nitro: ['ShiftLeft', 'ShiftRight'],
  shiftUp: ['KeyE'],
  shiftDown: ['KeyQ'],
  camera: ['KeyC'],
  horn: ['KeyH'],
  lights: ['KeyL'],
  lookback: ['KeyB'],
  reset: ['KeyR'],
  map: ['KeyM'],
  menu: ['Escape'],
  debug: ['F3', 'Backquote'],
};

export const ACTION_LABELS: Record<BindAction, string> = {
  throttle: 'Accelerate', brake: 'Brake / reverse', left: 'Steer left', right: 'Steer right', handbrake: 'Handbrake',
  nitro: 'Nitrous', shiftUp: 'Shift up (manual)', shiftDown: 'Shift down (manual)', camera: 'Change camera', horn: 'Horn', lights: 'Headlights', lookback: 'Look back', reset: 'Reset vehicle',
  map: 'Full map', menu: 'Menu', debug: 'Debug overlay',
};

function detectPreset(): GraphicsPreset {
  if (typeof navigator === 'undefined') return 'medium';
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && innerWidth < 1100);
  if (mobile) return 'low';
  // Software rendering (no GPU, remote desktops, some VMs) can only cope with the lightest preset.
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = info ? String(gl!.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    if (/swiftshader|llvmpipe|software|basic render/i.test(name)) return 'low';
  } catch { /* fall through */ }
  const cores = navigator.hardwareConcurrency ?? 4;
  return cores >= 8 ? 'high' : 'medium';
}

const KEY = 'revline:settings:v1';

export function loadSettings(): Settings {
  const base: Settings = {
    graphics: detectPreset(),
    dynamicResolution: true,
    volumes: { master: 0.8, engine: 0.8, environment: 0.6, music: 0.4, sfx: 0.8 },
    muted: false,
    bindings: structuredClone(DEFAULT_BINDINGS),
    camera: 'chase',
    cameraFeel: { distance: 1, follow: 1, shake: 1, fov: 1 },
    showFps: false,
    cityLife: true,
    transmission: 'auto',
    mirror: false,
    units: 'kmh',
    touchSteering: 'buttons',
  };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const s = JSON.parse(raw) as Partial<Settings>;
    return { ...base, ...s, volumes: { ...base.volumes, ...s.volumes }, bindings: { ...base.bindings, ...s.bindings }, cameraFeel: { ...base.cameraFeel, ...s.cameraFeel } };
  } catch {
    return base;
  }
}

export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
}
