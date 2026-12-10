// For each bone in anims.glb: angle between local +Y in world and the direction to its first child.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import * as THREE from 'three';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const objs = new Map();
const build = (n, parent) => { const o = new THREE.Object3D(); o.name = n.getName(); o.position.fromArray(n.getTranslation()); o.quaternion.fromArray(n.getRotation()); o.scale.fromArray(n.getScale()); parent.add(o); objs.set(n, o); for (const c of n.listChildren()) build(c, o); };
const root = new THREE.Object3D();
for (const n of doc.getRoot().listScenes()[0].listChildren()) build(n, root);
root.updateMatrixWorld(true);
for (const [n, o] of objs) {
  const c = o.children[0]; if (!c) continue;
  const p = o.getWorldPosition(new THREE.Vector3()), pc = c.getWorldPosition(new THREE.Vector3());
  const d = pc.sub(p).normalize();
  const y = new THREE.Vector3(0, 1, 0).applyQuaternion(o.getWorldQuaternion(new THREE.Quaternion()));
  if (['pelvis','spine_01','spine_02','spine_03','neck_01','Head','thigh_l','calf_l','foot_l','upperarm_l','lowerarm_l','hand_l','clavicle_l'].includes(o.name)) console.log(o.name.padEnd(12), 'Y→child°', (Math.acos(Math.min(1, y.dot(d))) * 180 / Math.PI).toFixed(1), 'child', c.name, 'dir', d.toArray().map((x) => x.toFixed(2)).join(','));
}
