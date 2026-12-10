// Imports a hand-modelled, multi-material car (a licensed glTF with real parts and an interior)
// as a Revline vehicle body. Unlike generated bodies, the materials are kept: paint, glass and
// lamps are renamed so the game can give them the player's colour and working lights; everything
// else keeps its own PBR material. The source's wheels are kept apart as templates (front and
// rear, centred on the hub, axle along X) that the game turns and steers; it fits its own wheels
// instead only for paid rim and tyre options. The steering wheel is kept as a
// separate node with its pivot, and the car is turned to face -Z, scaled to the catalogue length
// and narrowed to the catalogue width if needed. Two levels of detail, meshopt + WebP compression.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { clearNodeTransform, compactPrimitive, dedup, flatten, join, prune, simplifyPrimitive, textureCompress, transformPrimitive, weld, meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { statSync } from 'node:fs';

const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const apply = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
const applyDir = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2]);

function primBounds(doc, nodes, keepPrim = () => true) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const n of nodes) {
    const mesh = n.getMesh();
    if (!mesh) continue;
    const m = n.getWorldMatrix();
    for (const p of mesh.listPrimitives()) {
      if (!keepPrim(p)) continue;
      const a = p.getAttribute('POSITION');
      const v = [0, 0, 0];
      for (let i = 0; i < a.getCount(); i++) {
        a.getElement(i, v);
        const w = apply(m, v);
        for (let k = 0; k < 3; k++) { if (w[k] < min[k]) min[k] = w[k]; if (w[k] > max[k]) max[k] = w[k]; }
      }
    }
  }
  return { min, max };
}

/**
 * cfg: { src, out, length, width, roles: { materialName: role }, drop: [node name prefixes],
 *        wheels: { fl, fr, rl, rr node names }, tyre: node-name substring of a tyre mesh,
 *        steering: node name, lod1: triangle ratio }
 * Roles: paint, paint2, glass, head, tail, indicator, plate, drop (primitives removed).
 * `roles` may also be a function (materialName, allMaterialNames) => role, for a family of models
 * that share material names. `widthFrom: 'paint'` measures the body width on the paint alone, for
 * sources whose mirrors are part of the body mesh. A `plate` keeps its own quads with the texture
 * removed and UVs laid out 0..1 across each plate, so the game can show its own plate text there.
 * `emissiveScale: { materialName: k }` dims self-lit parts (dashboard screens) that would bloom at night.
 * The wheels are kept as `wheel_front` / `wheel_rear` templates (spinning) with `_fixed` parts
 * (calipers: `wheelFixed` inside the wheel, `hubParts` cut from the body by position) and `_lod1`.
 */
export async function processSceneVehicle(cfg) {
  await MeshoptDecoder.ready;
  await MeshoptEncoder.ready;
  await MeshoptSimplifier.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.read(cfg.src);
  const root = doc.getRoot();
  for (const e of root.listExtensionsUsed()) if (e.extensionName === 'KHR_materials_variants' || e.extensionName === 'KHR_materials_transmission') e.dispose();
  const nodes = root.listNodes();
  const byName = (n) => nodes.find((x) => x.getName() === n);
  const allMats = root.listMaterials().map((m) => m.getName());
  const roleOf = (name) => (typeof cfg.roles === 'function' ? cfg.roles(name, allMats) : cfg.roles[name]);

  // The source's own frame -> game frame: Y up, front towards -Z, centred, grounded, scaled.
  const wheelNodes = Object.fromEntries(Object.entries(cfg.wheels).map(([k, n]) => [k, byName(n)]));
  const hub = Object.fromEntries(Object.entries(wheelNodes).map(([k, n]) => [k, apply(n.getWorldMatrix(), [0, 0, 0])]));
  const tyre = primBounds(doc, nodes.filter((n) => n.getName().includes(cfg.tyre) || (n.getParentNode() === wheelNodes.fl && n.getMesh()?.listPrimitives().some((p) => /tire/i.test(p.getMaterial()?.getName() ?? '')))));
  const tyreR = Math.max(...[0, 1, 2].map((k) => tyre.max[k] - tyre.min[k])) / 2;
  const front = (hub.fl[2] + hub.fr[2]) / 2, rear = (hub.rl[2] + hub.rr[2]) / 2;
  // After the source's own root matrix, Y is up; flip about Y if the front points to +Z.
  const yaw = front > rear ? Math.PI : 0;
  const keep = nodes.filter((n) => !cfg.drop.some((d) => n.getName().startsWith(d)) && !Object.values(wheelNodes).some((w) => isUnder(n, w)));
  const all = primBounds(doc, keep.filter((n) => !/mirror/i.test(n.getName())));
  console.log('  source triangles kept:', keep.reduce((a, n) => a + (n.getMesh()?.listPrimitives().reduce((b, p) => b + (p.getIndices()?.getCount() ?? 0) / 3, 0) ?? 0), 0));
  const paintOnly = cfg.widthFrom === 'paint' ? primBounds(doc, keep, (p) => roleOf(p.getMaterial()?.getName() ?? '') === 'paint') : all;
  const lenSrc = all.max[2] - all.min[2], widthSrc = paintOnly.max[0] - paintOnly.min[0];
  const s = cfg.length / lenSrc;
  const sx = Math.min(s, cfg.width ? cfg.width / widthSrc : s);
  const c = Math.cos(yaw), si = Math.sin(yaw);
  const R = [c, 0, -si, 0, 0, 1, 0, 0, si, 0, c, 0, 0, 0, 0, 1];
  const S = [sx, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
  const cx = (all.max[0] + all.min[0]) / 2, cz = (front + rear) / 2; // mid-wheelbase at z = 0, as for generated bodies
  const groundY = Math.min(hub.fl[1], hub.rl[1]) - tyreR;
  const T = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -cx, -groundY, -cz, 1];
  const X = mul(S, mul(R, T));
  const toGame = (p) => apply(X, p);

  // Source wheels: the front-left and rear-left wheel, in the game frame, centred on their hub
  // with the axle along X (the game mirrors them for the right side). Parts that must not spin,
  // such as a caliper modelled inside the wheel (`wheelFixed`, a material-name pattern), go into
  // a separate part that only steers. The spinning parts are split by `wheelRoles` (material name
  // -> 'tyre' | 'face' | 'hub' (bolts, cap) | 'barrel'; anything else, such as the disc, is
  // 'rest') so that a bought rim, another car's face and hub, can replace this wheel's own and keep
  // its tyre, barrel and brakes. The fit is measured here (outward = away from the car): see
  // `measureWheel`.
  const wheelTpl = [];
  if (cfg.sourceWheels !== false) for (const [key, k] of [['front', 'fl'], ['rear', 'rl']]) {
    const w = wheelNodes[k], hg = toGame(hub[k]);
    const toHub = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -hg[0], -hg[1], -hg[2], 1];
    const fixed = doc.createMesh(`wheel_${key}_fixed`);
    // The wheel node's own rotation is dropped (a source may pose a wheel spun or steered, as the
    // Car Concept's front wheels are): parts are placed by their transform below the wheel node,
    // on a frame that keeps only the node's position.
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const t0 = w.getTranslation();
    const canon = mul(w.getParentNode()?.getWorldMatrix() ?? I, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t0[0], t0[1], t0[2], 1]);
    const below = (n) => { let m = I; for (let q = n; q && q !== w; q = q.getParentNode()) m = mul(q.getMatrix(), m); return m; };
    const barrelPrims = [];
    const parts = { tyre: doc.createMesh(`wheel_${key}_tyre`), face: doc.createMesh(`wheel_${key}_face`), hub: doc.createMesh(`wheel_${key}_hub`), barrel: doc.createMesh(`wheel_${key}_barrel`), rest: doc.createMesh(`wheel_${key}_rest`) };
    for (const n of nodes) {
      if (!n.getMesh() || !isUnder(n, w)) continue;
      const m = mul(toHub, mul(X, mul(canon, n === w ? I : below(n))));
      for (const src of n.getMesh().listPrimitives()) {
        const p = src.clone();
        for (const sem of src.listSemantics()) p.setAttribute(sem, src.getAttribute(sem).clone());
        if (src.getIndices()) p.setIndices(src.getIndices().clone());
        transformPrimitive(p, m);
        const mn = src.getMaterial()?.getName() ?? '';
        if (cfg.wheelFixed?.test(mn)) fixed.addPrimitive(p);
        else if (cfg.wheelRoles?.(mn) === 'barrel') barrelPrims.push(p);
        else parts[cfg.wheelRoles?.(mn) ?? 'rest'].addPrimitive(p);
      }
    }
    const side = Math.sign(hg[0]) || -1;
    // A barrel material may also make the spokes (one model's black spokes share its barrel's
    // material): triangles inside the lip on the outer side of the hub go with the face; the barrel
    // itself runs inboard and stays.
    if (barrelPrims.length) {
      const f = measureWheel({ ...parts, barrel: doc.createMesh(), rest: doc.createMesh() }, side);
      for (const p of barrelPrims) {
        const a = p.getAttribute('POSITION'), idx = p.getIndices().getArray(), v = [0, 0, 0], pos = [];
        for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); pos.push([v[0] * side, Math.hypot(v[1], v[2])]); }
        const spokes = [], keepT = [];
        for (let t = 0; t < idx.length; t += 3) {
          const out = (pos[idx[t]][0] + pos[idx[t + 1]][0] + pos[idx[t + 2]][0]) / 3, r = (pos[idx[t]][1] + pos[idx[t + 1]][1] + pos[idx[t + 2]][1]) / 3;
          (r < f.rimR * 0.96 && out > -0.005 ? spokes : keepT).push(idx[t], idx[t + 1], idx[t + 2]);
        }
        for (const [list, mesh] of [[spokes, parts.face], [keepT, parts.barrel]]) {
          if (!list.length) continue;
          const q = p.clone();
          for (const sem of p.listSemantics()) q.setAttribute(sem, p.getAttribute(sem).clone());
          q.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(list)).setBuffer(root.listBuffers()[0]));
          mesh.addPrimitive(compactPrimitive(q));
        }
        p.dispose();
      }
    }
    wheelTpl.push({ key, parts, fixed, side, toHub, fit: measureWheel(parts, side) });
  }
  // Hub parts modelled in the body (`hubParts`, a material-name pattern: caliper, pads, bolts,
  // knuckle, steering arm) must turn with a steered wheel, or the arm shows across the rim at full
  // lock: triangles inside a wheel's radius are cut out of the body, and the left wheels' copies
  // join that wheel's fixed part. The same materials elsewhere (interior trim) stay in the body.
  if (wheelTpl.length && cfg.hubParts) {
    const R = tyreR * s * 0.95;
    const hubs = Object.fromEntries(Object.keys(hub).map((k) => [k, toGame(hub[k])]));
    const tplFor = { fl: wheelTpl.find((t) => t.key === 'front'), rl: wheelTpl.find((t) => t.key === 'rear') };
    for (const n of nodes) {
      if (!n.getMesh() || Object.values(wheelNodes).some((w) => isUnder(n, w))) continue;
      for (const src of n.getMesh().listPrimitives()) {
        if (!cfg.hubParts.test(src.getMaterial()?.getName() ?? '') || !src.getIndices()) continue;
        const a = src.getAttribute('POSITION'), wm = n.getWorldMatrix(), idx = src.getIndices().getArray(), v = [0, 0, 0];
        const pos = []; for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); pos.push(toGame(apply(wm, v))); }
        const keepTri = [], byHub = { fl: [], rl: [] };
        for (let t = 0; t < idx.length; t += 3) {
          const c = [0, 1, 2].map((k) => (pos[idx[t]][k] + pos[idx[t + 1]][k] + pos[idx[t + 2]][k]) / 3);
          const at = Object.keys(hubs).find((k) => Math.abs(c[0] - hubs[k][0]) < 0.4 && Math.hypot(c[1] - hubs[k][1], c[2] - hubs[k][2]) < R);
          if (!at) keepTri.push(idx[t], idx[t + 1], idx[t + 2]);
          else if (byHub[at]) byHub[at].push(idx[t], idx[t + 1], idx[t + 2]);
        }
        if (keepTri.length === idx.length) continue;
        for (const k of ['fl', 'rl']) {
          if (!byHub[k].length || !tplFor[k]) continue;
          const p = src.clone();
          for (const sem of src.listSemantics()) p.setAttribute(sem, src.getAttribute(sem).clone());
          p.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(byHub[k])).setBuffer(root.listBuffers()[0]));
          transformPrimitive(p, mul(tplFor[k].toHub, mul(X, wm)));
          tplFor[k].fixed.addPrimitive(compactPrimitive(p));
        }
        src.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(keepTri)).setBuffer(root.listBuffers()[0]));
      }
    }
  }

  // Remove dropped parts (the wheels as part of the body, plate, source badges).
  const steeringNode = byName(cfg.steering);
  const steerM = steeringNode?.getWorldMatrix();
  for (const n of nodes) if (!keep.includes(n)) n.dispose();
  const plates = [];
  const blank = doc.createTexture('plate').setMimeType('image/png').setImage(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).png().toBuffer());
  // Materials made plain: their textures removed (the Car Concept's tyre sidewalls carry the
  // Khronos and 3DCommerce logos, in colour and embossed in the normal map), a flat colour left.
  for (const m of root.listMaterials()) {
    const flat = cfg.plainMaterials?.[m.getName()];
    if (!flat) continue;
    m.setBaseColorTexture(null).setNormalTexture(null).setOcclusionTexture(null).setMetallicRoughnessTexture(null).setBaseColorFactor([...flat, 1]);
  }
  for (const m of root.listMaterials()) {
    const k = cfg.emissiveScale?.[m.getName()];
    if (k !== undefined) m.setEmissiveFactor(m.getEmissiveFactor().map((v) => v * k));
    const role = roleOf(m.getName());
    if (role === 'drop') { for (const p of m.listParents()) if (p.propertyType === 'Primitive') p.dispose(); m.dispose(); continue; }
    if (role === 'plate') {
      // Each plate is a flat quad: lay its UVs out 0..1 as seen from outside (u to the right,
      // v up), measured in the game frame, and drop the source's plate texture and its text.
      // A white 4x4 stands in for the texture: without one, prune() drops the plate UVs (it keeps
      // single-colour textures only because it is told to).
      m.setBaseColorTexture(blank).setBaseColorFactor([1, 1, 1, 1]);
      for (const n of nodes) for (const p of n.getMesh()?.listPrimitives() ?? []) {
        if (p.getMaterial() !== m) continue;
        const a = p.getAttribute('POSITION'), wm = n.getWorldMatrix(), v = [0, 0, 0];
        const pts = [];
        for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); pts.push(toGame(apply(wm, v))); }
        const uv = new Float32Array(pts.length * 2);
        for (const front of [true, false]) {
          const idx = pts.map((q, i) => i).filter((i) => (pts[i][2] < 0) === front);
          if (!idx.length) continue;
          const xs = idx.map((i) => pts[i][0]), ys = idx.map((i) => pts[i][1]), zs = idx.map((i) => pts[i][2]);
          const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
          // Front faces -Z: seen from outside, +X is on the left; the rear the other way round.
          for (const i of idx) { const u = (pts[i][0] - x0) / (x1 - x0 || 1); uv[i * 2] = front ? 1 - u : u; uv[i * 2 + 1] = (pts[i][1] - y0) / (y1 - y0 || 1); }
          plates.push({ front, centre: [(x0 + x1) / 2, (y0 + y1) / 2, front ? Math.min(...zs) : Math.max(...zs)], size: [x1 - x0, y1 - y0] });
        }
        p.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(uv).setBuffer(root.listBuffers()[0]));
      }
    }
    if (role) m.setName(role);
  }

  // Bake every transform into the vertices; steering parts go under their own pivot node.
  const steerParts = new Set(root.listNodes().filter((n) => isUnderName(n, cfg.steeringParts ?? [])));
  await doc.transform(flatten());
  const scene = root.listScenes()[0];
  const lod0 = doc.createNode('lod0');
  const steer = doc.createNode('steering');
  for (const n of root.listNodes()) {
    if (n === lod0 || n === steer || !n.getMesh()) continue;
    n.setMatrix(mul(X, n.getWorldMatrix()));
    for (const p of [...n.listParents()]) if (p.propertyType === 'Node') p.removeChild(n);
    scene.removeChild(n);
    clearNodeTransform(n);
    (steerParts.has(n) ? steer : lod0).addChild(n);
  }
  for (const n of scene.listChildren()) if (n !== lod0) n.dispose();
  scene.addChild(lod0);
  lod0.addChild(steer);
  // Each wheel part under a parent of its own, so join() never merges front and rear.
  for (const t of wheelTpl) for (const [suffix, mesh] of [['_tyre', t.parts.tyre], ['_face', t.parts.face], ['_hub', t.parts.hub], ['_barrel', t.parts.barrel], ['_rest', t.parts.rest], ['_fixed', t.fixed]]) {
    if (!mesh.listPrimitives().length) { mesh.dispose(); continue; }
    scene.addChild(doc.createNode(`wheel_${t.key}${suffix}`).addChild(doc.createNode(`wheel_${t.key}${suffix}_part`).setMesh(mesh)));
  }
  await doc.transform(weld({ tolerance: 0.0001 }), join({ keepNamed: false }), dedup(), prune({ keepLeaves: true, keepSolidTextures: plates.length > 0 }));

  // Second level: same parts, about a fifth of the triangles, no steering wheel or small trim.
  const lod1 = doc.createNode('lod1');
  scene.addChild(lod1);
  for (const n of lod0.listChildren()) {
    if (n === steer || !n.getMesh()) continue;
    // Mesh.clone() shares primitives and accessors: copy them so lod0 stays intact.
    const mesh = doc.createMesh(n.getName());
    for (const src of n.getMesh().listPrimitives()) {
      const p = src.clone();
      for (const sem of src.listSemantics()) p.setAttribute(sem, src.getAttribute(sem).clone());
      if (src.getIndices()) p.setIndices(src.getIndices().clone());
      mesh.addPrimitive(p);
    }
    for (const p of mesh.listPrimitives()) simplifyPrimitive(p, { simplifier: MeshoptSimplifier, ratio: cfg.lod1 ?? 0.2, error: 0.02, lockBorder: false });
    lod1.addChild(doc.createNode(n.getName()).setMesh(mesh));
  }
  // Far wheels: a quarter of the triangles, merged into one piece with each part's colour per
  // vertex (one draw instead of ten; textures and finish differences don't show past 30 m).
  const farMat = doc.createMaterial('wheel_far').setRoughnessFactor(0.55).setMetallicFactor(0.35);
  // A part's colour: its factor times its texture's average (sRGB image, linear vertex colour).
  const avgCol = new Map();
  for (const m of root.listMaterials()) {
    const f = m.getBaseColorFactor(), img = m.getBaseColorTexture()?.getImage();
    if (!img) { avgCol.set(m, f.slice(0, 3)); continue; }
    const st = await sharp(Buffer.from(img)).stats();
    avgCol.set(m, [0, 1, 2].map((k) => f[k] * Math.pow((st.channels[k]?.mean ?? 128) / 255, 2.2)));
  }
  const farWheel = (srcNodes, name, ratio) => {
    const mesh = doc.createMesh(name);
    for (const srcNode of srcNodes) srcNode.traverse((n) => {
      for (const src of n.getMesh()?.listPrimitives() ?? []) {
        const p = doc.createPrimitive().setMaterial(farMat);
        for (const sem of ['POSITION', 'NORMAL']) if (src.getAttribute(sem)) p.setAttribute(sem, src.getAttribute(sem).clone());
        if (!p.getAttribute('NORMAL')) continue;
        p.setIndices(src.getIndices().clone());
        simplifyPrimitive(p, { simplifier: MeshoptSimplifier, ratio, error: 0.01, lockBorder: false });
        const count = p.getAttribute('POSITION').getCount();
        if (!count || !p.getIndices().getCount()) { p.dispose(); continue; }
        const [r, g, b] = avgCol.get(src.getMaterial()) ?? [0.5, 0.5, 0.5];
        const col = new Float32Array(count * 4);
        for (let i = 0; i < count; i++) col.set([r, g, b, 1], i * 4);
        p.setAttribute('COLOR_0', doc.createAccessor().setType('VEC4').setArray(col).setBuffer(root.listBuffers()[0]));
        mesh.addPrimitive(p);
      }
    });
    return doc.createNode(name).addChild(doc.createNode(`${name}_part`).setMesh(mesh));
  };
  // Far versions: the whole wheel; the wheel without its face, hub and barrel (another rim goes
  // on); and the face, hub and barrel alone (this wheel's rim, lent to another car as an option).
  for (const t of wheelTpl) {
    const part = (suffix) => scene.listChildren().find((n) => n.getName() === `wheel_${t.key}${suffix}`);
    const pick = (list) => list.map(part).filter(Boolean);
    scene.addChild(farWheel(pick(['_tyre', '_face', '_hub', '_barrel', '_rest']), `wheel_${t.key}_lod1`, cfg.wheelLod1 ?? 0.25));
    scene.addChild(farWheel(pick(['_tyre', '_rest']), `wheel_${t.key}_bare_lod1`, cfg.wheelLod1 ?? 0.25));
    const rim = pick(['_face', '_hub', '_barrel']);
    if (rim.length) scene.addChild(farWheel(rim, `wheel_${t.key}_rim_lod1`, cfg.wheelLod1 ?? 0.25));
  }
  // Tiny parts can simplify away to nothing; an empty primitive cannot be compressed.
  for (const m of root.listMeshes()) for (const p of m.listPrimitives()) if (!p.getAttribute('POSITION')?.getCount() || p.getIndices()?.getCount() === 0) p.dispose();
  await doc.transform(join({ keepNamed: true }), prune({ keepLeaves: true, keepSolidTextures: plates.length > 0 }));

  // ---- measurements the game needs (all in game space)
  const bx = (pred) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], pts = [];
    for (const n of lod0.listChildren()) for (const p of n.getMesh()?.listPrimitives() ?? []) {
      if (!pred(p.getMaterial()?.getName() ?? '')) continue;
      const a = p.getAttribute('POSITION'), v = [0, 0, 0];
      for (let i = 0; i < a.getCount(); i++) {
        a.getElement(i, v);
        pts.push([...v]);
        for (let k = 0; k < 3; k++) { if (v[k] < min[k]) min[k] = v[k]; if (v[k] > max[k]) max[k] = v[k]; }
      }
    }
    return { min, max, pts };
  };
  const body = bx(() => true);
  const paint = bx((m) => m === 'paint' || m === 'paint2');
  const glass = bx((m) => m === 'glass');
  const lampSide = (name) => {
    const b = bx((m) => m === name);
    const side = (sg) => { const q = b.pts.filter((p) => p[0] * sg > 0.15); const m = [0, 1, 2].map((k) => q.reduce((a, p) => a + p[k], 0) / Math.max(1, q.length)); return m.map((v) => +v.toFixed(3)); };
    return [side(-1), side(1)];
  };
  const H = (h) => toGame(h);
  const wf = [H(hub.fl), H(hub.fr)], wr = [H(hub.rl), H(hub.rr)];
  const r3 = (v) => +v.toFixed(3);
  const roofPts = paint.pts.filter((p) => Math.abs(p[0]) < 0.25);
  const roof = roofPts.reduce((a, p) => (p[1] > a[1] ? p : a), [0, -1, 0]);
  const rearPaint = paint.pts.filter((p) => p[2] > body.max[2] - 0.6 && Math.abs(p[0]) < 0.3);
  const deck = rearPaint.reduce((a, p) => (p[1] > a[1] ? p : a), [0, 0, body.max[2]]);
  const glassLow = glass.pts.length ? glass.pts.map((p) => p[1]).sort((a, b) => a - b)[Math.floor(glass.pts.length * 0.05)] : body.max[1] * 0.6;
  let steering = null;
  if (steerM) {
    const axis = applyDir(X, applyDir(steerM, cfg.steeringAxis ?? [0, 1, 0]));
    const l = Math.hypot(...axis);
    const centre = toGame(apply(steerM, cfg.steeringHub ?? [0, 0, 0]));
    steering = { hub: centre.map(r3), axis: axis.map((v) => r3(v / l)) };
  }
  const meta = {
    kind: 'scene',
    dims: { length: r3(body.max[2] - body.min[2]), width: r3(widthSrc * sx), height: r3(body.max[1]), front: r3(body.min[2]), rear: r3(body.max[2]) },
    wheel: {
      radius: r3(tyreR * s), width: r3(cfg.tyreWidth ?? tyreR * s * 0.72),
      front: { z: r3((wf[0][2] + wf[1][2]) / 2), x: r3((Math.abs(wf[0][0]) + Math.abs(wf[1][0])) / 2), arch: r3(tyreR * s * 1.12) },
      rear: { z: r3((wr[0][2] + wr[1][2]) / 2), x: r3((Math.abs(wr[0][0]) + Math.abs(wr[1][0])) / 2), arch: r3(tyreR * s * 1.12) },
      hubY: r3((wf[0][1] + wr[0][1]) / 2),
    },
    head: lampSide('head'), tail: lampSide('tail'),
    plateRear: plates.find((p) => !p.front)?.centre.map(r3) ?? [0, r3(cfg.plateRearY ?? body.max[1] * 0.42), r3(body.max[2])],
    nose: plates.find((p) => p.front)?.centre.map(r3) ?? [0, r3(cfg.plateFrontY ?? body.max[1] * 0.28), r3(body.min[2])],
    ...(plates.length ? { plates: plates.length } : {}),
    deck: deck.map(r3), roof: roof.map(r3), belt: r3(glassLow),
    cabin: null, interior: true, steering,
    ...(wheelTpl.length ? { sourceWheels: { side: wheelTpl[0].side, ...Object.fromEntries(wheelTpl.map((t) => [t.key, t.fit])) } } : {}),
  };
  const nTris = (lod) => lod.listChildren().reduce((a, n) => a + (n.getMesh()?.listPrimitives().reduce((b, p) => b + (p.getIndices()?.getCount() ?? 0) / 3, 0) ?? 0), 0) + (lod === lod0 ? nTris(steer) : 0);
  meta.tris = [nTris(lod0), nTris(lod1)].map(Math.round);
  if (wheelTpl.length) {
    const tris = (name) => { let t = 0; scene.listChildren().find((n) => n.getName() === name)?.traverse((n) => { for (const p of n.getMesh()?.listPrimitives() ?? []) t += (p.getIndices()?.getCount() ?? 0) / 3; }); return Math.round(t); };
    meta.sourceWheels.tris = [tris('wheel_front_tyre') + tris('wheel_front_face') + tris('wheel_front_hub') + tris('wheel_front_barrel') + tris('wheel_front_rest') + tris('wheel_front_fixed'), tris('wheel_front_lod1')];
  }
  await doc.transform(
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024, 1024], quality: 82 }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  await io.write(cfg.out, doc);
  meta.bytes = statSync(cfg.out).size;
  return meta;
}

/**
 * Where a bought rim must sit on a source wheel, in the wheel's hub frame with x measured outward:
 * rimR, the spoke face's outer radius; faceX, its outermost point; barrel, whether the barrel is a
 * separate part that stays (else the bought rim brings its own); hubR and hubX, the bolt circle's
 * reach and the plane under the bolts; tyreR, and the sidewall's outer x by radius (`wall`, from
 * rimR to tyreR in 10 steps) so a whitewall ring can follow the bulge.
 */
function measureWheel(parts, side) {
  const pts = (mesh) => {
    const out = [];
    for (const p of mesh.listPrimitives()) {
      const a = p.getAttribute('POSITION'), v = [0, 0, 0];
      for (let i = 0; i < a.getCount(); i++) { a.getElement(i, v); out.push([v[0] * side, Math.hypot(v[1], v[2])]); }
    }
    return out;
  };
  const face = pts(parts.face), tyre = pts(parts.tyre), rest = [...pts(parts.hub), ...pts(parts.barrel), ...pts(parts.rest)];
  const r3 = (x) => +x.toFixed(4);
  const max = (a, f) => a.reduce((m, q) => Math.max(m, f(q)), -Infinity);
  const min = (a, f) => a.reduce((m, q) => Math.min(m, f(q)), Infinity);
  const rimR = face.length ? max(face, (q) => q[1]) : 0;
  const faceX = face.length ? max(face, (q) => q[0]) : 0;
  const faceIn = face.length ? min(face, (q) => q[0]) : 0;
  // Bolts and cap: rest parts near the axle, on the outer side of the face.
  const hw = rest.filter((q) => q[1] < rimR * 0.4 && q[0] > faceX - 0.06);
  const hubR = hw.length ? max(hw, (q) => q[1]) + 0.012 : rimR * 0.24;
  const hubX = hw.length ? min(hw, (q) => q[0]) : faceX - 0.03;
  // A barrel part is kept when the rest reaches the rim radius (the face is only spokes).
  const barrel = rest.some((q) => q[1] > rimR * 0.9);
  const tyreR = max(tyre, (q) => q[1]);
  const wall = [];
  for (let k = 0; k <= 10; k++) {
    const r = rimR + (tyreR - rimR) * k / 10, band = (tyreR - rimR) / 10;
    const near = tyre.filter((q) => Math.abs(q[1] - r) < band && q[0] > 0);
    wall.push(r3(near.length ? max(near, (q) => q[0]) : 0));
  }
  // Fill bins a coarse tyre left empty from their neighbours.
  for (let k = 0; k <= 10; k++) if (!wall[k]) { const a = wall.slice(0, k).reverse().find(Boolean) ?? 0, b = wall.slice(k + 1).find(Boolean) ?? a; wall[k] = r3((a || b) && (b ? (a ? (a + b) / 2 : b) : a)); }
  return { rimR: r3(rimR), faceX: r3(faceX), faceIn: r3(faceIn), barrel, hubR: r3(Math.max(hubR, 0.05)), hubX: r3(hubX), tyreR: r3(tyreR), wall };
}

function isUnder(n, anc) {
  for (let p = n; p; p = p.getParentNode()) if (p === anc) return true;
  return false;
}
function isUnderName(n, names) {
  for (let p = n; p; p = p.getParentNode()) if (names.includes(p.getName())) return true;
  return false;
}
