#!/usr/bin/env node
// Development-time asset generator. Makes the optional texture and sound files listed in
// catalog.mjs with Runware (images) and ElevenLabs (sound effects and music), the same two services the
// clip-social project uses, and records what was made.
//
//   node scripts/assets/generate.mjs                 dry run: list what would be made and the cost
//   node scripts/assets/generate.mjs --run           generate (needs keys, stays inside the budget)
//   node scripts/assets/generate.mjs --manifest      rebuild the runtime manifest from files on disk
//
// Options: --only id,id   --kind texture|sfx|music   --budget 2.00   --force   --image-model <AIR>
//          --env-file <path>   read RUNWARE_API_KEY / ELEVENLABS_API_KEY (and *_BASE_URL) from a
//                              dotenv file, for example another project's .env. Only those four
//                              names are read; values are never printed, logged or written.
//
// Rules this script keeps:
//   - It never runs as part of the game, the build or the tests. The game works with no generated
//     files and never talks to either service.
//   - Nothing is requested twice: each request is hashed (model + prompt + parameters) and a file
//     whose hash matches the manifest is reused. --force overrides that for the ids you name.
//   - Spending is capped: the estimate must fit the budget before anything is sent, and the run
//     stops when recorded spend plus the next estimate would pass it.
//   - Every file gets a manifest entry: source, model, prompt, parameters, cost and licence note.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BUDGET_USD, DEFAULT_IMAGE_MODEL, IMAGE_USD_ESTIMATE, IMAGES, MODELS3D, MUSIC, MUSIC_USD_PER_MINUTE, SFX_USD_PER_SECOND, SOUNDS, TEXTURES } from './catalog.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC = join(ROOT, 'client/assets');
const LEDGER = join(PUBLIC, 'manifests/generated.json');
const RUNTIME = join(PUBLIC, 'manifests/runtime.json');
const ORIGINALS = join(ROOT, '.cache/assets');
const LICENCE = {
  runware: 'Generated with Runware for this project. Output is owned by the account holder under the Runware terms of service; check the terms of the chosen model before commercial use.',
  elevenlabs: 'Generated with ElevenLabs sound effects for this project. Commercial use requires a paid ElevenLabs plan; free-plan output needs attribution.',
  'elevenlabs-music': 'Generated with Eleven Music (ElevenLabs) for this project, instrumental. The Music API is paid-plan only; its output may be used commercially under the ElevenLabs terms for that plan.',
};
const MAX_BYTES = { texture: 700_000, image: 900_000, sfx: 420_000, music: 1_600_000, model3d: 60_000_000 };
/** 3D results are source material for scripts/assets/import.mjs, so they stay out of the served folder. */
const baseOf = (j) => (j.kind === 'model3d' ? ROOT : PUBLIC);

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const only = opt('only', '').split(',').filter(Boolean);
const kind = opt('kind', '');
const budget = Number(opt('budget', process.env.REVLINE_ASSET_BUDGET_USD ?? DEFAULT_BUDGET_USD));
const imageModel = opt('image-model', process.env.REVLINE_IMAGE_MODEL ?? DEFAULT_IMAGE_MODEL);
const run = flag('run');
const force = flag('force');

/** Reads only the four known names from a dotenv file. Values stay in memory. */
function loadKeys() {
  const names = ['RUNWARE_API_KEY', 'RUNWARE_BASE_URL', 'ELEVENLABS_API_KEY', 'ELEVENLABS_BASE_URL'];
  const env = Object.fromEntries(names.map((n) => [n, process.env[n] ?? '']));
  const file = opt('env-file', '');
  if (file) {
    if (!existsSync(file)) fail(`--env-file: ${file} does not exist`);
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (!m || !names.includes(m[1]) || env[m[1]]) continue;
      env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return {
    runware: env.RUNWARE_API_KEY, runwareUrl: env.RUNWARE_BASE_URL || 'https://api.runware.ai/v1',
    eleven: env.ELEVENLABS_API_KEY, elevenUrl: (env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/$/, ''),
  };
}

function fail(msg) { console.error(`\n${msg}\n`); process.exit(1); }
const usd = (n) => `$${n.toFixed(3)}`;
const readJson = (p, d) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return d; } };
const hashOf = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 24);

/** The full, ordered list of jobs with their request parameters, output path, hash and estimate. */
function plan() {
  const jobs = [];
  for (const t of TEXTURES) {
    const size = t.size ?? 1024;
    const params = { width: size, height: size, outputFormat: 'WEBP', numberResults: 1 };
    jobs.push({ key: t.id, id: t.id, kind: 'texture', category: t.category, source: 'runware', model: imageModel, prompt: t.prompt, params, meta: { metres: t.metres },
      file: `generated/${t.category}/${t.id}.webp`, estimate: IMAGE_USD_ESTIMATE * (size / 1024) ** 2 });
  }
  for (const t of IMAGES) {
    const params = { width: t.width ?? 1024, height: t.height ?? 1024, outputFormat: 'WEBP', numberResults: 1, ...(t.seed ? { seed: t.seed } : {}) };
    jobs.push({ key: t.id, id: t.id, kind: 'image', category: t.category, source: 'runware', model: t.model ?? imageModel, prompt: t.prompt, params, reference: t.ref, meta: t.meta ?? {},
      file: `generated/${t.category}/${t.id}.webp`, estimate: (t.estimate ?? IMAGE_USD_ESTIMATE) * (params.width * params.height) / 1024 ** 2 });
  }
  for (const m of MODELS3D) {
    jobs.push({ key: m.id, id: m.id, kind: 'model3d', category: m.category ?? 'vehicles', source: 'runware', model: m.model, prompt: m.prompt ?? '', params: { settings: m.settings ?? {} }, reference: m.image, meta: m.meta ?? {},
      file: `.cache/assets/src/generated3d/${m.id}.glb`, estimate: m.estimate ?? 0.06 });
  }
  for (const s of SOUNDS) {
    // Older entries keep their original request (and so their hash); seamless loops use model v2.
    const params = { duration_seconds: s.seconds, prompt_influence: s.influence ?? 0.5, output_format: 'mp3_44100_128', ...(s.seamless ? { loop: true, model_id: 'eleven_text_to_sound_v2' } : {}) };
    jobs.push({ key: `${s.id}-${s.variant}`, id: s.id, kind: 'sfx', category: s.category, source: 'elevenlabs', model: 'sound-generation', prompt: s.prompt, params, meta: { loop: !!s.loop, seconds: s.seconds },
      file: `generated/${s.category}/${s.id}-${s.variant}.mp3`, estimate: s.seconds * SFX_USD_PER_SECOND });
  }
  for (const m of MUSIC) {
    const params = { model_id: 'music_v1', music_length_ms: m.seconds * 1000, force_instrumental: true, output_format: 'mp3_44100_96' };
    jobs.push({ key: `${m.id}-${m.variant}`, id: m.id, kind: 'music', category: m.category, source: 'elevenlabs', model: 'music_v1', prompt: m.prompt, params, meta: { loop: true, seconds: m.seconds },
      file: `generated/${m.category}/${m.id}-${m.variant}.mp3`, estimate: (m.seconds / 60) * MUSIC_USD_PER_MINUTE });
  }
  for (const j of jobs) j.hash = hashOf({ source: j.source, model: j.model, prompt: j.prompt, params: j.params, ...(j.reference ? { reference: j.reference } : {}) });
  return jobs.filter((j) => (!kind || j.kind === kind) && (!only.length || only.includes(j.id) || only.includes(j.key)));
}

/** Rebuilds what the game reads: ids to files, only for files that exist. */
function writeRuntime(ledger) {
  const rt = { version: 1, note: 'Written by scripts/assets/generate.mjs. Optional: the game falls back to procedural assets for anything not listed.', textures: {}, audio: {}, loops: [] };
  for (const e of Object.values(ledger.assets).sort((a, b) => a.file.localeCompare(b.file))) {
    if (e.kind === 'model3d' || !existsSync(join(PUBLIC, e.file))) continue;
    if (e.kind === 'image') (rt.images ??= {})[e.id] = { url: `/${e.file}`, ...(e.meta ?? {}) };
    else if (e.kind === 'texture') rt.textures[e.id] = { url: `/${e.file}`, metres: e.meta?.metres ?? 4 };
    else { (rt.audio[e.id] ??= []).push(`/${e.file}`); if (e.meta?.loop && !rt.loops.includes(e.id)) rt.loops.push(e.id); }
  }
  mkdirSync(dirname(RUNTIME), { recursive: true });
  writeFileSync(RUNTIME, `${JSON.stringify(rt, null, 2)}\n`);
  return rt;
}

/** A previously generated file as a data URI, for jobs that build on another job's output. */
function referenceData(job, ledger) {
  const ref = ledger.assets[job.reference];
  if (!ref) throw new Error(`reference "${job.reference}" has not been generated yet`);
  const path = join(ref.kind === 'model3d' ? ROOT : PUBLIC, ref.file);
  const ext = path.split('.').pop();
  return `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${readFileSync(path).toString('base64')}`;
}

async function runware(keys, task) {
  const res = await fetch(keys.runwareUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keys.runware}` }, body: JSON.stringify([task]) });
  const body = await res.json().catch(() => ({}));
  const err = body.errors?.[0] ?? body.error;
  if (!res.ok || err) throw new Error(`Runware ${res.status}: ${err?.message ?? 'request failed'}`);
  return body.data ?? [];
}

/** Image-to-3D. Starts the task, then polls until the GLB is ready. */
async function model3d(job, keys, ledger) {
  const taskUUID = randomUUID();
  const task = { taskType: '3dInference', taskUUID, model: job.model, deliveryMethod: 'async', includeCost: true, inputs: { image: referenceData(job, ledger) }, ...job.params };
  if (job.prompt) task.positivePrompt = job.prompt;
  let rows = await runware(keys, task);
  const started = Date.now();
  for (;;) {
    const row = rows.find((d) => d.taskUUID === taskUUID && (d.outputs?.files?.length || d.status === 'error' || d.status === 'success'));
    if (row?.status === 'error') throw new Error(`3D task failed: ${row.message ?? row.error ?? 'unknown'}`);
    const url = row?.outputs?.files?.[0]?.url;
    if (url) {
      const file = await fetch(url);
      if (!file.ok) throw new Error(`download failed (${file.status})`);
      return { bytes: Buffer.from(await file.arrayBuffer()), cost: typeof row.cost === 'number' ? row.cost : null };
    }
    if (Date.now() - started > 9 * 60_000) throw new Error(`3D task ${taskUUID} still running after 9 minutes (it may finish later; re-run to retry)`);
    await new Promise((r) => setTimeout(r, 4000));
    rows = await runware(keys, { taskType: 'getResponse', taskUUID });
  }
}

async function image(job, keys, ledger) {
  const task = { taskType: 'imageInference', taskUUID: randomUUID(), model: job.model, positivePrompt: job.prompt, outputType: 'URL', includeCost: true, ...job.params };
  if (job.reference) task.inputs = { referenceImages: [referenceData(job, ledger)] };
  const res = await fetch(keys.runwareUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${keys.runware}` }, body: JSON.stringify([task]) });
  const body = await res.json().catch(() => ({}));
  const err = body.errors?.[0] ?? body.error;
  if (!res.ok || err) throw new Error(`Runware ${res.status}: ${err?.message ?? 'request failed'}`);
  const out = body.data?.find((d) => d.imageURL);
  if (!out) throw new Error('Runware returned no image');
  const file = await fetch(out.imageURL);
  if (!file.ok) throw new Error(`download failed (${file.status})`);
  return { bytes: Buffer.from(await file.arrayBuffer()), cost: typeof out.cost === 'number' ? out.cost : null };
}

async function sound(job, keys) {
  const { output_format, ...body } = job.params;
  const res = await fetch(`${keys.elevenUrl}/v1/sound-generation?output_format=${output_format}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'xi-api-key': keys.eleven }, body: JSON.stringify({ text: job.prompt, ...body }),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(`ElevenLabs ${res.status}: ${detail?.detail?.message ?? detail?.detail?.status ?? 'request failed'}`);
  }
  return { bytes: Buffer.from(await res.arrayBuffer()), cost: null };
}

async function music(job, keys) {
  const { output_format, model_id, ...body } = job.params;
  const res = await fetch(`${keys.elevenUrl}/v1/music?output_format=${output_format}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'xi-api-key': keys.eleven }, body: JSON.stringify({ prompt: job.prompt, model_id, ...body }),
  });
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error(`ElevenLabs music ${res.status}: ${detail?.detail?.message ?? detail?.detail?.status ?? 'request failed'}`);
  }
  return { bytes: Buffer.from(await res.arrayBuffer()), cost: null };
}

const ledger = readJson(LEDGER, { version: 1, spentUsd: 0, assets: {} });

if (flag('manifest')) {
  const rt = writeRuntime(ledger);
  console.log(`runtime manifest: ${Object.keys(rt.textures).length} textures, ${Object.values(rt.audio).flat().length} sounds`);
  process.exit(0);
}

const jobs = plan();
if (!jobs.length) fail('Nothing matches --only / --kind.');
const todo = [];
console.log(`\n${run ? 'Generating' : 'Dry run (nothing is sent; add --run to generate)'}\n`);
console.log('  status   kind     file                                        model               est.');
for (const j of jobs) {
  const had = ledger.assets[j.key];
  const cached = !force && had?.hash === j.hash && existsSync(join(baseOf(j), j.file));
  if (!cached) todo.push(j);
  console.log(`  ${(cached ? 'cached' : had ? 'changed' : 'new').padEnd(8)} ${j.kind.padEnd(8)} ${j.file.padEnd(43)} ${j.model.padEnd(19)} ${cached ? '-' : usd(j.estimate)}`);
}
const estimate = todo.reduce((s, j) => s + j.estimate, 0);
const perSource = (src) => todo.filter((j) => j.source === src);
console.log(`\n  to generate: ${todo.length} of ${jobs.length}   (${perSource('runware').length} images or models via Runware, ${perSource('elevenlabs').length} sounds via ElevenLabs, ${perSource('elevenlabs').reduce((s, j) => s + j.meta.seconds, 0).toFixed(1)} s of audio)`);
console.log(`  estimated cost: ${usd(estimate)}   budget: ${usd(budget)}   spent so far (all runs): ${usd(ledger.spentUsd ?? 0)}`);
const over = (ledger.spentUsd ?? 0) + estimate > budget + 1e-9;
if (over) console.log('  Spent so far plus this estimate is over the budget: raise --budget (needs approval) or narrow the batch with --only / --kind.');
if (!run) { console.log(''); process.exit(0); }

if (!todo.length) { writeRuntime(ledger); console.log('\nEverything is cached.\n'); process.exit(0); }
if (over) fail('Refusing to start: spent so far plus the estimate is over the budget.');
const keys = loadKeys();
if (perSource('runware').length && !keys.runware) fail('RUNWARE_API_KEY is not set (environment or --env-file).');
if (perSource('elevenlabs').length && !keys.eleven) fail('ELEVENLABS_API_KEY is not set (environment or --env-file).');

let spent = 0, made = 0;
const failed = [];
for (const j of todo) {
  if ((ledger.spentUsd ?? 0) + j.estimate > budget + 1e-9) { console.log(`  budget reached (${usd(spent)} of ${usd(budget)}): stopping before ${j.key}`); break; }
  process.stdout.write(`  ${j.key} ... `);
  try {
    const out = j.kind === 'sfx' ? await sound(j, keys) : j.kind === 'music' ? await music(j, keys) : j.kind === 'model3d' ? await model3d(j, keys, ledger) : await image(j, keys, ledger);
    const cost = out.cost ?? j.estimate;
    spent += cost;
    mkdirSync(ORIGINALS, { recursive: true });
    if (j.kind !== 'model3d') writeFileSync(join(ORIGINALS, `${j.key}-${j.hash}.${j.file.split('.').pop()}`), out.bytes);
    const dest = join(baseOf(j), j.file);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, out.bytes);
    const size = statSync(dest).size;
    ledger.assets[j.key] = { id: j.id, kind: j.kind, category: j.category, file: j.file, source: j.source, model: j.model, prompt: j.prompt, params: j.params, ...(j.reference ? { reference: j.reference } : {}), meta: j.meta, hash: j.hash,
      costUsd: Number(cost.toFixed(5)), costSource: out.cost == null ? 'estimated' : 'reported', bytes: size, createdAt: new Date().toISOString(), licence: LICENCE[j.kind === 'music' ? 'elevenlabs-music' : j.source] };
    ledger.spentUsd = Number(((ledger.spentUsd ?? 0) + cost).toFixed(5));
    writeFileSync(LEDGER, `${JSON.stringify(ledger, null, 2)}\n`); // after every file, so a crash loses nothing that was paid for
    made++;
    console.log(`ok  ${(size / 1024).toFixed(0)} KB  ${usd(cost)}${size > MAX_BYTES[j.kind] ? '  (large: consider a smaller size or shorter clip)' : ''}`);
  } catch (e) {
    failed.push(j.key);
    console.log(`failed: ${e.message}`);
  }
}
writeRuntime(ledger);
console.log(`\n  made ${made}, failed ${failed.length}${failed.length ? ` (${failed.join(', ')})` : ''}, spent this run ${usd(spent)}, total ${usd(ledger.spentUsd ?? 0)}\n`);
process.exit(failed.length ? 2 : 0);
