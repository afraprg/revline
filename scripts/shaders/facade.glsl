// Facade shader source (GLSL). scripts/shaders/transpile.mjs turns it into TSL
// (client/game/world/facade.tsl.ts), which compiles to WGSL on WebGPU and GLSL on WebGL 2.
// Edit this file, then run: node scripts/shaders/transpile.mjs

  float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p){ vec2 i = floor(p), u = fract(p); u = u * u * (3.0 - 2.0 * u);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y); }
  float rectD(vec2 p, vec2 lo, vec2 hi){ vec2 d = min(p - lo, hi - p); return min(d.x, d.y); }
  float aa(float d, float w){ return smoothstep(-w, w, d); }
  vec3 pick4(float k, vec3 a, vec3 b, vec3 c, vec3 d){ return k < 0.25 ? a : (k < 0.5 ? b : (k < 0.75 ? c : d)); }
struct FacadeOut { vec3 col; float rough; float metal; float glass; vec3 emis; vec3 tilt; };
FacadeOut facade(vec4 vInfo, vec3 vFac, vec3 vObjN, vec2 vDim, vec3 wallColIn, float night) {

    float kind = vInfo.x, style = vInfo.y, seed = vInfo.z + vDim.y;
    float H = vDim.x, W = vFac.z;
    vec2 f = vFac.xy;
    vec3 wallCol = wallColIn;
    vec3 col = wallCol;
    float px = max(fwidth(f.x), fwidth(f.y));
    float aw = px * 0.75 + 0.003;
    float detail = smoothstep(0.1, 0.02, px);
    float gGlass = 0.0; float gRough = 0.86; float gMetal = 0.0; vec3 gEmis = vec3(0.0); vec3 gTilt = vec3(0.0);
    

    if (abs(vObjN.y) > 0.5) {
      // Flat roof: gravel and felt, a little patchy.
      col = mix(vec3(0.2, 0.2, 0.21), vec3(0.31, 0.3, 0.29), vnoise(f * 0.45 + seed * 9.0));
      col *= 0.9 + 0.2 * vnoise(f * 3.0);
      gRough = 0.95;
    } else {
      float commercial = step(kind, 1.5);
      float groundH = commercial * min(4.4, H - 1.2);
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
        float nB = max(1.0, floor(W / 5.5 + 0.5));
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
    
  
  FacadeOut o;
  o.col = col; o.rough = gRough; o.metal = gMetal; o.glass = gGlass; o.emis = gEmis; o.tilt = gTilt;
  return o;
}
