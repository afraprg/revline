// The 3D runtime. Owns the scene, renderer, city, cars, camera, effects and audio, runs the fixed
// 60 Hz input/prediction loop and renders every animation frame. React screens sit on top and
// read HUD values from `game.hud` (mutated in place, polled by the HUD at display rate).

import * as THREE from 'three';
import { NET, RACE, type TimeOfDay, type Weather } from '../../shared/configuration/game';
import { getWorld } from '../../shared/maps/world';
import { getRoute, type Route } from '../../shared/maps/routes';
import { Surface, SURFACE_DRAG } from '../../shared/maps/terrain';
import { computeSpec } from '../../shared/physics/spec';
import { COAST_INPUT, DT } from '../../shared/physics/car-step';
import { encodeInputs, quantizeInput, CAR_BRAKE, CAR_GHOST, CAR_HANDBRAKE, CAR_HORN, CAR_LIGHTS, CAR_NITRO, CAR_REVERSE, CAR_FROZEN, type InputFrame, type Snapshot } from '../../shared/protocol/binary';
import type { GameEvent, PlayerView, RoomView, Standing } from '../../shared/protocol/messages';
import { VEHICLE_BY_ID } from '../../shared/vehicle-catalog/vehicles';
import { wrongWay } from '../../shared/race/progress';
import { pitsOn } from '../../shared/race/wear';
import { getState, subscribe, onGameEvent, setState, toast } from '../state/store';
import type { CameraMode, GraphicsPreset } from '../state/settings';
import { Renderer } from './rendering/renderer';
import { SkySystem } from './world/sky';
import { buildCity, type CityView } from './world/cityView';
import { RaceView } from './world/raceView';
import { CarView, PLAYER_COLORS, type CarVisualState } from './vehicles/carView';
import { Effects } from './rendering/effects';
import { TrafficView } from './world/trafficView';
import { Pedestrians } from './world/pedestrians';
import { TRAFFIC_DENSITY, isTrafficSlot } from '../../shared/race/traffic';
import { CameraRig, CAMERA_LABEL, type CamTarget } from './cameras/cameraRig';
import { InputManager, type OneShot } from './controls/input';
import { Predictor } from './physics/prediction';
import { SnapshotBuffer, emptySample, type Sampled } from './networking/interpolation';
import { audio, type EngineVoice } from './audio/audio';
import { loadAssets } from './assets/assets';
import { vehicleAssetEvents, loadVehicleAssets } from './vehicles/vehicleAssets';
import { defaultConfig } from '../../shared/upgrade-catalog/garage';
import type { Connection } from './networking/connection';

export interface HudOther { slot: number; x: number; z: number; yaw: number; color: string; name: string }

export interface HudState {
  driving: boolean;
  spectating: string | null;
  speed: number;
  rpm: number;
  redline: number;
  gear: number;
  /** The rear-view mirror is on screen this frame. */
  mirror: boolean;
  nitro: number;
  /** Race fuel left (1..0) and tyre wear (0..1); null outside races with wear on (or spectating). */
  fuel: number | null;
  wear: number | null;
  /** Seconds into a pit stop (0: not stopped); metres to the pit box when it is just ahead. */
  pit: number;
  pitAhead: number | null;
  nitroOn: boolean;
  damage: number;
  boost: number;
  position: number;
  total: number;
  lap: number;
  laps: number;
  raceMs: number;
  bestLap: number | null;
  lastLap: number | null;
  countdown: number | null;
  go: boolean;
  wrongWay: boolean;
  gateAngle: number | null;
  gateDist: number;
  gateIndex: number;
  gateCount: number;
  finished: boolean;
  camera: string;
  x: number;
  z: number;
  yaw: number;
  others: HudOther[];
  surface: Surface;
  inTunnel: boolean;
}

export interface Metrics {
  fps: number; frameMs: number; rtt: number; snapshotsPerSec: number; kbpsIn: number; corrections: number; lastCorrection: number;
  pendingInputs: number; calls: number; triangles: number; cars: number; renderDelayMs: number; serverTick: number; ticksPerFrame: number; renderScale: number;
}

interface CarEntry {
  slot: number;
  key: string;
  view: CarView;
  buf: SnapshotBuffer;
  sample: Sampled;
  lastSeen: number;
  voice: EngineVoice | null;
  flags: number;
  vis: CarVisualState;
  dist: number;
  slip: number;
}

interface Local {
  slot: number;
  predictor: Predictor;
  key: string;
  seq: number;
  frames: InputFrame[];
  firstSeq: number;
  lastAck: number;
  lastInput: InputFrame;
}

const tmpV = new THREE.Vector3();
/** Mirror camera turn relative to the car: facing backwards, tipped a touch towards the road. */
const MIRROR_TURN = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.035, Math.PI, 0, "YXZ"));
const tmpQ = new THREE.Quaternion();

function configKey(p: PlayerView) { return `${p.name}|${JSON.stringify(p.config)}`; }


/** Pedestrians drawn around the camera, per graphics preset. */
const PED_COUNT: Record<GraphicsPreset, number> = { low: 0, medium: 40, high: 70, ultra: 100 };
export class Game {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.1, 3000);
  renderer!: Renderer;
  sky!: SkySystem;
  city: CityView | null = null;
  effects!: Effects;
  traffic!: TrafficView;
  peds: Pedestrians | null = null;
  raceView: RaceView | null = null;
  private raceKey = '';
  readonly rig = new CameraRig(this.camera);
  input!: InputManager;
  conn: Connection | null = null;
  readonly cars = new Map<number, CarEntry>();
  local: Local | null = null;
  private acc = 0;
  private last = 0;
  private time = 0;
  private running = false;
  ready = false;
  paused = false;
  private tod: TimeOfDay = 'day';
  private weather: Weather = 'clear';
  private night = 0;
  private lastCountdown = -1;
  private wrongWaySince = 0;
  spectateSlot: number | null = null;
  private frames = 0;
  private fpsT = 0;
  private snapsT = 0;
  private bytesT = 0;
  private voiceT = 0;
  private wasGhostFor = new Map<number, boolean>();
  readonly hud: HudState = {
    driving: false, spectating: null, speed: 0, rpm: 0, redline: 7000, gear: 1, mirror: false, fuel: null, wear: null, pit: 0, pitAhead: null, nitro: 1, nitroOn: false, damage: 0, boost: 0,
    position: 0, total: 0, lap: 0, laps: 0, raceMs: 0, bestLap: null, lastLap: null, countdown: null, go: false, wrongWay: false,
    gateAngle: null, gateDist: 0, gateIndex: 0, gateCount: 0, finished: false, camera: 'Chase', x: 0, z: 0, yaw: 0, others: [],
    surface: Surface.Road, inTunnel: false,
  };
  readonly metrics: Metrics = { fps: 0, frameMs: 0, rtt: 0, snapshotsPerSec: 0, kbpsIn: 0, corrections: 0, lastCorrection: 0, pendingInputs: 0, calls: 0, triangles: 0, cars: 0, renderDelayMs: NET.INTERP_DELAY_MS, serverTick: 0, ticksPerFrame: 0, renderScale: 1 };
  private listeners = new Set<() => void>();
  private localOut: { slip: number[] } = { slip: [0, 0, 0, 0] };

  onReady(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  /** Attach to the page canvas and start building the city (deferred so the menu paints first). */
  attach(canvas: HTMLCanvasElement) {
    if (this.renderer) return;
    const s = getState().settings;
    this.renderer = new Renderer(canvas, s.graphics, this.scene, this.camera);
    this.renderer.dynamic = s.dynamicResolution;
    // Optional generated textures and sounds; everything has a procedural fallback.
    vehicleAssetEvents.addEventListener('change', () => { this.rebuildCars(); if (this.showcase) { const id = this.showcase.id; this.showcase.view.root.removeFromParent(); this.showcase.view.dispose(); this.showcase = null; this.buildShowcase(); } });
    void loadAssets();
    this.sky = new SkySystem(this.scene);
    this.effects = new Effects(this.scene, this.renderer.preset.particles);
    this.traffic = new TrafficView(this.scene, this.renderer.preset.shadows);
    this.makePedestrians();
    this.input = new InputManager(s.bindings);
    this.input.onShot = (a) => this.shot(a);
    this.rig.setMode(s.camera);
    this.rig.feel = s.cameraFeel;
    this.applyTimeOfDay('day', 'clear', true);
    const resize = () => {
      const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
      this.renderer.resize(w, h);
      this.effects.setViewport(h * this.renderer.renderer.getPixelRatio(), this.camera.fov);
    };
    addEventListener('resize', resize);
    new ResizeObserver(resize).observe(canvas);
    resize();
    onGameEvent((e) => this.onEvent(e));
    let prevSettings = s;
    subscribe(() => {
      const st = getState();
      if (st.settings !== prevSettings) {
        if (st.settings.graphics !== prevSettings.graphics) this.setPreset(st.settings.graphics);
        if (st.settings.dynamicResolution !== prevSettings.dynamicResolution) this.renderer.setDynamic(st.settings.dynamicResolution);
        if (st.settings.bindings !== prevSettings.bindings) this.input.setBindings(st.settings.bindings);
        if (st.settings.volumes !== prevSettings.volumes || st.settings.muted !== prevSettings.muted) audio.setVolumes(st.settings.volumes, st.settings.muted);
        if (st.settings.camera !== prevSettings.camera && st.settings.camera !== this.rig.mode) this.rig.setMode(st.settings.camera);
        this.rig.feel = st.settings.cameraFeel;
        prevSettings = st.settings;
      }
    });
    audio.setVolumes(s.volumes, s.muted);
    // Let the menu paint, then generate the world and meshes.
    setTimeout(() => {
      const t0 = performance.now();
      getWorld();
      this.city = buildCity(this.renderer.preset);
      this.scene.add(this.city.root);
      this.city.setNight(this.night);
      this.city.setWet(this.sky.state.wet);
      console.info(`[revline] city ready in ${Math.round(performance.now() - t0)} ms`, this.city.stats);
      this.ready = true;
      this.listeners.forEach((l) => l());
      this.renderer.renderer.compile(this.scene, this.camera);
    }, 60);
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame(this.frame);
  }

  setConnection(c: Connection) { this.conn = c; }

  setPreset(p: GraphicsPreset) {
    this.renderer.configure(p);
    this.applyTimeOfDay(this.tod, this.weather, true);
    this.renderer.setNight(this.night);
    this.renderer.setGrade(this.sky.state.saturation);
    if (this.city) {
      this.city.root.removeFromParent();
      disposeTree(this.city.root);
      this.city = buildCity(this.renderer.preset);
      this.scene.add(this.city.root);
      this.city.setNight(this.night);
      this.city.setWet(this.sky.state.wet);
    }
    // Rebuild cars so headlight spot counts follow the preset.
    for (const e of [...this.cars.values()]) this.removeCar(e.slot);
    this.traffic.clear();
    this.makePedestrians();
    this.effects.setViewport(innerHeight * this.renderer.renderer.getPixelRatio(), this.camera.fov);
  }

  private applyTimeOfDay(tod: TimeOfDay, weather: Weather = this.weather, force = false) {
    if (this.tod === tod && this.weather === weather && !force) return;
    this.tod = tod;
    this.weather = weather;
    const p = this.renderer.preset;
    this.sky.apply(tod, weather, this.renderer.renderer, p.shadowMap, p.shadowRange, p.fog);
    this.night = this.sky.state.night;
    this.city?.setNight(this.night);
    this.city?.setWet(this.sky.state.wet);
    this.renderer.setNight(this.night);
    this.renderer.setGrade(this.sky.state.saturation);
    if (this.effects) { this.effects.light = this.sky.state.ambient; this.effects.setRain(this.sky.state.rain, this.sky.state.ambient); }
    this.camera.far = p.viewDistance * 1.6;
    this.camera.updateProjectionMatrix();
  }

  // ------------------------------------------------------------------ network

  /** A new session (fresh connection) restarts the input sequence on the server. */
  onSession() {
    if (this.local) { this.local.seq = 0; this.local.frames = []; this.local.lastAck = 0; this.local.predictor.reset(this.local.predictor.state); }
  }

  onSnapshot(s: Snapshot) {
    const st = getState();
    const room = st.room;
    if (!room) return;
    const now = performance.now();
    const players = new Map(room.players.map((p) => [p.slot, p]));
    for (const c of s.cars) {
      if (isTrafficSlot(c.slot)) { this.traffic.push(s.tick, c); continue; }
      const p = players.get(c.slot);
      if (!p) continue;
      let e = this.cars.get(c.slot);
      const key = configKey(p);
      if (e && e.key !== key) { this.removeCar(c.slot); e = undefined; }
      if (!e) e = this.addCar(p, c.slot === st.slot);
      e.buf.push(s.tick, c);
      e.flags = c.flags;
      e.lastSeen = now;
    }
    const mySlot = st.slot;
    if (s.own && mySlot !== null) {
      const me = players.get(mySlot);
      if (!me) return;
      const key = JSON.stringify([me.config.vehicleId, me.config.upgrades]);
      if (!this.local || this.local.slot !== mySlot) {
        const spec = computeSpec(VEHICLE_BY_ID.get(me.config.vehicleId)!, me.config.upgrades);
        this.local = { slot: mySlot, predictor: new Predictor(spec, s.own), key, seq: 0, frames: [], firstSeq: 1, lastAck: s.ack, lastInput: { ...COAST_INPUT, horn: false, lights: false } };
        this.local.seq = s.ack;
        this.rig.snap();
        this.effects.clear();
      } else {
        if (this.local.key !== key) {
          this.local.key = key;
          this.local.predictor.setSpec(computeSpec(VEHICLE_BY_ID.get(me.config.vehicleId)!, me.config.upgrades));
        }
        if (s.ack >= this.local.lastAck) {
          this.local.lastAck = s.ack;
          if (this.local.seq < s.ack) this.local.seq = s.ack; // after a reconnect
          this.local.predictor.reconcile(s.own, s.ack);
        }
      }
    } else if (!s.own && this.local) {
      this.local = null;
    }
  }

  private addCar(p: PlayerView, isLocal: boolean): CarEntry {
    const def = VEHICLE_BY_ID.get(p.config.vehicleId)!;
    const color = PLAYER_COLORS[p.slot % PLAYER_COLORS.length];
    const view = new CarView(def, p.config.cosmetics, p.config.upgrades, p.name, color, p.slot + 1, { spotLights: isLocal ? this.renderer.preset.carLights : 0, isLocal });
    view.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = this.renderer.preset.shadows && (isLocal || true); } });
    this.scene.add(view.root);
    const e: CarEntry = {
      slot: p.slot, key: configKey(p), view, buf: new SnapshotBuffer(), sample: emptySample(), lastSeen: performance.now(), voice: null, flags: 0, dist: 0, slip: 0,
      vis: { p: new THREE.Vector3(), q: new THREE.Quaternion(), v: new THREE.Vector3(), steer: 0, rpm: 0, gear: 1, throttle: 0, braking: false, reversing: false, lights: false, nitro: false, ghost: false, damage: 0 },
    };
    this.cars.set(p.slot, e);
    return e;
  }

  /** Production vehicle bodies arrived: give every car on the road its new body, keeping its state. */
  /** Pedestrians sized for the graphics preset. */
  private makePedestrians() {
    if (this.peds) { this.peds.mesh.removeFromParent(); this.peds.dispose(); }
    this.peds = new Pedestrians(PED_COUNT[getState().settings.graphics]);
    this.scene.add(this.peds.mesh);
  }

  private rebuildCars() {
    this.traffic.rebuild();
    for (const e of this.cars.values()) {
      const old = e.view;
      const isLocal = this.local?.slot === e.slot;
      const view = new CarView(old.def, old.cosmetics, old.upgrades, old.name, old.color, e.slot + 1, { spotLights: isLocal ? this.renderer.preset.carLights : 0, isLocal });
      view.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.castShadow = this.renderer.preset.shadows; });
      old.root.removeFromParent();
      old.dispose();
      this.scene.add(view.root);
      e.view = view;
    }
  }

  private removeCar(slot: number) {
    const e = this.cars.get(slot);
    if (!e) return;
    e.view.root.removeFromParent();
    e.view.dispose();
    e.voice?.dispose();
    this.cars.delete(slot);
    if (this.local?.slot === slot) this.local = null;
  }

  private onEvent(e: GameEvent) {
    const mySlot = getState().slot;
    switch (e.kind) {
      case 'collision': {
        const p = new THREE.Vector3(e.x, e.y, e.z);
        this.effects.spark(p, e.speed);
        audio.collision(e.speed, p);
        if (e.a === mySlot || e.b === mySlot) this.rig.bump(Math.min(1, e.speed / 25));
        break;
      }
      case 'checkpoint': if (e.slot === mySlot) audio.checkpoint(); break;
      case 'lap': if (e.slot === mySlot) audio.lap(e.best); break;
      case 'finish': if (e.slot === mySlot) audio.finish(e.position); break;
      case 'reset': if (e.slot === mySlot) { audio.reset(); this.rig.snap(); } break;
      case 'pit-out': if (e.slot === mySlot) audio.checkpoint(); break;
      default: break;
    }
  }

  private shot(a: OneShot) {
    const st = getState();
    if (a === 'camera') {
      if (this.isSpectating()) { this.cycleSpectate(1); return; }
      const m = this.rig.cycle();
      setState({ settings: { ...st.settings, camera: m } });
    } else if (a === 'reset') {
      if (this.local && this.conn) void this.conn.act({ kind: 'reset' }).then((r) => { if (!r.ok && r.code !== 'cooldown' && r.error) toast(r.error!, 'error'); });
    } else if (a === 'map') {
      window.dispatchEvent(new CustomEvent('revline:map'));
    } else if (a === 'menu') {
      window.dispatchEvent(new CustomEvent('revline:menu'));
    } else if (a === 'debug') {
      setState({ settings: { ...st.settings, showFps: !st.settings.showFps } });
    } else if ((a === 'shiftUp' || a === 'shiftDown') && st.settings.transmission === 'manual' && this.local) {
      // Step from the gear already asked for (so quick taps add up), else the gear the car is in.
      const n = this.local.predictor.spec.gears.length;
      const from = this.shiftReq?.gear ?? this.local.predictor.state.gear;
      const to = a === 'shiftUp' ? (from < 0 ? 1 : Math.min(n, from + 1)) : from <= 1 ? -1 : from - 1;
      if (to !== from) { this.shiftReq = { gear: to, at: performance.now() }; audio.click(); }
    }
  }

  /** Manual gearbox: the gear asked for, until the car has taken it (or refused it for 0.4 s). */
  private shiftReq: { gear: number; at: number } | null = null;
  private manualGear(): number {
    const cur = this.local!.predictor.state.gear;
    const r = this.shiftReq;
    if (r && (r.gear === cur || performance.now() - r.at > 400)) this.shiftReq = null;
    return this.shiftReq?.gear ?? cur;
  }

  // ------------------------------------------------------------------ menu showcase
  /** The car the main menu is showing: parked on a downtown street, the camera circling it. */
  private showcase: { id: string; view: CarView; p: THREE.Vector3; yaw: number; t0: number } | null = null;

  private showcaseWant: string | null = null;

  /** Show a car in the menu backdrop (null: back to the city flyover). Built once the city is up. */
  showcaseCar(id: string | null) {
    this.showcaseWant = id;
    if (this.city) this.buildShowcase();
  }

  private buildShowcase() {
    const id = this.showcaseWant;
    if ((this.showcase?.id ?? null) === id) return;
    if (this.showcase) { this.showcase.view.root.removeFromParent(); this.showcase.view.dispose(); }
    this.showcase = null;
    const def = id ? VEHICLE_BY_ID.get(id) : undefined;
    if (!def || !this.city) return;
    void loadVehicleAssets();
    const cfg = defaultConfig(def.id, 'REVLINE');
    const view = new CarView(def, cfg.cosmetics, [], '', '#fff', 7, { isLocal: true });
    view.nameTag.visible = false;
    view.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.castShadow = this.renderer.preset.shadows; });
    // A quiet stretch of the downtown circuit's start straight.
    const g = getRoute('downtown').grid[0];
    const w = getWorld();
    const p = new THREE.Vector3(g.x, w.heightAt(g.x, g.z) + view.spec.cgHeight + view.spec.wheelRadius, g.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), g.yaw);
    const st: CarVisualState = { p, q, v: new THREE.Vector3(), steer: 0, rpm: 0, gear: 1, throttle: 0, braking: false, reversing: false, lights: true, nitro: false, ghost: false, damage: 0 };
    view.update(st, 0.5, 5, this.night);
    this.scene.add(view.root);
    this.showcase = { id: def.id, view, p, yaw: g.yaw, t0: this.time };
  }

  /** Menu camera on the showcase car: low and slow, the car in the clear middle of the menu. */
  private showcaseCamera() {
    const sc = this.showcase!;
    const a = sc.yaw + 0.9 + (this.time - sc.t0) * 0.12;
    const L = sc.view.def.length, R = 9 + L * 2;
    const cam = this.camera;
    cam.position.set(sc.p.x + Math.sin(a) * R, sc.p.y + 1.3 + Math.sin((this.time - sc.t0) * 0.21) * 0.35, sc.p.z + Math.cos(a) * R);
    // The menu leaves the middle of the screen clear; on narrower screens the car sits a little higher.
    cam.lookAt(sc.p.x, sc.p.y + (cam.aspect > 1.5 ? 0.1 : -0.6), sc.p.z);
    cam.fov = 30;
    cam.updateProjectionMatrix();
  }

  /** Rear-view mirror: a camera just above the roof looking back, its near plane past the tail. */
  private placeMirror(target: CarEntry, on: boolean) {
    this.renderer.mirrorOn = this.hud.mirror = on;
    if (!on) return;
    const v = target.vis, d = target.view.def, cam = this.renderer.mirrorCam;
    const up = tmpV.set(0, 1, 0).applyQuaternion(v.q);
    cam.position.copy(v.p).addScaledVector(up, d.height * 0.55);
    cam.quaternion.copy(v.q).multiply(MIRROR_TURN);
    cam.near = d.length * 0.6;
    cam.updateMatrixWorld();
  }

  // ------------------------------------------------------------------ race helpers

  private route(): Route | null {
    const r = getState().room;
    if (!r?.race || r.race.settings.mode === 'freeroam') return null;
    try { return getRoute(r.race.settings.routeId); } catch { return null; }
  }

  private myStanding(): Standing | null {
    const st = getState();
    return st.standings.find((s) => s.slot === st.slot) ?? null;
  }

  isSpectating() {
    const st = getState();
    if (!st.room || st.room.phase === 'lobby') return false;
    return !this.local || !!this.myStanding()?.finished || !!this.myStanding()?.dnf;
  }

  cycleSpectate(dir: number) {
    const slots = [...this.cars.keys()].filter((s) => s !== getState().slot).sort((a, b) => a - b);
    if (!slots.length) return;
    const i = this.spectateSlot === null ? -1 : slots.indexOf(this.spectateSlot);
    this.spectateSlot = slots[(i + dir + slots.length) % slots.length];
  }

  private frozenNow(room: RoomView | null): boolean {
    if (!room?.race || room.phase === 'lobby') return false;
    const est = this.conn?.serverTick();
    if (est == null) return true;
    const lead = (this.conn!.rtt / 2) / (1000 / NET.SIM_HZ) + 2;
    return est + lead < room.race.startTick;
  }

  // ------------------------------------------------------------------ loop

  private tick() {
    const st = getState();
    const L = this.local;
    this.input.enabled = st.screen === 'game' && !st.menuOpen && !st.settingsOpen;
    if (!L || !this.conn) return;
    const raw = this.input.sample(DT);
    this.input.manual = st.settings.transmission === 'manual';
    if (this.input.manual) { raw.manual = true; raw.gear = this.manualGear(); }
    const standing = this.myStanding();
    const coasting = !!standing && (standing.finished || standing.dnf) && st.room?.phase !== 'lobby';
    const input = quantizeInput(coasting ? { ...COAST_INPUT, horn: false, lights: raw.lights } : raw);
    L.seq++;
    if (!L.frames.length) L.firstSeq = L.seq;
    L.frames.push(input);
    L.lastInput = input;
    L.predictor.step(L.seq, input, this.frozenNow(st.room));
    if (L.frames.length >= NET.INPUT_BATCH) {
      this.conn.sendBinary(encodeInputs(L.firstSeq, L.frames));
      L.frames = [];
    }
  }

  private frame = (now: number) => {
    if (!this.running) return;
    requestAnimationFrame(this.frame);
    const raw = Math.max(0, (now - this.last) / 1000);
    const dt = Math.min(0.1, raw); // visuals and effects
    this.last = now;
    this.time += dt;
    this.frames++;
    if (now - this.fpsT > 500) {
      const secs = (now - this.fpsT) / 1000;
      this.metrics.fps = Math.round(this.frames / secs);
      if (this.conn) {
        this.metrics.snapshotsPerSec = Math.round((this.conn.snapshotsIn - this.snapsT) / secs);
        this.metrics.kbpsIn = Math.round(((this.conn.bytesIn - this.bytesT) * 8) / 1000 / secs);
        this.snapsT = this.conn.snapshotsIn;
        this.bytesT = this.conn.bytesIn;
      }
      this.frames = 0;
      this.fpsT = now;
    }
    if (!this.renderer || this.paused) return;
    const st = getState();
    const room = st.room;
    if (room) this.applyTimeOfDay(room.settings.timeOfDay, room.settings.weather ?? 'clear');
    else this.applyTimeOfDay('morning', 'clear');
    // Fixed-rate simulation ticks for the local car.
    this.acc += Math.min(0.25, raw); // simulation keeps real time on slow devices
    let ticks = 0;
    // Catch up to 250 ms of ticks per frame so slow devices still send 60 inputs per second.
    while (this.acc >= DT && ticks < 15) { this.tick(); this.acc -= DT; ticks++; }
    if (this.acc > DT) this.acc = 0;
    this.metrics.ticksPerFrame = ticks;
    const alpha = this.acc / DT;
    const t0 = performance.now();
    this.updateRace(room);
    this.updateCars(dt, alpha, room);
    this.updateCamera(dt);
    this.effects.update(dt, this.camera.position);
    this.city?.update(this.time, this.camera.position);
    this.sky.follow(this.cameraFocus());
    if (this.sky.update(dt, this.time, this.camera.position)) audio.thunder();
    this.renderer.setSpeedBlur(this.rig.speedFactor > 0.55 ? (this.rig.speedFactor - 0.55) * 0.09 + (this.hud.nitroOn ? 0.03 : 0) : 0);
    this.renderer.render();
    this.metrics.frameMs = Math.round((performance.now() - t0) * 10) / 10;
    const info = this.renderer.info();
    this.metrics.calls = info.calls;
    this.metrics.triangles = info.triangles;
    this.metrics.renderScale = this.renderer.scale;
    this.metrics.cars = this.cars.size;
    this.metrics.rtt = Math.round(this.conn?.rtt ?? 0);
    this.metrics.serverTick = Math.round(this.conn?.serverTick() ?? 0);
    if (this.local) {
      this.metrics.corrections = this.local.predictor.corrections;
      this.metrics.lastCorrection = Math.round(this.local.predictor.lastCorrection * 100) / 100;
      this.metrics.pendingInputs = this.local.predictor.pending;
    }
  };

  private focus = new THREE.Vector3();
  private cameraFocus() {
    if (this.local) return this.focus.copy(this.cars.get(this.local.slot)?.vis.p ?? this.camera.position);
    return this.focus.copy(this.camera.position).add(tmpV.set(0, 0, -40).applyQuaternion(this.camera.quaternion)).setY(10);
  }

  private updateRace(room: RoomView | null) {
    const route = this.route();
    const key = route && room?.race ? `${room.race.raceId}:${route.id}` : '';
    if (key !== this.raceKey) {
      this.raceView?.dispose();
      this.raceView = null;
      this.raceKey = key;
      if (route) { this.raceView = new RaceView(route, pitsOn(room?.race?.settings)); this.scene.add(this.raceView.root); }
      this.effects.clear();
    }
    // Lobby: preview the chosen route so players can see where they will race.
    if (!route && room && room.phase === 'lobby' && room.settings.mode !== 'freeroam') {
      const k = `preview:${room.settings.routeId}`;
      if (this.raceKey !== k) {
        this.raceView?.dispose();
        this.raceKey = k;
        try { this.raceView = new RaceView(getRoute(room.settings.routeId), pitsOn(room.settings)); this.scene.add(this.raceView.root); this.raceView.showAll(); } catch { this.raceView = null; }
      }
    } else if (!route && room?.phase === 'lobby' && room.settings.mode === 'freeroam' && this.raceView) {
      this.raceView.dispose();
      this.raceView = null;
      this.raceKey = '';
    }
    const h = this.hud;
    h.countdown = null;
    h.go = false;
    if (!room?.race || room.phase === 'lobby') {
      h.position = 0; h.total = 0; h.lap = 0; h.laps = 0; h.raceMs = 0; h.gateAngle = null; h.finished = false; h.wrongWay = false;
      this.lastCountdown = -1;
      return;
    }
    const est = this.conn?.serverTick() ?? room.serverTick;
    const ticksToGo = room.race.startTick - est;
    if (ticksToGo > 0) {
      const secs = Math.ceil(ticksToGo / NET.SIM_HZ);
      const countdownStart = Math.round((RACE.COUNTDOWN_MS / 1000) * NET.SIM_HZ);
      if (ticksToGo <= countdownStart) {
        h.countdown = Math.min(3, secs);
        if (secs !== this.lastCountdown && secs <= 3) { audio.countdown(secs); this.lastCountdown = secs; }
      }
    } else {
      if (this.lastCountdown > 0) { audio.countdown(0); this.lastCountdown = 0; }
      h.go = ticksToGo > -NET.SIM_HZ * 1.2;
    }
    const s = this.myStanding();
    const settings = room.race.settings;
    h.total = room.race.participants.length;
    h.laps = route?.loop ? settings.laps : 1;
    h.position = s?.position ?? 0;
    h.lap = s ? Math.max(1, Math.min(h.laps, s.lap)) : 1;
    h.finished = !!s && (s.finished || s.dnf);
    h.bestLap = s?.bestLap ?? null;
    h.lastLap = s?.lastLap ?? null;
    h.raceMs = s?.finished && s.time != null ? s.time : Math.max(0, ((est - room.race.startTick) / NET.SIM_HZ) * 1000);
    if (room.phase !== 'racing' && room.phase !== 'countdown' && !(s?.finished)) h.raceMs = Math.max(0, h.raceMs);
    if (route && s && this.raceView) {
      this.raceView.setNextGate(s.gate, this.time);
      h.gateIndex = s.gate;
      h.gateCount = route.gates.length;
    }
  }

  private updateCars(dt: number, alpha: number, room: RoomView | null) {
    const st = getState();
    const now = performance.now();
    const est = this.conn?.serverTick();
    const renderTick = est != null ? est - NET.INTERP_DELAY_MS / (1000 / NET.SIM_HZ) : 0;
    const camPos = this.camera.position;
    const others: HudOther[] = [];
    const players = new Map((room?.players ?? []).map((p) => [p.slot, p]));
    for (const e of [...this.cars.values()]) {
      if (now - e.lastSeen > 2500 || !players.has(e.slot)) { this.removeCar(e.slot); continue; }
      const v = e.vis;
      const isLocal = this.local?.slot === e.slot;
      if (isLocal) {
        const pr = this.local!.predictor;
        pr.decay(dt);
        const a = pr.prev, b = pr.state;
        v.p.set(a.p[0] + (b.p[0] - a.p[0]) * alpha + pr.posError[0], a.p[1] + (b.p[1] - a.p[1]) * alpha + pr.posError[1], a.p[2] + (b.p[2] - a.p[2]) * alpha + pr.posError[2]);
        v.q.set(a.q[0], a.q[1], a.q[2], a.q[3]).slerp(tmpQ.set(b.q[0], b.q[1], b.q[2], b.q[3]), alpha);
        v.q.premultiply(tmpQ.set(pr.rotError[0], pr.rotError[1], pr.rotError[2], pr.rotError[3]));
        v.v.set(b.v[0], b.v[1], b.v[2]);
        v.steer = b.steer / (pr.spec.maxSteer || 1);
        v.rpm = b.rpm;
        v.gear = b.gear;
        const inp = this.local!.lastInput;
        v.throttle = inp.throttle;
        v.braking = (inp.brake > 0.1 && b.gear > 0) || (inp.throttle > 0.1 && b.gear < 0) || inp.handbrake;
        v.reversing = b.gear < 0;
        v.lights = inp.lights;
        v.nitro = !!b.nitroOn;
        v.ghost = !!(e.flags & CAR_GHOST);
        v.damage = b.damage;
        v.comp = b.comp;
        e.slip = Math.max(...pr.out.wheels.map((w) => w.slip));
        for (let i = 0; i < 4; i++) this.localOut.slip[i] = pr.out.wheels[i].slip;
      } else {
        if (!e.buf.sample(renderTick, e.sample)) continue;
        const s = e.sample;
        v.p.set(s.p[0], s.p[1], s.p[2]);
        v.q.set(s.q[0], s.q[1], s.q[2], s.q[3]);
        v.v.set(s.v[0], s.v[1], s.v[2]);
        v.steer = s.steer; v.rpm = s.rpm; v.gear = s.gear; v.throttle = s.throttle;
        v.braking = !!(s.flags & (CAR_BRAKE | CAR_HANDBRAKE));
        v.reversing = !!(s.flags & CAR_REVERSE);
        v.lights = !!(s.flags & CAR_LIGHTS);
        v.nitro = !!(s.flags & CAR_NITRO);
        v.ghost = !!(s.flags & CAR_GHOST);
        v.damage = s.damage;
        v.comp = undefined;
        // Approximate tyre slip from sideways velocity for smoke and squeal.
        const fwd = tmpV.set(0, 0, -1).applyQuaternion(v.q);
        const side = Math.abs(v.v.x * -fwd.z + v.v.z * fwd.x);
        e.slip = Math.min(1, Math.max(0, (side - 2.5) / 6) + (s.flags & CAR_HANDBRAKE && v.v.length() > 5 ? 0.6 : 0));
      }
      e.dist = v.p.distanceTo(camPos);
      e.view.update(v, dt, e.dist, this.night);
      if (this.wasGhostFor.get(e.slot) !== v.ghost) this.wasGhostFor.set(e.slot, v.ghost);
      this.carEffects(e, isLocal);
      const p = players.get(e.slot);
      const fwd = tmpV.set(0, 0, -1).applyQuaternion(v.q);
      others.push({ slot: e.slot, x: v.p.x, z: v.p.z, yaw: Math.atan2(-fwd.x, -fwd.z), color: PLAYER_COLORS[e.slot % PLAYER_COLORS.length], name: p?.name ?? '' });
    }
    this.hud.others = others;
    this.traffic.update(dt, renderTick, camPos, this.night, TRAFFIC_DENSITY[room?.settings.traffic ?? 'off'] ?? 0);
    if (this.peds) {
      this.peds.enabled = st.settings.cityLife && PED_COUNT[st.settings.graphics] > 0;
      const near: THREE.Vector3[] = [];
      for (const e of this.cars.values()) near.push(e.vis.p);
      this.peds.update(dt, camPos, this.traffic.positions(near));
    }
    this.updateHudCar(st.slot);
    this.updateAudio(dt);
  }

  private carEffects(e: CarEntry, isLocal: boolean) {
    if (e.dist > 150) return;
    const world = getWorld();
    const v = e.vis;
    const rate = Math.min(1, this.renderer.preset.particles / 700);
    const right = tmpV.set(1, 0, 0).applyQuaternion(v.q);
    const speed = v.v.length();
    for (let i = 0; i < 4; i++) {
      const wp = e.view.wheelWorld[i];
      const slip = isLocal ? this.localOut.slip[i] : (i >= 2 ? e.slip : e.slip * 0.4);
      const surf = world.surfaceAt(wp.x, wp.z);
      const ground = wp.clone();
      ground.y = wp.y - e.view.spec.wheelRadius;
      const offroad = surf === Surface.Dirt || surf === Surface.Sand || surf === Surface.Grass;
      this.effects.skids.add(e.slot * 4 + i, ground, right, speed > 2 ? slip : 0, surf);
      const dust = offroad && speed > 8 ? 0.5 : 0;
      this.effects.tyre(ground, v.v, Math.max(slip, dust), surf, rate * (isLocal ? 1 : 0.5));
      // Rooster tails of spray off the rear tyres on a wet road.
      if (i >= 2 && !offroad && speed > 7 && this.sky.state.wet > 0.3 && !this.effects.covered) this.effects.spray(ground, v.v, speed, rate * this.sky.state.wet * (isLocal ? 1 : 0.5));
    }
    if (v.nitro) {
      const back = tmpV.set(0, 0, 1).applyQuaternion(v.q);
      for (const ex of e.view.exhaustWorld) this.effects.flame(ex, back, 1);
    }
  }

  private updateHudCar(mySlot: number | null) {
    const h = this.hud;
    const spectating = this.isSpectating();
    let target: CarEntry | undefined;
    if (!spectating && this.local) target = this.cars.get(this.local.slot);
    else {
      if (this.spectateSlot === null || !this.cars.has(this.spectateSlot) || this.spectateSlot === mySlot) {
        // Follow the best-placed car still racing.
        const st = getState();
        const order = [...st.standings].filter((s) => !s.finished && !s.dnf && s.slot !== mySlot).sort((a, b) => a.position - b.position);
        const pick = order.find((s) => this.cars.has(s.slot))?.slot ?? [...this.cars.keys()].find((s) => s !== mySlot) ?? null;
        this.spectateSlot = pick;
      }
      if (this.spectateSlot !== null) target = this.cars.get(this.spectateSlot);
      if (!target && this.local) target = this.cars.get(this.local.slot);
    }
    const room = getState().room;
    h.driving = !!this.local && !spectating;
    h.spectating = spectating && target && target.slot !== mySlot ? room?.players.find((p) => p.slot === target!.slot)?.name ?? null : null;
    h.camera = CAMERA_LABEL[this.rig.mode];
    if (!target) return;
    const v = target.vis;
    const fwd = tmpV.set(0, 0, -1).applyQuaternion(v.q);
    h.speed = Math.abs(fwd.dot(v.v)) * 3.6;
    h.rpm = v.rpm;
    h.redline = target.view.spec.redline;
    h.gear = v.gear;
    h.damage = v.damage;
    h.nitroOn = v.nitro;
    h.x = v.p.x; h.z = v.p.z;
    h.yaw = Math.atan2(-fwd.x, -fwd.z);
    const w = getWorld();
    h.surface = w.surfaceAt(v.p.x, v.p.z);
    if (this.local && target.slot === this.local.slot) {
      const b = this.local.predictor.state;
      h.nitro = b.nitro;
      h.boost = b.boost;
      h.fuel = b.raceLen > 0 ? b.fuel : null;
      h.wear = b.raceLen > 0 ? b.wear : null;
      h.pit = b.pit;
      // The pit box, when it is close ahead and the car is heading its way.
      const box = b.raceLen > 0 && getState().room?.phase === 'racing' ? this.route()?.pit : null;
      h.pitAhead = null;
      if (box) {
        const rx = box.x - b.p[0], rz = box.z - b.p[2];
        const dist = Math.hypot(rx, rz);
        const heading = b.v[0] * box.dx + b.v[2] * box.dz;
        if (dist < 160 && rx * box.dx + rz * box.dz > -box.halfLen && heading > -1) h.pitAhead = dist;
      }
    } else {
      h.nitro = target.sample.nitro;
      h.boost = target.sample.boost;
      h.fuel = h.wear = null;
      h.pit = 0;
      h.pitAhead = null;
    }
    // Next checkpoint direction and wrong-way warning.
    const route = this.route();
    const s = this.myStanding();
    if (route && s && !s.finished && !spectating) {
      const g = route.gates[s.gate];
      if (g) {
        const ang = Math.atan2(-(g.x - v.p.x), -(g.z - v.p.z));
        h.gateAngle = wrapAngle(ang - h.yaw);
        h.gateDist = Math.hypot(g.x - v.p.x, g.z - v.p.z);
      }
      const ww = wrongWay(route, v.p.x, v.p.z, v.v.x, v.v.z);
      const now = performance.now();
      if (ww) { if (!this.wrongWaySince) this.wrongWaySince = now; } else this.wrongWaySince = 0;
      const was = h.wrongWay;
      h.wrongWay = !!this.wrongWaySince && now - this.wrongWaySince > 1200;
      if (h.wrongWay && !was) audio.wrongWay();
    } else { h.gateAngle = null; h.wrongWay = false; }
  }

  /** Development only: fixed orbit around the followed car (used by scripts/shots.ts for comparable screenshots). */
  debugCam: { yaw: number; pitch: number; dist: number; fov: number } | null = null;

  private updateCamera(dt: number) {
    const st = getState();
    this.renderer.mirrorOn = this.hud.mirror = false;
    let target: CarEntry | undefined;
    if (this.local && !this.isSpectating()) target = this.cars.get(this.local.slot);
    else if (this.spectateSlot !== null) target = this.cars.get(this.spectateSlot);
    else if (this.local) target = this.cars.get(this.local.slot);
    if (this.debugCam && target) {
      const d = this.debugCam, v = target.vis;
      const f = tmpV.set(0, 0, -1).applyQuaternion(v.q);
      const yaw = Math.atan2(-f.x, -f.z) + d.yaw;
      const c = Math.cos(d.pitch) * d.dist;
      this.camera.position.set(v.p.x + Math.sin(yaw) * c, v.p.y + Math.sin(d.pitch) * d.dist, v.p.z + Math.cos(yaw) * c);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(v.p.x, v.p.y + 0.15, v.p.z);
      this.camera.fov = d.fov;
      this.camera.updateProjectionMatrix();
      return;
    }
    const results = st.room?.phase === 'results';
    if (target && !results && (st.screen === 'game' || st.screen === 'lobby')) {
      const v = target.vis;
      const t: CamTarget = { p: v.p, q: v.q, v: v.v, driverEye: target.view.model.driverEye, hoodEye: target.view.model.hoodEye, length: target.view.def.length, height: target.view.def.height, nitro: v.nitro };
      const lookBack = this.input.lookBack() && st.screen === 'game';
      this.rig.update(t, dt, lookBack, this.time);
      this.placeMirror(target, st.settings.mirror && st.screen === 'game' && target.slot === this.local?.slot && !lookBack && this.rig.mode !== 'cinematic');
      for (const e of this.cars.values()) e.view.nameTag.visible = e.slot !== this.local?.slot && !(this.rig.mode === 'cockpit' && e === target);
    } else if (target && results) {
      this.rig.orbit(target.vis.p, this.time, 9, 3);
    } else if (this.showcaseWant && st.screen === 'menu' && !st.room && (this.buildShowcase(), this.showcase)) {
      this.showcaseCamera();
    } else {
      // Menu flyover around downtown.
      const t = this.time * 0.03;
      this.camera.position.set(Math.sin(t) * 520 - 20, 150 + Math.sin(t * 1.7) * 30, Math.cos(t) * 520 + 20);
      this.camera.lookAt(0, 40, 0);
      this.camera.fov = 50;
      this.camera.updateProjectionMatrix();
    }
  }

  private updateAudio(dt: number) {
    if (!audio.c) return;
    this.voiceT -= dt;
    const st = getState();
    const camFwd = tmpV.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    audio.setListener(this.camera.position.x, this.camera.position.y, this.camera.position.z, camFwd.x, camFwd.y, camFwd.z);
    const inGame = st.screen === 'game' || st.screen === 'lobby';
    // Keep voices for the local car plus the five nearest others.
    if (this.voiceT <= 0) {
      this.voiceT = 0.4;
      const list = [...this.cars.values()].sort((a, b) => a.dist - b.dist);
      const keep = new Set<number>();
      for (const e of list) {
        if (e.slot === this.local?.slot || (keep.size < 6 && e.dist < 160)) keep.add(e.slot);
      }
      for (const e of list) {
        const want = inGame && keep.has(e.slot);
        if (want && !e.voice) {
          const d = e.view.def, u = e.view.upgrades;
          e.voice = audio.createVoice({ cylinders: d.cylinders, category: d.category, redline: e.view.spec.redline, exhaust: u.includes('exhaust'), turbo: u.includes('turbo'), intake: u.includes('intake'), built: u.includes('engine'), gearbox: u.includes('transmission') }, e.slot !== this.local?.slot);
        }
        if (!want && e.voice) { e.voice.dispose(); e.voice = null; }
      }
    }
    let speed = 0, rough = 0;
    for (const e of this.cars.values()) {
      if (!e.voice) continue;
      const v = e.vis;
      const isLocal = e.slot === this.local?.slot;
      const fwd = tmpV.set(0, 0, -1).applyQuaternion(v.q);
      const sp = Math.abs(fwd.dot(v.v));
      if (isLocal) { speed = v.v.length(); rough = SURFACE_DRAG[getWorld().surfaceAt(v.p.x, v.p.z)] > 0.5 ? 1 : 0; }
      const horn = isLocal ? !!this.local!.lastInput.horn : !!(e.flags & CAR_HORN);
      const boost = isLocal ? this.local!.predictor.state.boost : e.sample.boost;
      e.voice.update({ rpm: v.rpm, throttle: v.throttle, boost, slip: e.slip, speed: sp, nitro: v.nitro, horn, gear: v.gear }, isLocal ? 1 : 0.9);
      if (!isLocal) e.voice.setPosition(v.p.x, v.p.y, v.p.z);
      if (e.flags & CAR_FROZEN && !isLocal && v.throttle < 0.05) e.voice.update({ rpm: v.rpm, throttle: 0, boost: 0, slip: 0, speed: 0, nitro: false, horn, gear: 1 }, 0.9);
    }
    const tunnel = this.inTunnel();
    this.hud.inTunnel = tunnel;
    this.effects.covered = tunnel;
    audio.environment(speed, rough, tunnel, st.screen === 'game', this.sky.state.rain, this.sky.state.wet);
    const h = this.hud;
    audio.setMusic(st.room?.phase !== 'racing' ? 'menu' : h.laps > 1 && h.lap === h.laps && !h.finished ? 'final' : 'race');
  }

  private inTunnel() {
    const p = this.local ? this.cars.get(this.local.slot)?.vis.p : null;
    if (!p) return false;
    const w = getWorld();
    const HALF = 1024, CELL = 2, N = 1025;
    const ix = Math.round((p.x + HALF) / CELL), iz = Math.round((p.z + HALF) / CELL);
    if (ix < 0 || iz < 0 || ix >= N || iz >= N) return false;
    return !Number.isNaN(w.tunnelY[ix + iz * N]);
  }

  setCamera(m: CameraMode) { this.rig.setMode(m); }
}

function wrapAngle(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function disposeTree(o: THREE.Object3D) {
  o.traverse((n) => {
    const m = n as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
    for (const mt of mats) {
      for (const v of Object.values(mt)) if (v && typeof v === 'object' && (v as THREE.Texture).isTexture) (v as THREE.Texture).dispose();
      mt.dispose();
    }
  });
}

export const game = new Game();

// Debug handle for the browser console in development builds only.
if (import.meta.env.DEV) (window as unknown as { revline: unknown }).revline = { game, getWorld, getState, audio };
