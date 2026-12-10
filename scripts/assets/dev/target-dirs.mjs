// Dev: for a character GLB, compare each joint's stored head→tail direction with head→first child.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const f = (a) => a.map((x) => x.toFixed(3)).join(',');
const nrm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };
for (const n of doc.getRoot().listNodes()) {
  const e = n.getExtras(); if (!e.head) continue;
  const c = n.listChildren()[0];
  const ht = nrm(e.tail.map((x, i) => x - e.head[i]));
  const hc = c?.getExtras().head ? nrm(c.getExtras().head.map((x, i) => x - e.head[i])) : null;
  if (/pelvis|spine|neck|head|thigh_l|calf_l|foot_l|upperarm_l|clavicle_l|lowerarm_l/.test(n.getName())) console.log(n.getName().padEnd(12), 'head', f(e.head), 'dir', f(ht), 'child', c?.getName(), hc ? f(hc) : '');
}
