import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const r = doc.getRoot();
const skin = r.listSkins()[0];
if (skin) { let n = skin.listJoints()[0]; while (n) { console.log('chain', n.getName(), n.getTranslation(), n.getRotation(), n.getScale()); n = n.getParentNode(); } }
for (const n of r.listNodes()) if (['root','pelvis','spine_01','Head','thigh_l','calf_l','foot_l','upperarm_l','lowerarm_l','hand_l','clavicle_l'].includes(n.getName())) console.log(n.getName(), n.getTranslation().map(x=>+x.toFixed(4)), n.getRotation().map(x=>+x.toFixed(4)), n.getScale());
for (const a of r.listAnimations()) { const ch = a.listChannels(); const t = ch[0].getSampler().getInput().getArray(); console.log(a.getName(), ch.length, 'dur', t[t.length-1].toFixed(2), 'keys', t.length); }
