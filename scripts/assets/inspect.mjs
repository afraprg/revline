import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(process.argv[2]);
const root = doc.getRoot();
const tri = (mesh) => mesh.listPrimitives().reduce((n, p) => n + (p.getIndices() ? p.getIndices().getCount() : p.getAttribute('POSITION').getCount()) / 3, 0);
console.log('materials:', root.listMaterials().map((m) => m.getName()).join(', '));
console.log('extensions:', root.listExtensionsUsed().map((e) => e.extensionName).join(', '));
const walk = (n, d) => {
  const m = n.getMesh();
  let bb = '';
  if (m) { let min=[1e9,1e9,1e9],max=[-1e9,-1e9,-1e9]; for (const p of m.listPrimitives()) { const a=p.getAttribute('POSITION'); const mn=a.getMin([]),mx=a.getMax([]); for(let i=0;i<3;i++){min[i]=Math.min(min[i],mn[i]);max[i]=Math.max(max[i],mx[i]);} } bb=` size ${max.map((v,i)=>(v-min[i]).toFixed(2)).join('x')} min ${min.map(v=>v.toFixed(2))}`; }
  console.log('  '.repeat(d) + (n.getName() || '(node)') + (m ? `  [${Math.round(tri(m))} tris, mats: ${m.listPrimitives().map((p) => p.getMaterial()?.getName()).join('/')}]${bb}` : '') + ` t=${n.getTranslation().map(v=>v.toFixed(2))} s=${n.getScale().map(v=>v.toFixed(2))}`);
  if (d < +(process.argv[3] ?? 3)) n.listChildren().forEach((c) => walk(c, d + 1));
};
for (const s of root.listScenes()) s.listChildren().forEach((n) => walk(n, 0));
console.log('animations:', root.listAnimations().map((a) => a.getName()).join(', '));
