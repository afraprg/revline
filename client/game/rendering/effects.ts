// Pooled visual effects: skid marks (ring-buffer mesh), tyre smoke and dust (soft particles),
// collision sparks, and nitrous flames. Fixed-size pools keep memory flat across races.

import * as THREE from 'three';
import { softParticle } from './textures';
import { Surface } from '../../../shared/maps/terrain';

const MAX_MARKS = 6000;

export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private alpha: Float32Array;
  private next = 0;
  private last: (THREE.Vector3 | null)[] = [];
  constructor(scene: THREE.Scene) {
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(MAX_MARKS * 4 * 3);
    this.alpha = new Float32Array(MAX_MARKS * 4);
    const idx = new Uint32Array(MAX_MARKS * 6);
    for (let i = 0; i < MAX_MARKS; i++) idx.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 1, i * 4 + 2, i * 4 + 3], i * 6);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8,
      uniforms: { uColor: { value: new THREE.Color(0x0a0a0a) } },
      vertexShader: 'attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform vec3 uColor; varying float vA; void main(){ gl_FragColor = vec4(uColor, vA); }',
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }
  /** key identifies one tyre track; pass intensity 0 to break the track. */
  add(key: number, p: THREE.Vector3, side: THREE.Vector3, intensity: number, surface: Surface) {
    const prev = this.last[key];
    if (intensity < 0.25 || surface === Surface.Water) { this.last[key] = null; return; }
    if (!prev) { this.last[key] = p.clone(); return; }
    if (prev.distanceToSquared(p) < 0.25) return;
    const i = this.next;
    this.next = (this.next + 1) % MAX_MARKS;
    const hw = 0.13;
    const a = Math.min(0.55, intensity * 0.6) * (surface === Surface.Road || surface === Surface.Concrete ? 1 : 0.6);
    this.pos.set([prev.x - side.x * hw, prev.y + 0.03, prev.z - side.z * hw, prev.x + side.x * hw, prev.y + 0.03, prev.z + side.z * hw, p.x - side.x * hw, p.y + 0.03, p.z - side.z * hw, p.x + side.x * hw, p.y + 0.03, p.z + side.z * hw], i * 12);
    this.alpha.set([a, a, a, a], i * 4);
    const g = this.mesh.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.alpha as THREE.BufferAttribute).needsUpdate = true;
    prev.copy(p);
  }
  clear() { this.pos.fill(0); this.alpha.fill(0); this.last = []; (this.mesh.geometry.attributes.alpha as THREE.BufferAttribute).needsUpdate = true; }
}

interface Particle { life: number; max: number; size: number; grow: number; vx: number; vy: number; vz: number; r: number; g: number; b: number; a: number }

export class Particles {
  readonly points: THREE.Points;
  private parts: Particle[] = [];
  private pos: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private next = 0;
  constructor(scene: THREE.Scene, readonly max: number, additive = false) {
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 4);
    this.size = new Float32Array(max);
    for (let i = 0; i < max; i++) this.parts.push({ life: 0, max: 1, size: 1, grow: 0, vx: 0, vy: 0, vz: 0, r: 1, g: 1, b: 1, a: 0 });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { map: { value: softParticle() }, uScale: { value: 600 } },
      vertexShader: `attribute float size; attribute vec4 color; varying vec4 vC; uniform float uScale;
        void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = size * uScale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: 'uniform sampler2D map; varying vec4 vC; void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vC.rgb, vC.a * t.a); }',
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    scene.add(this.points);
  }
  setScale(px: number) { (this.points.material as THREE.ShaderMaterial).uniforms.uScale.value = px; }
  emit(p: THREE.Vector3, v: THREE.Vector3, life: number, size: number, grow: number, r: number, g: number, b: number, a: number) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const q = this.parts[i];
    q.life = life; q.max = life; q.size = size; q.grow = grow; q.vx = v.x; q.vy = v.y; q.vz = v.z; q.r = r; q.g = g; q.b = b; q.a = a;
    this.pos.set([p.x, p.y, p.z], i * 3);
  }
  update(dt: number, gravity = 0, drag = 0.6) {
    for (let i = 0; i < this.max; i++) {
      const q = this.parts[i];
      if (q.life <= 0) { this.col[i * 4 + 3] = 0; continue; }
      q.life -= dt;
      q.vy -= gravity * dt;
      const k = Math.max(0, 1 - drag * dt);
      q.vx *= k; q.vy *= k; q.vz *= k;
      this.pos[i * 3] += q.vx * dt; this.pos[i * 3 + 1] += q.vy * dt; this.pos[i * 3 + 2] += q.vz * dt;
      const t = 1 - q.life / q.max;
      this.size[i] = q.size + q.grow * t;
      this.col.set([q.r, q.g, q.b, q.a * (1 - t) * Math.min(1, t * 6)], i * 4);
    }
    const g = this.points.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.size as THREE.BufferAttribute).needsUpdate = true;
  }
  clear() { for (const q of this.parts) q.life = 0; }
}

/** Rain streaks in a box that follows the camera. All motion is in the vertex shader. */
export class Rain {
  readonly mesh: THREE.LineSegments;
  private uniforms = { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uOpacity: { value: 0 }, uColor: { value: new THREE.Color(0xb8c6d6) } };
  constructor(scene: THREE.Scene, count: number) {
    const seed = new Float32Array(count * 2 * 4);
    for (let i = 0; i < count; i++) {
      const a = Math.random(), b = Math.random(), c = Math.random();
      seed.set([a, b, c, 0, a, b, c, 1], i * 8);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 2 * 3), 3));
    g.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: this.uniforms,
      vertexShader: `attribute vec4 seed; uniform float uTime; uniform vec3 uCam; varying float vA;
        void main(){
          vec3 box = vec3(44.0, 26.0, 44.0);
          float speed = 19.0 + seed.x * 9.0;
          vec3 p = seed.xyz * box;
          p.y -= uTime * speed;
          p.x += uTime * 2.2;
          vec3 l = mod(p - uCam, box) - box * 0.5;
          float len = 0.55 + seed.z * 0.5;
          l.y += seed.w * len;
          l.x += seed.w * len * 0.11;
          vec4 mv = viewMatrix * vec4(uCam + l, 1.0);
          vA = (1.0 - seed.w * 0.7) * smoothstep(22.0, 12.0, length(l.xz)) * smoothstep(0.6, 2.5, -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: 'uniform vec3 uColor; uniform float uOpacity; varying float vA; void main(){ gl_FragColor = vec4(uColor, vA * uOpacity); }',
    });
    this.mesh = new THREE.LineSegments(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }
  set(intensity: number, light: number) {
    this.mesh.visible = intensity > 0.01;
    this.uniforms.uOpacity.value = 0.34 * intensity;
    this.uniforms.uColor.value.setRGB(0.72, 0.78, 0.84).multiplyScalar(0.35 + light * 0.65);
  }
  update(dt: number, cam: THREE.Vector3) {
    if (!this.mesh.visible) return;
    this.uniforms.uTime.value += dt;
    this.uniforms.uCam.value.copy(cam);
  }
}

export class Effects {
  readonly skids: SkidMarks;
  readonly smoke: Particles;
  readonly sparks: Particles;
  readonly flames: Particles;
  readonly rain: Rain;
  /** Suppresses rain under cover (tunnels). */
  covered = false;
  private rainLevel = 0;
  private tmp = new THREE.Vector3();
  private tmpV = new THREE.Vector3();
  /** Ambient light level for unlit smoke/dust (1 by day, lower at sunset and night). */
  light = 1;
  constructor(scene: THREE.Scene, budget: number) {
    this.skids = new SkidMarks(scene);
    this.smoke = new Particles(scene, budget);
    this.sparks = new Particles(scene, 300, true);
    this.flames = new Particles(scene, 200, true);
    this.rain = new Rain(scene, Math.round(budget * 6));
  }
  setRain(intensity: number, light: number) { this.rainLevel = intensity; this.rain.set(intensity, light); }
  /** Fine mist thrown up by tyres on a wet road. */
  spray(p: THREE.Vector3, carVel: THREE.Vector3, speed: number, rate: number) {
    if (Math.random() > rate * Math.min(1, speed / 30)) return;
    const k = this.light;
    const v = this.tmpV.set(carVel.x * 0.25 + (Math.random() - 0.5) * 1.2, 0.8 + Math.random() * 1.4, carVel.z * 0.25 + (Math.random() - 0.5) * 1.2);
    this.smoke.emit(this.tmp.copy(p).setY(p.y + 0.1), v, 0.55 + Math.random() * 0.4, 0.5, 2.6, 0.78 * k, 0.82 * k, 0.86 * k, 0.1 + Math.min(0.12, speed / 400));
  }
  tyre(p: THREE.Vector3, carVel: THREE.Vector3, slip: number, surface: Surface, rate: number) {
    if (slip < 0.35 || Math.random() > rate) return;
    const dusty = surface === Surface.Grass || surface === Surface.Dirt || surface === Surface.Sand;
    const v = this.tmpV.set(carVel.x * 0.15 + (Math.random() - 0.5) * 1.5, 0.6 + Math.random() * 0.8, carVel.z * 0.15 + (Math.random() - 0.5) * 1.5);
    const k = this.light;
    const c = dusty ? [0.55 * k, 0.45 * k, 0.32 * k] : [0.86 * k, 0.86 * k, 0.88 * k];
    this.smoke.emit(this.tmp.copy(p).setY(p.y + 0.25), v, 1.2 + Math.random() * 1.0, 0.8, dusty ? 3.4 : 3.2, c[0], c[1], c[2], dusty ? 0.35 : 0.2 * slip);
  }
  spark(p: THREE.Vector3, speed: number) {
    const n = Math.min(40, Math.floor(speed * 1.5));
    for (let i = 0; i < n; i++) {
      this.sparks.emit(p, this.tmpV.set((Math.random() - 0.5) * 12, Math.random() * 6, (Math.random() - 0.5) * 12), 0.3 + Math.random() * 0.4, 0.12, -0.08, 1, 0.75, 0.3, 1);
    }
    for (let i = 0; i < 6; i++) this.smoke.emit(p, this.tmpV.set((Math.random() - 0.5) * 2, 1, (Math.random() - 0.5) * 2), 1.2, 1, 4, 0.5, 0.5, 0.52, 0.4);
  }
  flame(p: THREE.Vector3, back: THREE.Vector3, strength: number) {
    this.flames.emit(p, this.tmpV.copy(back).multiplyScalar(6 + Math.random() * 4), 0.12 + Math.random() * 0.08, 0.35 * strength, 0.3, 0.35, 0.55, 1, 0.9);
    this.flames.emit(p, this.tmpV.copy(back).multiplyScalar(3), 0.08, 0.22 * strength, 0.1, 1, 0.55, 0.2, 0.9);
  }
  update(dt: number, cam?: THREE.Vector3) {
    if (cam) { this.rain.mesh.visible = this.rainLevel > 0.01 && !this.covered; this.rain.update(dt, cam); }
    this.smoke.update(dt, -0.4, 0.8);
    this.sparks.update(dt, 9.8, 0.4);
    this.flames.update(dt, 0, 2);
  }
  setViewport(h: number, fov: number) {
    const px = h / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
    this.smoke.setScale(px);
    this.sparks.setScale(px);
    this.flames.setScale(px);
  }
  clear() { this.skids.clear(); this.smoke.clear(); this.sparks.clear(); this.flames.clear(); }
}
