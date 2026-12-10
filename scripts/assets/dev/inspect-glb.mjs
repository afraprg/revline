import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const r = doc.getRoot();
console.log('skins', r.listSkins().length, 'joints', r.listSkins()[0]?.listJoints().length);
for (const n of r.listNodes()) if (n.getMesh()) console.log(n.getName(), 'skin', !!n.getSkin(), n.getMesh().listPrimitives()[0].getAttribute('POSITION').getCount());
for (const n of r.listNodes()) if (['Root','pelvis','head','foot_l','hand_l','ball_l'].includes(n.getName())) console.log(n.getName(), n.getExtras().head, n.getTranslation());
const p = r.listNodes().find(n => n.getName()==='lod0').getMesh().listPrimitives()[0].getAttribute('POSITION');
let mn=[1e9,1e9,1e9], mx=[-1e9,-1e9,-1e9]; const e=[0,0,0];
for (let i=0;i<p.getCount();i++){p.getElement(i,e); for(let k=0;k<3;k++){mn[k]=Math.min(mn[k],e[k]);mx[k]=Math.max(mx[k],e[k]);}}
console.log('bbox', mn.map(x=>x.toFixed(3)), mx.map(x=>x.toFixed(3)));
