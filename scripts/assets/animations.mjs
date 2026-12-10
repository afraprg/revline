// Extracts the pedestrian animation clips from Quaternius' Universal Animation Library 1 and 2
// (CC0) into one small GLB: the library's skeleton in its rest pose plus the clips below, with
// rotation tracks for every bone and translation only for the root and pelvis. The game retargets
// these clips onto each character's MakeHuman skeleton when it loads (client/game/world/crowd).
//
//   node scripts/assets/animations.mjs
//
// Input (git-ignored): .cache/assets/src/quaternius/ual{1,2}/.../Unreal-Godot/UAL{1,2}_Standard.glb
// (downloaded from https://quaternius.itch.io/universal-animation-library and -2).
// Output: client/assets/characters/anims.glb

import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { resample } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { ROOT } from './fetch.mjs';

const SRC = join(ROOT, '.cache/assets/src/quaternius');
const OUT = join(ROOT, 'client/assets/characters/anims.glb');

// Clip name in the library → name in the game.
export const CLIPS = {
  Idle_Loop: 'idle',
  Idle_Talking_Loop: 'talk',
  Idle_TalkingPhone_Loop: 'phone',
  Idle_FoldArms_Loop: 'wait',
  Idle_No_Loop: 'shake',
  Yes: 'nod',
  Interact: 'press',
  Walk_Loop: 'walk',
  Walk_Formal_Loop: 'walkFormal',
  Walk_Carry_Loop: 'walkCarry',
  Jog_Fwd_Loop: 'jog',
  Sprint_Loop: 'run',
  Hit_Chest: 'flinch',
  Hit_Knockback: 'stumble',
  Death01: 'fall', // a fall to the ground (used with getUp for knock-downs; nothing graphic)
  LayToIdle: 'getUp',
  Sitting_Idle_Loop: 'sit',
  Sitting_Talking_Loop: 'sitTalk',
};

function find(dir, name) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { const r = find(p, name); if (r) return r; } else if (e.name === name) return p;
  }
  return null;
}

async function main() {
  const files = ['UAL1_Standard.glb', 'UAL2_Standard.glb'].map((f) => existsSync(SRC) && find(SRC, f));
  if (!files.every(Boolean)) { console.error('Missing UAL source files; see docs/ASSETS.md, "Pedestrians".'); process.exit(1); }
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const out = new Document();
  const buf = out.createBuffer();
  const scene = out.createScene('anims');
  const nodes = new Map();
  let made = 0;
  for (const file of files) {
    const src = await io.read(file);
    const skin = src.getRoot().listSkins()[0];
    const joints = skin.listJoints();
    if (!nodes.size) {
      // The skeleton in its rest pose (the library's bind pose).
      for (const j of joints) {
        const n = out.createNode(j.getName()).setTranslation(j.getTranslation()).setRotation(j.getRotation()).setScale(j.getScale());
        nodes.set(j.getName(), n);
      }
      for (const j of joints) {
        const parent = j.getParentNode();
        if (parent && nodes.has(parent.getName())) nodes.get(parent.getName()).addChild(nodes.get(j.getName()));
        else scene.addChild(nodes.get(j.getName()));
      }
    } else {
      for (const j of joints) {
        const n = nodes.get(j.getName());
        const d = n ? Math.max(...n.getRotation().map((x, i) => Math.abs(x - j.getRotation()[i]))) : 1;
        if (d > 1e-3) throw new Error(`rest pose differs for ${j.getName()} in ${file}`);
      }
    }
    for (const anim of src.getRoot().listAnimations()) {
      const name = CLIPS[anim.getName()];
      if (!name) continue;
      const a = out.createAnimation(name);
      for (const ch of anim.listChannels()) {
        const target = ch.getTargetNode()?.getName();
        const path = ch.getTargetPath();
        if (!nodes.has(target)) continue;
        if (path === 'scale') continue;
        if (path === 'translation' && target !== 'root' && target !== 'pelvis') continue;
        const s = ch.getSampler();
        const input = out.createAccessor().setType('SCALAR').setArray(s.getInput().getArray().slice()).setBuffer(buf);
        const output = out.createAccessor().setType(s.getOutput().getType()).setArray(s.getOutput().getArray().slice()).setBuffer(buf);
        const sampler = out.createAnimationSampler().setInput(input).setOutput(output).setInterpolation(s.getInterpolation());
        a.addSampler(sampler).addChannel(out.createAnimationChannel().setTargetNode(nodes.get(target)).setTargetPath(path).setSampler(sampler));
      }
      made++;
    }
  }
  await out.transform(resample({ tolerance: 2e-4 }));
  await MeshoptEncoder.ready;
  out.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const glb = await io.writeBinary(out);
  writeFileSync(OUT, glb);
  console.log(`anims.glb: ${made} clips, ${nodes.size} bones, ${(glb.length / 1024).toFixed(0)} KB`);
  const missing = Object.keys(CLIPS).filter((k) => !out.getRoot().listAnimations().some((a) => a.getName() === CLIPS[k]));
  if (missing.length) console.warn('missing clips:', missing.join(', '));
}

main().catch((e) => { console.error(e); process.exit(1); });
