// Decorative street life (client only, no gameplay effect): people walking along the pavements
// around the camera. One instanced draw: a low-poly figure whose legs and arms swing in the vertex
// shader, with clothing and skin colours per instance. Walkers are placed on pavements 35-110 m
// from the camera and recycled when they fall behind; a car that comes close makes them step back
// against the buildings and wait. Off with the "City life" setting.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getWorld } from '../../../shared/maps/world';
import { BRIDGE, TUNNEL, type Road } from '../../../shared/maps/roads';
import { mulberry32 } from '../../../shared/math/rng';

const TOPS = [0x2b2f3a, 0x8c2f2f, 0xd8d4cb, 0x3d5a80, 0x1f1f1f, 0x6b705c, 0xc9a227, 0x5e3c58, 0x9aa5b1, 0x274c43];
const LEGS = [0x22252b, 0x34405a, 0x4a4036, 0x1a1a1a, 0x6f6a60, 0x2f3b52];
const SKIN = [0xf1c7a5, 0xd9a47e, 0xb07a53, 0x8a5a3c, 0x5f3a25, 0xe8b896];

interface Walker { road: Road; side: 1 | -1; off: number; s: number; dir: 1 | -1; speed: number; dodge: number; x: number; y: number; z: number; yaw: number }

/** Body parts: attribute aPart (0 skin, 1 top, 2 legs) and aSwing (±1 legs, ±2 arms, 0 none). */
function figure(): THREE.BufferGeometry {
  const part = (g: THREE.BufferGeometry, kind: number, swing: number) => {
    const n = g.getAttribute('position').count;
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(new Array(n).fill(kind), 1));
    g.setAttribute('aSwing', new THREE.Float32BufferAttribute(new Array(n).fill(swing), 1));
    g.deleteAttribute('uv');
    return g.index ? g.toNonIndexed() : g;
  };
  const leg = (x: number, s: number) => part(new THREE.CapsuleGeometry(0.075, 0.72, 2, 6).translate(x, 0.47, 0), 2, s);
  const arm = (x: number, s: number) => part(new THREE.CapsuleGeometry(0.05, 0.52, 2, 5).translate(x, 1.14, 0), 1, s);
  return mergeGeometries([
    leg(-0.1, -1), leg(0.1, 1),
    part(new THREE.CapsuleGeometry(0.17, 0.42, 2, 8).scale(1, 1, 0.62).translate(0, 1.18, 0), 1, 0),
    arm(-0.24, -2), arm(0.24, 2),
    part(new THREE.SphereGeometry(0.105, 8, 6).translate(0, 1.62, 0.01), 0, 0),
  ]);
}

export class Pedestrians {
  readonly mesh: THREE.InstancedMesh;
  private readonly walkers: Walker[] = [];
  private readonly roads: Road[];
  private readonly rng = mulberry32(4242);
  private readonly time = { value: 0 };
  private readonly phase: THREE.InstancedBufferAttribute;
  private readonly moving: THREE.InstancedBufferAttribute;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly pv = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);
  enabled = true;

  constructor(count: number) {
    const w = getWorld();
    this.roads = w.roads.filter((r) => r.sidewalks && r.length > 40);
    const geo = figure();
    const n = Math.max(1, count);
    const top = new Float32Array(n * 3), legs = new Float32Array(n * 3), skin = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      c.set(TOPS[Math.floor(this.rng() * TOPS.length)]).toArray(top, i * 3);
      c.set(LEGS[Math.floor(this.rng() * LEGS.length)]).toArray(legs, i * 3);
      c.set(SKIN[Math.floor(this.rng() * SKIN.length)]).toArray(skin, i * 3);
    }
    geo.setAttribute('iTop', new THREE.InstancedBufferAttribute(top, 3));
    geo.setAttribute('iLegs', new THREE.InstancedBufferAttribute(legs, 3));
    geo.setAttribute('iSkin', new THREE.InstancedBufferAttribute(skin, 3));
    this.phase = new THREE.InstancedBufferAttribute(new Float32Array(n).map(() => this.rng() * 6.28), 1);
    this.moving = new THREE.InstancedBufferAttribute(new Float32Array(n).fill(1), 1);
    this.moving.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPhase', this.phase);
    geo.setAttribute('iMoving', this.moving);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = this.time;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
          uniform float uTime;
          attribute float aPart, aSwing, iPhase, iMoving;
          attribute vec3 iTop, iLegs, iSkin;
          varying vec3 vPed;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vPed = aPart < 0.5 ? iSkin : aPart < 1.5 ? iTop : iLegs;
          float ph = iPhase + uTime * 7.0;
          float sw = sin(ph) * 0.42 * iMoving;
          if (abs(aSwing) > 0.5) {
            float leg = step(abs(aSwing), 1.5);
            float a = sw * sign(aSwing) * mix(-0.8, 1.0, leg);
            float py = mix(1.4, 0.86, leg);
            float yy = transformed.y - py, zz = transformed.z;
            transformed.y = py + yy * cos(a) - zz * sin(a);
            transformed.z = yy * sin(a) + zz * cos(a);
          }
          transformed.y += abs(cos(ph)) * 0.035 * iMoving;`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPed;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vPed;');
    };
    mat.customProgramCacheKey = () => 'pedestrians';
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.count = 0;
    this.mesh.name = 'pedestrians';
    if (count <= 0) this.enabled = false;
  }

  private sample(r: Road, s: number) {
    s = Math.max(0, Math.min(r.length, s));
    let lo = 0, hi = r.s.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (r.s[mid] <= s) lo = mid; else hi = mid; }
    const seg = r.s[hi] - r.s[lo] || 1, f = (s - r.s[lo]) / seg;
    return { x: r.x[lo] + (r.x[hi] - r.x[lo]) * f, y: r.y[lo] + (r.y[hi] - r.y[lo]) * f, z: r.z[lo] + (r.z[hi] - r.z[lo]) * f, tx: (r.x[hi] - r.x[lo]) / seg, tz: (r.z[hi] - r.z[lo]) / seg, flags: r.flags[lo] };
  }

  /** A new walker somewhere on a pavement near the camera (or null if none is found). */
  private spawn(cam: THREE.Vector3): Walker | null {
    for (let k = 0; k < 10; k++) {
      const r = this.roads[Math.floor(this.rng() * this.roads.length)];
      const s = 2 + this.rng() * (r.length - 4);
      const p = this.sample(r, s);
      if (p.flags & (TUNNEL | BRIDGE)) continue;
      const d = Math.hypot(p.x - cam.x, p.z - cam.z);
      if (d < 35 || d > 110) continue;
      return { road: r, side: this.rng() < 0.5 ? 1 : -1, off: r.width / 2 + 1.1 + this.rng() * 2.4, s, dir: this.rng() < 0.5 ? 1 : -1, speed: 1.1 + this.rng() * 0.5, dodge: 0, x: p.x, y: p.y, z: p.z, yaw: 0 };
    }
    return null;
  }

  update(dt: number, cam: THREE.Vector3, cars: THREE.Vector3[]) {
    this.mesh.visible = this.enabled;
    if (!this.enabled) return;
    this.time.value += dt;
    const n = this.mesh.instanceMatrix.count;
    for (let i = this.walkers.length - 1; i >= 0; i--) {
      const w = this.walkers[i];
      if (Math.hypot(w.x - cam.x, w.z - cam.z) > 130 || w.s <= 1 || w.s >= w.road.length - 1) this.walkers.splice(i, 1);
    }
    // Top up a few per frame so a teleport does not stall a frame.
    for (let k = 0; k < 4 && this.walkers.length < n; k++) { const w = this.spawn(cam); if (w) this.walkers.push(w); }
    this.walkers.forEach((w, i) => {
      let near = false;
      for (const c of cars) if (Math.abs(c.x - w.x) < 6 && Math.abs(c.z - w.z) < 6 && Math.hypot(c.x - w.x, c.z - w.z) < 5) { near = true; break; }
      // Step back towards the buildings and wait while a car is close.
      w.dodge = Math.min(1, Math.max(0, w.dodge + (near ? 3 : -0.6) * dt));
      if (!near) w.s += w.speed * w.dir * dt * (1 - w.dodge);
      const p = this.sample(w.road, w.s);
      const off = (w.off + w.dodge * 2.2) * w.side;
      w.x = p.x + -p.tz * off; w.z = p.z + p.tx * off; w.y = p.y + 0.12;
      w.yaw = Math.atan2(-p.tx * w.dir, -p.tz * w.dir);
      this.q.setFromAxisAngle(this.up, w.yaw);
      this.m.compose(this.pv.set(w.x, w.y, w.z), this.q, this.one);
      this.mesh.setMatrixAt(i, this.m);
      this.moving.setX(i, 1 - w.dodge);
    });
    this.mesh.count = this.walkers.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.moving.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
