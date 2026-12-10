// Dev: retargets one clip onto a character in Node and prints source vs target joint positions.
//   npx tsx scripts/assets/dev/retarget-check.ts <character id> <clip> [frame]
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'meshoptimizer';
import { retarget, fk, type TargetJoint } from '../../../client/game/world/crowd/retarget';

const load = (p: string) => new Promise<any>((res, rej) => { const l = new GLTFLoader(); l.setMeshoptDecoder(MeshoptDecoder); const b = readFileSync(p); l.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), '', res, rej); });
const [id = 'm-young-african', clipName = 'idle', frameArg = '0'] = process.argv.slice(2);
await MeshoptDecoder.ready;
const anims = await load('client/assets/characters/anims.glb');
const ch = await load(`client/assets/characters/${id}.glb`);
let sm: THREE.SkinnedMesh | null = null;
ch.scene.traverse((o: any) => { if (o.isSkinnedMesh && !sm) sm = o; });
const bones = sm!.skeleton.bones, index = new Map(bones.map((b, i) => [b, i]));
const joints: TargetJoint[] = bones.map((b) => ({ name: b.name, parent: b.parent && index.has(b.parent as THREE.Bone) ? index.get(b.parent as THREE.Bone)! : -1, head: new THREE.Vector3().fromArray(b.userData.head), tail: new THREE.Vector3().fromArray(b.userData.tail) }));
const clip = anims.animations.find((c: THREE.AnimationClip) => c.name === clipName)!;
const [b] = retarget(anims.scene, [clip], joints);
const f = Number(frameArg), n = joints.length;
const world = Array.from({ length: n }, () => new THREE.Quaternion()), pos = Array.from({ length: n }, () => new THREE.Vector3());
const q = new THREE.Quaternion();
for (let i = 0; i < n; i++) { q.fromArray(b.rot, (f * n + i) * 4); const p = joints[i].parent; world[i].copy(p >= 0 ? world[p] : new THREE.Quaternion()).multiply(q); }
fk(joints, world, pos, new THREE.Vector3().fromArray(b.hip, f * 3));
// Source at the same time.
const mixer = new THREE.AnimationMixer(anims.scene); mixer.clipAction(clip).play(); mixer.setTime(f / 30); anims.scene.updateMatrixWorld(true);
const nodes = new Map<string, THREE.Object3D>(); anims.scene.traverse((o: THREE.Object3D) => nodes.set(o.name, o));
const s = (v: THREE.Vector3) => [v.x, v.y, v.z].map((x) => x.toFixed(3).padStart(7)).join(' ');
for (const name of ['pelvis', 'thigh_l', 'calf_l', 'foot_l', 'ball_l', 'thigh_r', 'calf_r', 'foot_r', 'spine_03', 'upperarm_l', 'lowerarm_l', 'hand_l', 'head']) {
  const i = joints.findIndex((j) => j.name === name);
  const o = nodes.get(name === 'head' ? 'Head' : name)!;
  console.log(name.padEnd(11), 'target', s(pos[i]), '  source', s(o.getWorldPosition(new THREE.Vector3())));
}
// Natural speeds of the locomotion clips.
const all = retarget(anims.scene, anims.animations, joints);
console.log(all.filter((c) => c.speed > 0).map((c) => `${c.name}=${c.speed.toFixed(2)}`).join(' '));
