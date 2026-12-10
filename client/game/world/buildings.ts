// Buildings. Every building is one instanced box whose facade is drawn by a procedural shader:
// the window grid is fitted to each wall's real size, and the wall is built up from layers the
// way a real elevation is — plinth, shop fronts with fascia signs, piers, floors of windows with
// frames, sills, lintels and blinds, spandrels, string courses and a parapet — in one of several
// constructions (brick, stucco, precast concrete, stone piers, glass curtain wall, timber siding,
// corrugated steel, stacked containers). Weathering (streaks under sills, grime at the base, patchy
// fading) keeps large walls from looking flat. Fine detail fades out with distance, which is the
// facade's level of detail. On top of that sits real geometry that breaks the box silhouette and
// casts its own shadows: cornices, street canopies, shop awnings, balconies, blade signs, chimneys
// and rooftop plant.

import * as THREE from 'three';
import type { Building, World } from '../../../shared/maps/world';
import { mulberry32 } from '../../../shared/math/rng';
import { chunked, track, type Chunk } from './instancing';
import { DISTRICT_INSET } from './district';

const WALL_COLORS: Record<string, number[]> = {
  tower: [0x8d939b, 0x6e7680, 0xa7a49c, 0x59616b, 0xb9b4a8, 0x66717b],
  office: [0xb3a48f, 0x9c8f80, 0x8b8f93, 0xc2b8a3, 0x8a7a6c, 0xa0a8ae],
  shop: [0xc9b79c, 0xb08a76, 0xd2c9ba, 0x96a399, 0xb59573, 0x9c9fa6],
  house: [0xe0d6c5, 0xd3c2a3, 0xbcc6c9, 0xdcc3af, 0xc5cfbc, 0xa9b6c4, 0xe9e0d0, 0xc7a98e],
  warehouse: [0x8c949b, 0x9b8c78, 0x7a8a8a, 0xa7a29a, 0x6f7f8f],
  containers: [0xa5372e, 0x2f5d9c, 0x35804a, 0xc27520, 0x7d7f82, 0xcfcfc8],
  garage: [0x8f8b84], station: [0xe4e2dc], kiosk: [0xd0c6b0],
};

const KIND_ID: Record<string, number> = { tower: 0, office: 1, shop: 1, station: 1, kiosk: 1, house: 2, warehouse: 3, garage: 3, containers: 4 };

/** Ground-floor bay width and count, shared by the shader and the awning geometry so they line up. */
const BAY = 5.5;
const GROUND_H = 4.4;

const FACADE_COMMON = /* glsl */ `
  uniform float uNight;
  varying vec4 vInfo; varying vec3 vFac; varying vec3 vObjN; varying vec2 vDim;
  float gGlass; float gRough; float gMetal; vec3 gEmis; vec3 gTilt;
  float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p){ vec2 i = floor(p), u = fract(p); u = u * u * (3.0 - 2.0 * u);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y); }
  float rectD(vec2 p, vec2 lo, vec2 hi){ vec2 d = min(p - lo, hi - p); return min(d.x, d.y); }
  float aa(float d, float w){ return smoothstep(-w, w, d); }
  vec3 pick4(float k, vec3 a, vec3 b, vec3 c, vec3 d){ return k < 0.25 ? a : (k < 0.5 ? b : (k < 0.75 ? c : d)); }
`;

const FACADE_COLOR = /* glsl */ `
  {
    float kind = vInfo.x, style = vInfo.y, seed = vInfo.z + vDim.y;
    float H = vDim.x, W = vFac.z;
    vec2 f = vFac.xy;
    vec3 wallCol = diffuseColor.rgb;
    vec3 col = wallCol;
    float px = max(fwidth(f.x), fwidth(f.y));
    float aw = px * 0.75 + 0.003;
    float detail = smoothstep(0.1, 0.02, px);
    gGlass = 0.0; gRough = 0.86; gMetal = 0.0; gEmis = vec3(0.0); gTilt = vec3(0.0);
    float night = uNight;

    if (abs(vObjN.y) > 0.5) {
      // Flat roof: gravel and felt, a little patchy.
      col = mix(vec3(0.2, 0.2, 0.21), vec3(0.31, 0.3, 0.29), vnoise(f * 0.45 + seed * 9.0));
      col *= 0.9 + 0.2 * vnoise(f * 3.0);
      gRough = 0.95;
    } else {
      float commercial = step(kind, 1.5);
      float groundH = commercial * min(${GROUND_H.toFixed(1)}, H - 1.2);
      float parapet = kind > 1.5 && kind < 2.5 ? 0.3 : (kind > 2.5 ? 0.5 : 0.95);
      float bodyH = max(H - groundH - parapet, 0.5);
      // type: 0 curtain wall, 1 brick, 2 concrete ribbon, 3 stone piers, 4 stucco, 5 siding, 6 steel shed, 7 containers
      float type = 4.0;
      if (kind < 0.5) type = style < 0.5 ? 0.0 : (style < 1.5 ? 3.0 : (style < 2.5 ? 0.0 : 2.0));
      else if (kind < 1.5) type = style < 0.5 ? 1.0 : (style < 1.5 ? 2.0 : (style < 2.5 ? 4.0 : 1.0));
      else if (kind < 2.5) type = mod(style, 2.0) < 0.5 ? 5.0 : 4.0;
      else if (kind < 3.5) type = 6.0;
      else type = 7.0;
      float floorH0 = kind < 0.5 ? 3.8 : (kind < 1.5 ? 3.3 : 2.9);
      float colW0 = type < 0.5 ? 1.6 : (type == 3.0 ? 2.6 : (type == 2.0 ? 2.0 : (kind > 1.5 ? 3.4 : 2.7)));
      float nF = max(1.0, floor(bodyH / floorH0 + 0.5));
      float floorH = bodyH / nF;
      float nC = max(1.0, floor(W / colW0 + 0.5));
      float colW = W / nC;
      vec2 cf = vec2(f.x / colW, (f.y - groundH) / floorH);
      vec2 cell = floor(cf);
      vec2 q = fract(cf) * vec2(colW, floorH);
      float inBody = step(groundH, f.y) * step(f.y, H - parapet);
      float glass = 0.0, frame = 0.0, blind = 0.0, spandrel = 0.0;
      vec3 frameCol = vec3(0.08, 0.085, 0.09);
      float winTop = floorH; // top edge of the glazing within the cell

      // ---- wall material
      if (type == 1.0) {
        vec3 brick = pick4(fract(seed * 3.7), vec3(0.42, 0.2, 0.15), vec3(0.33, 0.22, 0.17), vec3(0.55, 0.44, 0.31), vec3(0.27, 0.19, 0.17));
        vec2 b = vec2(f.x / 0.225, f.y / 0.075);
        b.x += 0.5 * mod(floor(b.y), 2.0);
        vec2 bi = floor(b), bf = fract(b);
        float mortar = 1.0 - aa(min(min(bf.x, 1.0 - bf.x) * 0.225, min(bf.y, 1.0 - bf.y) * 0.075) - 0.006, aw);
        vec3 fine = mix(brick * (0.8 + 0.4 * h21(bi + seed)), vec3(0.6, 0.58, 0.54), mortar * 0.7);
        col = mix(brick * 0.98, fine, detail);
        gRough = 0.92;
      } else if (type == 2.0) {
        col = wallCol * (0.9 + 0.16 * vnoise(f * 0.8 + seed * 40.0));
        float seam = 1.0 - aa(min(min(q.x, colW - q.x), min(q.y, floorH - q.y)) - 0.012, aw);
        col *= 1.0 - 0.3 * seam * detail;
        gRough = 0.9;
      } else if (type == 3.0) {
        col = wallCol * (0.94 + 0.1 * vnoise(f * 0.6 + seed * 20.0));
        vec2 blk = vec2(f.x / 1.2, f.y / 0.6);
        blk.x += 0.5 * mod(floor(blk.y), 2.0);
        vec2 kf = fract(blk);
        col *= 1.0 - 0.22 * detail * (1.0 - aa(min(min(kf.x, 1.0 - kf.x) * 1.2, min(kf.y, 1.0 - kf.y) * 0.6) - 0.008, aw));
      } else if (type == 4.0) {
        col = wallCol * (0.93 + 0.12 * vnoise(f * 1.1 + seed * 30.0)) + (h21(floor(f * 45.0)) - 0.5) * 0.035 * detail;
      } else if (type == 5.0) {
        float lap = fract(f.y / 0.17);
        col = wallCol * (1.0 - 0.16 * detail * smoothstep(0.75, 1.0, lap)) * (0.97 + 0.06 * vnoise(vec2(f.x * 0.4, floor(f.y / 0.17))));
        gRough = 0.8;
      } else if (type == 6.0) {
        float rib = 0.5 + 0.5 * sin(f.x * 31.4159);
        col = wallCol * mix(1.0, 0.86 + 0.22 * rib, detail);
        gRough = 0.55; gMetal = 0.35;
      } else if (type == 7.0) {
        // Stacked shipping containers: each cell of the stack is its own box with its own paint.
        vec2 cc = vec2(floor(f.x / 6.06), floor(f.y / 2.6));
        vec2 cq = vec2(fract(f.x / 6.06) * 6.06, fract(f.y / 2.6) * 2.6);
        float r = h21(cc + seed * 13.0);
        vec3 paint = r < 0.55 ? wallCol : pick4(fract(r * 7.3), vec3(0.62, 0.2, 0.16), vec3(0.17, 0.33, 0.56), vec3(0.2, 0.46, 0.28), vec3(0.72, 0.43, 0.13));
        float rib = 0.5 + 0.5 * sin(f.x * 22.0);
        col = paint * (0.8 + 0.25 * h21(cc * 3.1 + 1.7)) * mix(1.0, 0.8 + 0.3 * rib, detail);
        float edge = 1.0 - aa(min(min(cq.x, 6.06 - cq.x), min(cq.y, 2.6 - cq.y)) - 0.05, aw);
        col *= 1.0 - 0.45 * edge;
        float mark = step(0.72, h21(cc + 4.4)) * aa(rectD(cq, vec2(0.7, 1.5), vec2(2.3, 2.1)), aw);
        col = mix(col, vec3(0.86), mark * 0.8 * detail);
        col *= 1.0 - 0.25 * vnoise(vec2(f.x * 2.5, f.y * 0.35) + seed) * smoothstep(0.3, 0.9, vnoise(cc * 2.3 + f * 0.2));
        gRough = 0.6; gMetal = 0.25;
      }

      // ---- glazing
      if (type == 0.0) {
        // Curtain wall: glass from slab to slab, opaque spandrel glass over the floor edge, slim mullions.
        vec3 tint = pick4(fract(seed * 5.3 + style * 0.31), vec3(0.34, 0.5, 0.54), vec3(0.4, 0.47, 0.56), vec3(0.5, 0.42, 0.33), vec3(0.2, 0.24, 0.28));
        float mull = aa(min(q.x, colW - q.x) - 0.035, aw);
        float tran = aa(min(q.y, floorH - q.y) - 0.03, aw) * aa(abs(q.y - 0.95) - 0.025, aw);
        glass = mull * tran * inBody;
        frame = (1.0 - mull * tran) * inBody;
        spandrel = step(q.y, 0.95) * glass;
        frameCol = mix(vec3(0.1, 0.105, 0.11), vec3(0.42, 0.43, 0.45), step(0.6, fract(seed * 9.1)));
        col = tint;
        winTop = floorH - 0.03;
      } else if (type == 1.0 || type == 4.0) {
        vec2 lo = vec2(colW * 0.24, 0.95), hi = vec2(colW * 0.76, floorH - 0.55);
        float d = rectD(q, lo, hi);
        float open = aa(d, aw) * inBody;
        glass = aa(d - 0.07, aw) * inBody;
        glass *= aa(abs(q.x - colW * 0.5) - 0.022, aw) * aa(abs(q.y - (lo.y + (hi.y - lo.y) * 0.62)) - 0.02, aw);
        frame = open - glass;
        frameCol = mix(vec3(0.82, 0.8, 0.76), vec3(0.1, 0.1, 0.11), step(0.5, fract(seed * 11.3)));
        // Stone sill and lintel, with the streak of dirt that washes down from every sill.
        float sill = aa(rectD(q, vec2(lo.x - 0.1, lo.y - 0.13), vec2(hi.x + 0.1, lo.y)), aw) * inBody;
        float lintel = aa(rectD(q, vec2(lo.x - 0.12, hi.y), vec2(hi.x + 0.12, hi.y + 0.2)), aw) * inBody;
        vec3 stone = vec3(0.7, 0.68, 0.63);
        col = mix(col, stone, sill * 0.92);
        col = mix(col, type == 1.0 ? col * 0.8 + stone * 0.12 : stone * 0.95, lintel * 0.9);
        col *= 1.0 - 0.3 * aa(rectD(q, vec2(lo.x - 0.1, lo.y - 0.2), vec2(hi.x + 0.1, lo.y - 0.13)), aw) * inBody;
        float streak = aa(min(q.x - lo.x + 0.1, hi.x + 0.1 - q.x), 0.08) * smoothstep(lo.y - 0.13, lo.y - 1.1, q.y) * step(q.y, lo.y - 0.13);
        col *= 1.0 - 0.2 * streak * (0.4 + 0.6 * vnoise(vec2(f.x * 7.0, f.y * 0.5))) * inBody;
        if (type == 4.0) col = mix(col, stone * 0.92, (1.0 - aa(q.y - 0.16, aw)) * inBody * 0.85);
        winTop = hi.y - 0.07;
      } else if (type == 2.0) {
        float band = aa(min(q.y - 1.0, floorH - 0.65 - q.y), aw) * aa(min(f.x - 0.55, W - 0.55 - f.x), aw) * inBody;
        glass = aa(min(q.y - 1.05, floorH - 0.7 - q.y), aw) * aa(min(f.x - 0.6, W - 0.6 - f.x), aw) * aa(min(q.x, colW - q.x) - 0.035, aw) * inBody;
        frame = band - glass;
        float streak = smoothstep(1.0, 0.0, q.y) * step(q.y, 1.0);
        col *= 1.0 - 0.16 * streak * vnoise(vec2(f.x * 5.0, f.y * 0.4)) * inBody;
        winTop = floorH - 0.7;
      } else if (type == 3.0) {
        float inCol = aa(min(q.x - colW * 0.24, colW * 0.76 - q.x), aw) * inBody;
        float d = rectD(q, vec2(colW * 0.24, 0.9), vec2(colW * 0.76, floorH - 0.12));
        glass = aa(d - 0.06, aw) * aa(abs(q.x - colW * 0.5) - 0.025, aw) * inBody;
        frame = aa(d, aw) * inBody - glass;
        // Cast-metal spandrel panel between the windows of each bay.
        vec3 panel = mix(vec3(0.16, 0.19, 0.18), vec3(0.24, 0.2, 0.15), step(0.5, fract(seed * 6.1)));
        float sp = inCol * (1.0 - aa(d, aw));
        col = mix(col, panel * (0.85 + 0.3 * step(0.5, fract(q.y * 6.0)) * detail), sp);
        gMetal = mix(gMetal, 0.5, sp); gRough = mix(gRough, 0.5, sp);
        winTop = floorH - 0.18;
      } else if (type == 5.0) {
        vec2 lo = vec2(colW * 0.3, 0.9), hi = vec2(colW * 0.7, 2.25);
        float isDoor = step(f.y, floorH) * step(abs(cell.x - floor(nC * (0.25 + 0.5 * fract(seed * 4.7)))), 0.5);
        float d = rectD(q, lo, hi);
        float open = aa(d + 0.09, aw) * inBody * (1.0 - isDoor);
        glass = aa(d, aw) * inBody * (1.0 - isDoor);
        glass *= aa(abs(q.x - colW * 0.5) - 0.02, aw) * aa(abs(q.y - 1.6) - 0.02, aw);
        frame = open - glass;
        frameCol = vec3(0.9, 0.89, 0.86);
        // Shutters either side of the window.
        vec3 shut = pick4(fract(seed * 8.3), vec3(0.16, 0.24, 0.2), vec3(0.14, 0.18, 0.28), vec3(0.3, 0.14, 0.12), vec3(0.2, 0.2, 0.21));
        float sh = (aa(rectD(q, vec2(lo.x - 0.42, lo.y), vec2(lo.x - 0.1, hi.y)), aw) + aa(rectD(q, vec2(hi.x + 0.1, lo.y), vec2(hi.x + 0.42, hi.y)), aw)) * inBody * (1.0 - isDoor) * step(0.35, fract(seed * 2.9));
        col = mix(col, shut * (0.85 + 0.25 * step(0.5, fract(q.y * 9.0)) * detail), sh);
        // Front door with a step and a small light above.
        vec2 dlo = vec2(colW * 0.5 - 0.5, 0.18), dhi = vec2(colW * 0.5 + 0.5, 2.25);
        float dd = rectD(q, dlo, dhi);
        float door = aa(dd, aw) * isDoor;
        vec3 doorCol = pick4(fract(seed * 6.7), vec3(0.4, 0.1, 0.09), vec3(0.1, 0.17, 0.3), vec3(0.3, 0.2, 0.12), vec3(0.12, 0.26, 0.2));
        col = mix(col, vec3(0.9, 0.89, 0.86), aa(dd + 0.1, aw) * isDoor);
        col = mix(col, doorCol * (0.9 + 0.2 * aa(rectD(q, dlo + 0.14, dhi - 0.14), aw)), door);
        gEmis += night * vec3(1.0, 0.75, 0.45) * 1.6 * isDoor * aa(0.09 - length(q - vec2(colW * 0.5, 2.5)), 0.03);
        // Foundation, corner boards and the eaves fascia.
        col = mix(col, vec3(0.42, 0.42, 0.41), 1.0 - aa(f.y - 0.4, aw));
        col = mix(col, vec3(0.9, 0.89, 0.86), 1.0 - aa(min(f.x, W - f.x) - 0.13, aw));
        winTop = hi.y;
      } else if (type == 6.0) {
        // Shed: block dado, clerestory glazing under the eaves and roller doors along the base.
        col = mix(col, vec3(0.45, 0.45, 0.44) * (0.9 + 0.2 * h21(floor(vec2(f.x / 0.44, f.y / 0.22)))), 1.0 - aa(f.y - 1.3, aw));
        float nB = max(1.0, floor(W / 11.0 + 0.5));
        float bw = W / nB, bx = fract(f.x / bw) * bw;
        float cl = aa(rectD(vec2(bx, f.y), vec2(1.2, H - 2.3), vec2(bw - 1.2, H - 1.1)), aw);
        glass = cl * aa(abs(fract(bx / 1.3) - 0.5) * 1.3 - 0.03, aw);
        frame = cl - glass;
        float dr = aa(rectD(vec2(bx, f.y), vec2(bw * 0.5 - 2.3, 0.0), vec2(bw * 0.5 + 2.3, 4.3)), aw) * step(0.35, h21(vec2(floor(f.x / bw), seed)));
        col = mix(col, vec3(0.62, 0.63, 0.64) * (0.82 + 0.2 * step(0.5, fract(f.y / 0.3)) * detail), dr);
        col = mix(col, vec3(0.75, 0.6, 0.1), dr * (1.0 - aa(f.y - 0.25, aw)) * step(0.5, fract(bx * 2.0 + f.y * 2.0)));
        col *= 1.0 - 0.28 * vnoise(vec2(f.x * 3.0, f.y * 0.3) + seed) * smoothstep(H * 0.4, H, f.y) * (1.0 - dr);
        winTop = H - 1.1;
        q = vec2(bx, f.y - (H - 2.3)); cell = vec2(floor(f.x / bw), 0.0);
      }

      // ---- ground floor of commercial buildings: plinth, piers, shop fronts and fascia signs
      if (groundH > 0.5 && f.y < groundH) {
        float nB = max(1.0, floor(W / ${BAY.toFixed(1)} + 0.5));
        float bw = W / nB;
        float bcell = floor(f.x / bw), bx = fract(f.x / bw) * bw;
        float br = h21(vec2(bcell, seed * 19.0));
        vec3 base = type == 0.0 ? vec3(0.2, 0.2, 0.21) : wallCol * 0.72;
        col = base * (0.92 + 0.14 * vnoise(f * 0.9));
        float d = rectD(vec2(bx, f.y), vec2(0.42, 0.5), vec2(bw - 0.42, min(3.15, groundH - 1.05)));
        float open = aa(d, aw);
        glass = aa(d - 0.06, aw) * aa(abs(fract(bx / (bw / 3.0)) - 0.5) * (bw / 3.0) - 0.028, aw) * aa(abs(f.y - 2.45) - 0.025, aw);
        frame = open - glass;
        frameCol = mix(vec3(0.09, 0.09, 0.1), vec3(0.5, 0.5, 0.52), step(0.7, br));
        col = mix(col, vec3(0.17, 0.17, 0.18), 1.0 - aa(f.y - 0.45, aw));
        float fd = rectD(vec2(bx, f.y), vec2(0.3, groundH - 1.0), vec2(bw - 0.3, groundH - 0.2));
        float fascia = aa(fd, aw);
        if (kind > 0.5) {
          // An original shop sign: a coloured board with a row of blocky letter shapes.
          vec3 board = pick4(fract(br * 5.1), vec3(0.08, 0.09, 0.1), vec3(0.42, 0.07, 0.07), vec3(0.06, 0.2, 0.16), vec3(0.08, 0.13, 0.3));
          board = br > 0.82 ? vec3(0.8, 0.76, 0.66) : board;
          vec3 ink = br > 0.82 ? vec3(0.1, 0.1, 0.12) : pick4(fract(br * 9.7), vec3(0.95, 0.93, 0.88), vec3(0.98, 0.8, 0.25), vec3(0.95, 0.93, 0.88), vec3(0.45, 0.9, 0.95));
          float lx = (bx - 0.3) / (bw - 0.6);
          float n = 9.0 + floor(br * 6.0);
          float li = floor(lx * n), lf = fract(lx * n);
          float letter = step(0.2, lx) * step(lx, 0.8) * step(0.22, h21(vec2(li, bcell + seed * 31.0))) * aa(min(lf - 0.14, 0.86 - lf) / n * (bw - 0.6), aw)
            * aa(min(f.y - (groundH - 0.82), groundH - 0.38 - f.y), aw);
          letter *= mix(1.0, step(0.3, fract(f.y * 3.1 + li * 0.37)) , 0.35);
          vec3 sign = mix(board, ink, letter * detail + letter * (1.0 - detail) * 0.45);
          col = mix(col, sign, fascia);
          gEmis += night * fascia * (board * 0.25 + ink * letter * 1.3);
          gRough = mix(gRough, 0.45, fascia);
        } else {
          col = mix(col, vec3(0.1, 0.1, 0.11), fascia);
          gEmis += night * vec3(1.0, 0.86, 0.66) * 1.6 * aa(0.05 - abs(f.y - (groundH - 0.95)), 0.02) * step(0.42, bx) * step(bx, bw - 0.42);
        }
        q = vec2(bx, f.y); cell = vec2(bcell, -1.0); winTop = min(3.15, groundH - 1.05) - 0.06;
        spandrel = 0.0;
        // Something to look at behind the shop glass.
        blind = -1.0;
      }

      // ---- parapet and coping
      if (kind != 2.0 && type < 6.5) {
        float top = aa(f.y - (H - parapet), aw);
        col = mix(col, (type == 0.0 ? vec3(0.16, 0.165, 0.17) : col * 0.94), top * (1.0 - glass));
        col = mix(col, vec3(0.62, 0.61, 0.58), aa(f.y - (H - 0.2), aw));
        col *= 1.0 - 0.35 * aa(0.035 - abs(f.y - (H - parapet)), aw);
        col *= 1.0 - 0.16 * smoothstep(1.6, 0.0, H - parapet - f.y) * vnoise(vec2(f.x * 2.2, 3.0 + seed)) * inBody * (1.0 - glass);
      } else if (kind == 2.0) {
        col = mix(col, vec3(0.9, 0.89, 0.86), aa(f.y - (H - 0.26), aw));
      }

      // ---- what is behind the glass
      vec2 wc = cell + seed * 17.0;
      float rnd = h21(wc);
      vec3 room = vec3(0.028, 0.032, 0.038) + rnd * 0.03;
      float lit = step(0.7 - night * 0.04, h21(cell * 1.7 + seed)) * night;
      vec3 lamp = mix(vec3(1.0, 0.72, 0.4), vec3(0.78, 0.87, 1.0), step(0.72, h21(cell + 3.1)));
      if (blind < -0.5) {
        // Shop display: stock on shelves, brightly lit after dark.
        vec3 stock = pick4(h21(vec2(floor(q.x * 2.2), floor(q.y * 2.0)) + wc), vec3(0.35, 0.16, 0.12), vec3(0.14, 0.24, 0.32), vec3(0.4, 0.34, 0.2), vec3(0.2, 0.3, 0.2));
        room = mix(room, stock * 0.5, smoothstep(2.2, 0.8, q.y) * 0.75 * detail);
        gEmis += glass * night * mix(vec3(1.0, 0.86, 0.66), stock * 2.0, 0.45) * (0.3 + 0.35 * rnd);
        blind = 0.0;
      } else {
        float bl = h21(wc * 1.3 + 7.0);
        float drop = bl < 0.3 ? 0.0 : (bl - 0.3) / 0.7;
        blind = (type == 0.0 ? step(0.55, bl) : 1.0) * step(winTop - drop * drop * 1.5, q.y) * (1.0 - spandrel);
        vec3 blindCol = mix(vec3(0.62, 0.6, 0.55), vec3(0.74, 0.75, 0.76), h21(wc + 2.2)) * (0.86 + 0.14 * step(0.5, fract(q.y * 14.0)) * detail);
        room = mix(room, blindCol * (type == 0.0 ? 0.45 : 0.85), blind);
        gEmis += glass * lit * (1.0 - spandrel) * lamp * (0.25 + 0.75 * h21(cell + 7.3)) * mix(0.8, 1.2, blind) * 0.42;
      }
      // The reveal: glass sits back in the wall, so its top edge is in shadow.
      float reveal = 1.0 - 0.55 * smoothstep(0.34, 0.0, winTop - q.y) * (type == 0.0 ? 0.0 : 1.0);
      vec3 glassCol = type == 0.0 ? mix(col * (spandrel > 0.5 ? 0.5 : 1.0), room, 0.35 * (1.0 - spandrel)) : room * reveal;
      col = mix(col, frameCol, clamp(frame, 0.0, 1.0));
      col = mix(col, glassCol, glass);
      gGlass = glass;
      float fr = clamp(frame, 0.0, 1.0);
      gRough = mix(mix(gRough, 0.38, fr), type == 0.0 ? 0.05 : 0.07, glass);
      gMetal = mix(mix(gMetal, 0.55, fr), type == 0.0 ? 0.82 - spandrel * 0.25 : 0.0, glass);
      // No two panes sit perfectly flat: each reflects a slightly different piece of sky.
      gTilt = (vec3(h21(wc + 0.3), h21(wc + 1.9), h21(wc + 4.1)) - 0.5) * (type == 0.0 ? 0.075 : 0.045) * glass;
      // Weathering on everything that is not glass.
      float wall = 1.0 - glass;
      col *= 1.0 - wall * (0.14 * vnoise(f * 0.11 + seed * 50.0) + 0.1 * smoothstep(2.2, 0.0, f.y));
    }
    diffuseColor.rgb = col;
  }
`;

export function facadeMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0 });
  const uniforms = { uNight: { value: 0 } };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = uniforms.uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 aInfo; varying vec4 vInfo; varying vec3 vFac; varying vec3 vObjN; varying vec2 vDim;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vec3 lp = position * sc;
        vObjN = normal;
        float wdt = abs(normal.x) > 0.5 ? sc.z : sc.x;
        float along = abs(normal.x) > 0.5 ? lp.z : lp.x;
        vFac = abs(normal.y) > 0.5 ? vec3(lp.x, lp.z, 0.0) : vec3(along + wdt * 0.5, lp.y - 0.4, wdt);
        vDim = vec2(sc.y - 0.4, normal.x * 0.37 + normal.z * 0.71);
        vInfo = aInfo;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${FACADE_COMMON}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FACADE_COLOR}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = gMetal;')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + gTilt);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += gEmis;');
  };
  mat.customProgramCacheKey = () => 'facade-v2';
  return { mat, uniforms };
}

interface NightValue { value: number }

/** Builds every building plus its architectural trim. Returns the values to drive with the night factor. */
export function buildBuildings(w: World, root: THREE.Group, chunks: Chunk[], detail: 'low' | 'full' = 'full', district: Set<Building> = new Set()): NightValue[] {
  const night: NightValue[] = [];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const based = unit.clone();
  based.translate(0, 0.5, 0);

  // ---- the boxes
  const parts: { b: Building; y: number; w: number; h: number; d: number; color: number; tier: number }[] = [];
  for (const b of w.buildings) {
    // District buildings get kit facades (district.ts); their boxes sit just behind the kit's wall plane.
    const inset = district.has(b) ? DISTRICT_INSET * 2 : 0;
    parts.push({ b, y: b.y, w: b.w - inset, h: b.h, d: b.d - inset, color: b.color, tier: 0 });
    let y = b.y + b.h;
    for (const t of b.tiers ?? []) { parts.push({ b, y, w: t.w, h: t.h, d: t.d, color: b.color + 1, tier: 1 }); y += t.h; }
  }
  const { mat, uniforms } = facadeMaterial();
  night.push(uniforms.uNight);
  const info = new Float32Array(parts.length * 4);
  const im = new THREE.InstancedMesh(based.clone(), mat, parts.length);
  parts.forEach((t, i) => {
    q.setFromAxisAngle(up, -t.b.rot);
    m4.compose(p.set(t.b.x, t.y - 0.4, t.b.z), q, s.set(t.w, t.h + 0.4, t.d));
    im.setMatrixAt(i, m4);
    const pal = WALL_COLORS[t.b.kind] ?? WALL_COLORS.office;
    im.setColorAt(i, c.set(pal[t.color % pal.length]));
    info.set([KIND_ID[t.b.kind] ?? 1, t.b.style, Math.abs((t.b.x * 0.013 + t.b.z * 0.007) % 1) + t.tier * 0.013, t.tier], i * 4);
  });
  im.geometry.setAttribute('aInfo', new THREE.InstancedBufferAttribute(info, 4));
  im.castShadow = true;
  im.receiveShadow = true;
  im.computeBoundingSphere();
  root.add(im);

  // ---- instanced trim. Everything is placed in the building's own frame (x along width, z along depth).
  type Item = { b: Building; x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw?: number; tilt?: number; color?: number };
  const layer = (all: Item[], geo: THREE.BufferGeometry, material: THREE.Material, shadow: boolean, range = 1.5) => {
    if (!all.length) return null;
    const e = new THREE.Euler(), lq = new THREE.Quaternion(), off = new THREE.Vector3();
    for (const items of chunked(all, (it) => it.b)) {
      const mesh = new THREE.InstancedMesh(geo, material, items.length);
      items.forEach((it, i) => {
        q.setFromAxisAngle(up, -it.b.rot);
        off.set(it.x, 0, it.z).applyQuaternion(q);
        lq.setFromEuler(e.set(it.tilt ?? 0, it.yaw ?? 0, 0, 'YXZ'));
        m4.compose(p.set(it.b.x + off.x, it.y, it.b.z + off.z), q.clone().multiply(lq), s.set(it.sx, it.sy, it.sz));
        mesh.setMatrixAt(i, m4);
        if (it.color !== undefined) mesh.setColorAt(i, c.set(it.color));
      });
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      root.add(mesh);
      track(chunks, mesh, range);
    }
    return true;
  };
  /** The four faces of a footprint: centre offset, outward yaw and the face's length. */
  const faces = (bw: number, bd: number) => [
    { x: 0, z: bd / 2, yaw: 0, len: bw }, { x: 0, z: -bd / 2, yaw: Math.PI, len: bw },
    { x: bw / 2, z: 0, yaw: Math.PI / 2, len: bd }, { x: -bw / 2, z: 0, yaw: -Math.PI / 2, len: bd },
  ];
  const hash = (a: number, b: number) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };

  const stone: Item[] = [], dark: Item[] = [], awnings: Item[] = [], balconies: Item[] = [], rails: Item[] = [], signs: Item[] = [], plant: Item[] = [], chimneys: Item[] = [], masts: Item[] = [], beacons: Item[] = [];
  const AWNING = [0x7a1f1c, 0x1d4a3a, 0x1c2f55, 0xb8ad94, 0x2a2b2e, 0x8a5a1e];
  const SIGN = [0xff4a5e, 0x3fd0ff, 0xffc247, 0x6dff9a, 0xff7ad1, 0xf2f2f2];
  const rng = mulberry32(99);
  for (const b of w.buildings) {
    const kind = KIND_ID[b.kind] ?? 1;
    const tiersH = b.tiers?.reduce((a, t) => a + t.h, 0) ?? 0;
    const top = b.y + b.h;
    const seed = Math.abs((b.x * 0.013 + b.z * 0.007) % 1);
    if (kind <= 1 && !district.has(b)) {
      // Cornice at the roof line, and a canopy over the pavement on the taller blocks.
      stone.push({ b, x: 0, y: top - 0.12, z: 0, sx: b.w + 0.5, sy: 0.3, sz: b.d + 0.5 });
      let y = top;
      for (const t of b.tiers ?? []) { y += t.h; stone.push({ b, x: 0, y: y - 0.12, z: 0, sx: t.w + 0.4, sy: 0.28, sz: t.d + 0.4 }); }
      if (detail === 'full' && kind === 0 && b.h > 14) dark.push({ b, x: 0, y: b.y + GROUND_H + 0.05, z: 0, sx: b.w + 1.5, sy: 0.22, sz: b.d + 1.5 });
      const groundH = Math.min(GROUND_H, b.h - 1.2);
      if (detail === 'full' && kind === 1 && groundH > 3.2) {
        faces(b.w, b.d).forEach((f, fi) => {
          const nB = Math.max(1, Math.floor(f.len / BAY + 0.5)), bw = f.len / nB;
          for (let k = 0; k < nB; k++) {
            const r = hash(b.x + k * 3.1 + fi * 17.3, b.z + fi);
            const along = -f.len / 2 + (k + 0.5) * bw;
            const ox = Math.cos(f.yaw) * along, oz = -Math.sin(f.yaw) * along;
            if (r < 0.42 && b.kind !== 'station') {
              awnings.push({ b, x: f.x + ox + Math.sin(f.yaw) * 0.62, y: b.y + groundH - 1.28, z: f.z + oz + Math.cos(f.yaw) * 0.62, sx: bw - 0.7, sy: 0.07, sz: 1.35, yaw: f.yaw, tilt: 0.34, color: AWNING[Math.floor(r * 97) % AWNING.length] });
            } else if (r > 0.86 && b.h > 7) {
              signs.push({ b, x: f.x + ox + Math.sin(f.yaw) * 0.55, y: b.y + groundH + 1.9, z: f.z + oz + Math.cos(f.yaw) * 0.55, sx: 0.16, sy: 2.8, sz: 0.85, yaw: f.yaw, color: SIGN[Math.floor(r * 131) % SIGN.length] });
            }
          }
        });
      }
      // Balconies on the stucco apartment blocks.
      if (detail === 'full' && kind === 1 && b.style === 2 && b.h > 9 && b.h < 45) {
        const bodyH = b.h - groundH - 0.95;
        const nF = Math.max(1, Math.floor(bodyH / 3.3 + 0.5)), fh = bodyH / nF;
        faces(b.w, b.d).slice(0, 2).forEach((f) => {
          const nC = Math.max(1, Math.floor(f.len / 2.7 + 0.5)), cw = f.len / nC;
          for (let fl = 0; fl < nF; fl++) for (let k = 0; k < nC; k += 2) {
            if (hash(b.x + k, b.z + fl * 5.3) < 0.2) continue;
            const along = -f.len / 2 + (k + 0.5) * cw;
            const ox = Math.cos(f.yaw) * along, oz = -Math.sin(f.yaw) * along;
            const by = b.y + groundH + fl * fh + 0.78;
            balconies.push({ b, x: f.x + ox + Math.sin(f.yaw) * 0.55, y: by, z: f.z + oz + Math.cos(f.yaw) * 0.55, sx: cw * 0.86, sy: 0.14, sz: 1.1, yaw: f.yaw });
            rails.push({ b, x: f.x + ox + Math.sin(f.yaw) * 1.06, y: by + 0.55, z: f.z + oz + Math.cos(f.yaw) * 1.06, sx: cw * 0.86, sy: 0.95, sz: 0.05, yaw: f.yaw });
          }
        });
      }
    }
    if (b.roof === 'flat' && b.kind !== 'containers') {
      const tw = b.tiers?.length ? b.tiers[b.tiers.length - 1].w : b.w;
      const td = b.tiers?.length ? b.tiers[b.tiers.length - 1].d : b.d;
      const roofY = top + tiersH;
      const n = 1 + Math.floor(rng() * 3);
      for (let k = 0; k < n; k++) {
        const sx = 2 + rng() * 4, sy = 1.6 + rng() * 2, sz = 2 + rng() * 4;
        plant.push({ b, x: (rng() - 0.5) * tw * 0.6, y: roofY + sy / 2, z: (rng() - 0.5) * td * 0.6, sx, sy, sz, color: rng() < 0.5 ? 0x8e9196 : 0x6f7378 });
      }
      if (kind === 0 && b.h + tiersH > 70 && seed > 0.35) {
        const mh = 10 + seed * 16;
        masts.push({ b, x: 0, y: roofY + mh / 2, z: 0, sx: 0.35, sy: mh, sz: 0.35 });
        beacons.push({ b, x: 0, y: roofY + mh + 0.3, z: 0, sx: 0.7, sy: 0.7, sz: 0.7 });
      }
    }
    if (kind === 2 && !district.has(b)) chimneys.push({ b, x: b.w * (seed > 0.5 ? 0.24 : -0.24), y: top + 1.5, z: b.d * 0.12, sx: 0.75, sy: 3.2, sz: 0.75, color: seed > 0.4 ? 0x7a4a3a : 0x8a8680 });
  }
  layer(stone, unit, new THREE.MeshStandardMaterial({ color: 0xa5a29a, roughness: 0.85 }), true, 4);
  layer(dark, unit, new THREE.MeshStandardMaterial({ color: 0x24262a, roughness: 0.5, metalness: 0.5 }), true);
  layer(awnings, unit, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, side: THREE.DoubleSide }), true);
  layer(balconies, unit, new THREE.MeshStandardMaterial({ color: 0xb4b1a8, roughness: 0.85 }), true);
  layer(rails, unit, new THREE.MeshStandardMaterial({ color: 0x1c2228, roughness: 0.15, metalness: 0.3, transparent: true, opacity: 0.55 }), false);
  layer(plant, unit, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.4 }), true, 4);
  layer(chimneys, unit, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }), true, 2.5);
  layer(masts, unit, new THREE.MeshStandardMaterial({ color: 0x9a9da2, roughness: 0.5, metalness: 0.7 }), false, 6);
  const signMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1c, emissive: 0xffffff, emissiveIntensity: 0.12, roughness: 0.4 });
  const signMesh = layer(signs, unit, signMat, false);
  if (signMesh) {
    // Instance colour tints the glow, not the (dark) housing.
    signMat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', '').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#ifdef USE_COLOR\ntotalEmissiveRadiance *= vColor.rgb;\n#endif');
    };
    night.push({ set value(n: number) { signMat.emissiveIntensity = 0.12 + n * 1.8; }, get value() { return 0; } });
  }
  const beaconMat = new THREE.MeshStandardMaterial({ color: 0x3a0806, emissive: 0xff2a1a, emissiveIntensity: 0.2 });
  if (layer(beacons, new THREE.SphereGeometry(0.5, 8, 6), beaconMat, false, 8)) night.push({ set value(n: number) { beaconMat.emissiveIntensity = 0.2 + n * 6; }, get value() { return 0; } });

  // ---- gable roofs for houses, with a real overhang
  const houses = w.buildings.filter((b) => b.kind === 'house');
  if (houses.length) {
    const prism = new THREE.BufferGeometry();
    const v = [-0.5, 0, -0.5, 0.5, 0, -0.5, 0, 1, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5, 0, 1, 0.5];
    prism.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    prism.setIndex([0, 2, 1, 3, 4, 5, 0, 3, 5, 0, 5, 2, 1, 2, 5, 1, 5, 4, 0, 1, 4, 0, 4, 3]);
    const flat = prism.toNonIndexed();
    flat.computeVertexNormals();
    const roofMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
    roofMat.onBeforeCompile = (sh) => {
      // Courses of tiles running along the slope.
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRoof;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoof = vec3(position.x * length(instanceMatrix[0].xyz), position.y * length(instanceMatrix[1].xyz), position.z * length(instanceMatrix[2].xyz));');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vRoof;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          float fade = smoothstep(0.12, 0.02, fwidth(vRoof.y));
          float course = fract(vRoof.y / 0.24);
          float tile = fract(vRoof.z / 0.3 + 0.5 * mod(floor(vRoof.y / 0.24), 2.0));
          float hsh = fract(sin(dot(floor(vec2(vRoof.z / 0.3, vRoof.y / 0.24)), vec2(127.1, 311.7))) * 43758.5453);
          diffuseColor.rgb *= mix(1.0, (0.82 + 0.3 * hsh) * (1.0 - 0.3 * smoothstep(0.8, 1.0, course)) * (1.0 - 0.15 * step(0.94, tile)), fade);`);
    };
    const roofs = new THREE.InstancedMesh(flat, roofMat, houses.length);
    const roofCols = [0x74382c, 0x44474c, 0x574033, 0x7c5136, 0x3b4755];
    houses.forEach((b, i) => {
      q.setFromAxisAngle(up, -b.rot);
      m4.compose(p.set(b.x, b.y + b.h - 0.05, b.z), q, s.set(b.w + 1.0, 2.7, b.d + 0.9));
      roofs.setMatrixAt(i, m4);
      roofs.setColorAt(i, c.set(roofCols[(b.color + b.style) % roofCols.length]));
    });
    roofs.castShadow = true;
    roofs.receiveShadow = true;
    roofs.computeBoundingSphere();
    root.add(roofs);
  }
  return night;
}
