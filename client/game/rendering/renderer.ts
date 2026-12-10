// WebGL renderer, post-processing chain and graphics presets.

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import type { GraphicsPreset } from '../../state/settings';

/** The most light above the bloom threshold that one pixel may feed into the bloom (HDR units). */
const BLOOM_CAP = 2.5;

export interface PresetConfig {
  pixelRatio: number;
  shadows: boolean;
  shadowMap: number;
  shadowRange: number;
  bloom: boolean;
  ao: boolean;
  aoScale: number; // ambient occlusion resolution relative to the frame
  smaa: boolean;
  motionBlur: boolean;
  viewDistance: number;
  terrainStep: number; // vertices every N grid cells
  propDistance: number;
  fog: number;
  carLights: number; // real spot lights for headlights
  particles: number;
}

export const PRESETS: Record<GraphicsPreset, PresetConfig> = {
  low: { pixelRatio: 0.8, shadows: false, shadowMap: 512, shadowRange: 50, bloom: false, ao: false, aoScale: 0.5, smaa: false, motionBlur: false, viewDistance: 650, terrainStep: 4, propDistance: 220, fog: 1.5, carLights: 0, particles: 200 },
  medium: { pixelRatio: 1, shadows: true, shadowMap: 1024, shadowRange: 70, bloom: true, ao: false, aoScale: 0.5, smaa: true, motionBlur: false, viewDistance: 1000, terrainStep: 2, propDistance: 380, fog: 1.1, carLights: 2, particles: 400 },
  high: { pixelRatio: 1.25, shadows: true, shadowMap: 2048, shadowRange: 95, bloom: true, ao: true, aoScale: 0.5, smaa: true, motionBlur: true, viewDistance: 1500, terrainStep: 2, propDistance: 600, fog: 0.9, carLights: 2, particles: 700 },
  ultra: { pixelRatio: 2, shadows: true, shadowMap: 4096, shadowRange: 130, bloom: true, ao: true, aoScale: 0.67, smaa: true, motionBlur: true, viewDistance: 2400, terrainStep: 1, propDistance: 900, fog: 0.75, carLights: 4, particles: 1000 },
};

/** Radial blur towards the screen centre, scaled by speed. */
const SpeedBlurShader = {
  uniforms: { tDiffuse: { value: null }, uStrength: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uStrength; varying vec2 vUv;
    void main(){
      vec2 dir = vUv - vec2(0.5, 0.55);
      float d = length(dir);
      float s = min(uStrength, 0.09) * smoothstep(0.3, 0.85, d);
      vec4 acc = vec4(0.0);
      for (int i = 0; i < 8; i++) { acc += texture2D(tDiffuse, vUv - dir * s * float(i) / 8.0); }
      gl_FragColor = acc / 8.0;
    }`,
};

/** Final colour grade in display space: gentle filmic contrast, saturation, vignette and a trace of grain. */
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uSaturation: { value: 1.06 }, uContrast: { value: 0.32 }, uVignette: { value: 0.3 }, uTime: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uSaturation, uContrast, uVignette, uTime; varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      c = mix(c, c * c * (3.0 - 2.0 * c), uContrast);
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uSaturation);
      vec2 q = (vUv - 0.5) * vec2(1.0, 0.82);
      c *= mix(1.0, smoothstep(0.92, 0.3, length(q)), uVignette);
      float n = fract(sin(dot(vUv * 913.7 + uTime, vec2(12.9898, 78.233))) * 43758.5453);
      c += (n - 0.5) * 0.012;
      gl_FragColor = vec4(c, 1.0);
    }`,
};

/** Width : height of the rear-view mirror. */
export const MIRROR_ASPECT = 3.3;

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  composer!: EffectComposer;
  private renderPass!: RenderPass;
  private bloom: UnrealBloomPass | null = null;
  private blur: ShaderPass | null = null;
  private grade: ShaderPass | null = null;
  private saturation = 1.06;
  private gtao: GTAOPass | null = null;
  preset: PresetConfig;
  presetName: GraphicsPreset;
  /** Dynamic resolution: lowers the internal render scale when the frame rate sags, raises it back when there is room. */
  dynamic = true;
  scale = 1;
  private win = { t: 0, n: 0, last: 0, calm: 0, wait: 5, hold: 3 };
  private width = 1;
  private height = 1;

  constructor(readonly canvas: HTMLCanvasElement, preset: GraphicsPreset, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera) {
    this.presetName = preset;
    this.preset = PRESETS[preset];
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = false;
    this.configure(preset);
  }

  configure(preset: GraphicsPreset) {
    this.presetName = preset;
    this.preset = PRESETS[preset];
    const p = this.preset;
    this.scale = 1;
    this.win = { t: 0, n: 0, last: 0, calm: 0, wait: 5, hold: 3 };
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, p.pixelRatio));
    this.renderer.shadowMap.enabled = p.shadows;
    this.composer?.dispose();
    // The frame's own depth buffer is kept as a texture so ambient occlusion can read it instead of
    // drawing the whole scene a second time for a depth and normal pre-pass.
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const opts: THREE.RenderTargetOptions = { type: THREE.HalfFloatType };
    if (p.ao) opts.depthTexture = new THREE.DepthTexture(Math.max(1, size.x), Math.max(1, size.y));
    const target = new THREE.WebGLRenderTarget(Math.max(1, size.x), Math.max(1, size.y), opts);
    this.composer = new EffectComposer(this.renderer, target);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    this.gtao = null;
    if (p.ao) {
      this.gtao = new GTAOPass(this.scene, this.camera, this.width, this.height);
      this.gtao.blendIntensity = 0.75;
      this.gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.2, thickness: 1.5, scale: 1, samples: preset === 'ultra' ? 12 : 8 });
      // Depth comes from whichever buffer the scene was just drawn into; normals are rebuilt from
      // it. Only surfaces that write depth occlude, so soft overlays (contact shadows, light pools,
      // glows, rain, name tags) are left out by construction.
      const pass = this.gtao as unknown as { gtaoMaterial: THREE.ShaderMaterial; pdMaterial: THREE.ShaderMaterial; depthRenderMaterial: THREE.ShaderMaterial };
      this.gtao.setGBuffer(opts.depthTexture!, undefined);
      const run = this.gtao.render.bind(this.gtao);
      this.gtao.render = (renderer, writeBuffer, readBuffer, dt, mask) => {
        const depth = readBuffer.depthTexture;
        pass.gtaoMaterial.uniforms.tDepth.value = depth;
        pass.pdMaterial.uniforms.tDepth.value = depth;
        pass.depthRenderMaterial.uniforms.tDepth.value = depth;
        run(renderer, writeBuffer, readBuffer, dt, mask);
      };
      this.composer.addPass(this.gtao);
    }
    this.bloom = p.bloom ? new UnrealBloomPass(new THREE.Vector2(this.width, this.height), 0.22, 0.4, 7) : null;
    if (this.bloom) {
      // Only the light above the threshold blooms, and at most BLOOM_CAP of it. The stock pass blooms
      // a pixel's whole value once it crosses the line, so a lamp just over it glowed like a
      // floodlight, and the moon's pin-sharp glint on glossy paint (HDR values in the tens) spread
      // into a haze over the whole bonnet.
      const hp = this.bloom.materialHighPassFilter;
      hp.fragmentShader = `
        uniform sampler2D tDiffuse; uniform float luminosityThreshold; varying vec2 vUv;
        void main() {
          vec4 texel = texture2D(tDiffuse, vUv);
          float v = luminance(texel.rgb);
          float k = min(max(v - luminosityThreshold, 0.0), ${BLOOM_CAP.toFixed(1)});
          gl_FragColor = vec4(texel.rgb * (k / max(v, 1e-4)), 1.0);
        }`;
      hp.needsUpdate = true;
      this.composer.addPass(this.bloom);
    }
    this.blur = p.motionBlur ? new ShaderPass(SpeedBlurShader) : null;
    if (this.blur) this.composer.addPass(this.blur);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.grade.uniforms.uSaturation.value = this.saturation;
    this.composer.addPass(this.grade);
    if (p.smaa) this.composer.addPass(new SMAAPass());
    this.resize(this.width, this.height);
  }

  setNight(night: number) {
    if (this.bloom) {
      // The scene is HDR (sun ~4.6): only genuinely hot pixels should bloom by day, lamps by night.
      this.bloom.strength = 0.3 + night * 0.4;
      this.bloom.threshold = 6 - night * 5;
      this.bloom.radius = 0.4 + night * 0.15;
    }
  }

  /** Scene-wide saturation (weather greys the picture down). */
  setGrade(saturation: number, time = 0) {
    this.saturation = saturation;
    if (this.grade) { this.grade.uniforms.uSaturation.value = saturation; this.grade.uniforms.uTime.value = time % 17; }
  }

  setSpeedBlur(v: number) {
    if (this.blur) this.blur.uniforms.uStrength.value = v;
  }

  resize(w: number, h: number) {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
    this.renderer.setSize(this.width, this.height, false);
    this.composer.setSize(this.width, this.height);
    // Ambient occlusion is low-frequency: computing it at reduced resolution costs a third as much
    // and is indistinguishable after the denoise.
    if (this.gtao) { const k = this.renderer.getPixelRatio() * this.preset.aoScale; this.gtao.setSize(Math.round(this.width * k), Math.round(this.height * k)); }
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
  }

  render() {
    this.renderer.info.reset();
    this.composer.render();
    if (this.mirrorOn) this.renderMirror();
    this.adapt();
  }

  // ------------------------------------------------------------------ rear-view mirror
  /** Camera for the rear-view mirror; Game places it each frame and sets mirrorOn. */
  readonly mirrorCam = new THREE.PerspectiveCamera(17, MIRROR_ASPECT, 2, 200);
  mirrorOn = false;
  private mirrorFrame = 0;
  private mirror: { rt: THREE.WebGLRenderTarget; scene: THREE.Scene; cam: THREE.OrthographicCamera; mat: THREE.MeshBasicMaterial } | null = null;

  /** The mirror's place on screen in CSS pixels (top centre). The HUD's frame uses the same rule. */
  static mirrorRect(w: number) {
    const mw = Math.min(400, Math.max(220, w * 0.28)), mh = mw / MIRROR_ASPECT;
    return { x: (w - mw) / 2, y: 10, w: mw, h: mh };
  }

  /**
   * Draws the scene behind the car into a small target and pastes it, mirrored left to right like
   * a real mirror, at the top of the screen. It skips the post-processing, reuses this frame's
   * shadow maps, sees 200 m, and redraws its picture every other frame (30 Hz is plenty for a
   * glance), so it costs about a third of a main pass on average.
   */
  private renderMirror() {
    const r = this.renderer, pr = r.getPixelRatio();
    const rect = Renderer.mirrorRect(this.width);
    const pw = Math.max(1, Math.round(rect.w * pr)), ph = Math.max(1, Math.round(rect.h * pr));
    if (!this.mirror) {
      const rt = new THREE.WebGLRenderTarget(pw, ph, { type: THREE.HalfFloatType, samples: this.preset.smaa ? 4 : 0 });
      const mat = new THREE.MeshBasicMaterial({ map: rt.texture, depthTest: false, depthWrite: false });
      rt.texture.repeat.set(-1, 1);
      rt.texture.offset.set(1, 0);
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
      this.mirror = { rt, scene, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), mat };
    }
    const m = this.mirror;
    const resized = m.rt.width !== pw || m.rt.height !== ph;
    if (resized) m.rt.setSize(pw, ph);
    if (resized || (this.mirrorFrame++ & 1) === 0) {
      this.mirrorCam.updateProjectionMatrix();
      const shadows = r.shadowMap.autoUpdate;
      r.shadowMap.autoUpdate = false;
      r.setRenderTarget(m.rt);
      r.render(this.scene, this.mirrorCam);
      r.setRenderTarget(null);
      r.shadowMap.autoUpdate = shadows;
    }
    const autoClear = r.autoClear;
    r.autoClear = false;
    r.setViewport(rect.x, this.height - rect.y - rect.h, rect.w, rect.h);
    r.render(m.scene, m.cam);
    r.setViewport(0, 0, this.width, this.height);
    r.autoClear = autoClear;
  }

  /**
   * Holds the frame rate by trading resolution: one-second windows under 52 fps step the render
   * scale down (to 60% of the preset at most); a run of clean windows steps it back up, waiting
   * longer after each step down so it settles instead of hunting.
   */
  private adapt() {
    const now = performance.now(), w = this.win;
    const dt = now - w.last;
    w.last = now;
    if (!this.dynamic || dt > 250 || dt <= 0) { w.t = 0; w.n = 0; return; }
    w.t += dt; w.n++;
    if (w.t < 1000) return;
    const fps = (w.n * 1000) / w.t;
    w.t = 0; w.n = 0;
    if (w.hold > 0) { w.hold--; return; } // let a new size or preset settle first
    let next = this.scale;
    if (fps < 52 && this.scale > 0.6) { next = Math.max(0.6, this.scale - (fps < 40 ? 0.2 : 0.1)); w.calm = 0; w.wait = Math.min(60, Math.round(w.wait * 1.6)); }
    else if (fps >= 57.5) { if (++w.calm >= w.wait && this.scale < 1) { next = Math.min(1, this.scale + 0.1); w.calm = 0; } }
    else w.calm = 0;
    if (next !== this.scale) {
      this.scale = Math.round(next * 100) / 100;
      w.hold = 2;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.preset.pixelRatio) * this.scale);
      this.resize(this.width, this.height);
    }
  }

  setDynamic(on: boolean) {
    this.dynamic = on;
    if (!on && this.scale !== 1) {
      this.scale = 1;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.preset.pixelRatio));
      this.resize(this.width, this.height);
    }
  }

  info() {
    const i = this.renderer.info;
    return { calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures };
  }

  dispose() {
    if (this.mirror) { this.mirror.rt.dispose(); this.mirror.mat.dispose(); }
    this.composer.dispose();
    this.renderer.dispose();
  }
}
