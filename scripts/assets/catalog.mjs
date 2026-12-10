// What the asset generator can make. Each entry is one file. Ids are what the game asks for at
// run time (client/game/assets/assets.ts); a missing file simply leaves the procedural version
// in place. Prompts describe original, generic material: no brands, logos or game references.

const TILE = 'seamless tileable texture, top-down orthographic photo, flat even diffuse lighting, no shadows, no perspective, no objects, no text, photorealistic, high detail';

/** @type {{ id: string, kind: 'texture', category: string, prompt: string, size?: number, metres: number }[]} */
export const TEXTURES = [
  { id: 'asphalt', category: 'environment', metres: 6, prompt: `Worn city asphalt road surface, fine dark grey aggregate, subtle hairline cracks and faint tyre polish, ${TILE}` },
  { id: 'paving', category: 'environment', metres: 4, prompt: `Grey concrete pavement slabs for a city sidewalk, square flags with thin joints, light weathering and faint stains, ${TILE}` },
  { id: 'grass', category: 'environment', metres: 5, prompt: `Short mown park grass, mixed green blades with a few dry patches, ${TILE}` },
  { id: 'concrete', category: 'environment', metres: 5, prompt: `Cast concrete wall surface, formwork marks, subtle water streaks, mid grey, ${TILE}` },
  { id: 'garage-floor', category: 'garage', metres: 6, prompt: `Polished sealed workshop concrete floor, smooth grey with faint trowel swirls, a few tyre scuffs and small oil spots, ${TILE}` },
  { id: 'garage-wall', category: 'garage', metres: 4, prompt: `Painted concrete blockwork wall, off-white paint over visible block joints, light scuffs, ${TILE}` },
];

/**
 * `loop` marks a sound the game loops; `seamless` also asks ElevenLabs for a clip that loops
 * without a seam (sound effects model v2), which the engine and tyre loops need.
 * @type {{ id: string, kind: 'sfx', category: string, prompt: string, seconds: number, influence?: number, loop?: boolean, seamless?: boolean }[]}
 */
export const SOUNDS = [
  { id: 'impact-light', variant: 1, category: 'audio', seconds: 1.0, influence: 0.6, prompt: 'Car bumper light impact, dull plastic and metal thud, close, dry, no music' },
  { id: 'impact-light', variant: 2, category: 'audio', seconds: 1.0, influence: 0.6, prompt: 'Car body panel scrape and knock against a barrier, short, close, dry, no music' },
  { id: 'impact-heavy', variant: 1, category: 'audio', seconds: 1.6, influence: 0.6, prompt: 'Heavy car crash, sheet metal crunch and bumper crack, close, dry, no music' },
  { id: 'impact-heavy', variant: 2, category: 'audio', seconds: 1.6, influence: 0.6, prompt: 'Violent car collision, deep metal crunch with debris rattle, close, dry, no music' },
  { id: 'glass', variant: 1, category: 'audio', seconds: 1.4, influence: 0.6, prompt: 'Car window glass shattering and pieces falling on asphalt, close, dry, no music' },
  { id: 'thunder', variant: 1, category: 'audio', seconds: 6, influence: 0.5, prompt: 'Distant rolling thunder over a city, low rumble with long tail, no rain, no music' },
  { id: 'thunder', variant: 2, category: 'audio', seconds: 5, influence: 0.5, prompt: 'Thunder crack then a deep rolling rumble fading away, outdoors, no music' },
  { id: 'rain', variant: 1, category: 'audio', seconds: 12, influence: 0.5, loop: true, prompt: 'Steady heavy rain on a city street and car roof, constant, no thunder, no voices, no music' },
  { id: 'city', variant: 1, category: 'audio', seconds: 14, influence: 0.4, loop: true, prompt: 'Distant city ambience at street level, far traffic hum, faint wind between buildings, no voices, no sirens, no music' },
  { id: 'garage', variant: 1, category: 'audio', seconds: 12, influence: 0.4, loop: true, prompt: 'Quiet car workshop room tone, fluorescent light hum, faint air compressor in the next room, occasional soft metal tick, no voices, no music' },
  { id: 'wrench', variant: 1, category: 'audio', seconds: 1.5, influence: 0.6, prompt: 'Pneumatic impact wrench short burst tightening a wheel nut, workshop, close, no music' },
  // Engine loops: three engine families, each at idle, low and high revs under load, and coasting
  // off the throttle. The game crossfades them by rpm and throttle and bends their pitch between
  // the recorded speeds. Every prompt asks for one constant engine speed, so the pitch is known.
  ...Object.entries({
    i4: 'turbocharged inline four-cylinder sports hatchback engine, raspy and buzzy, sport exhaust',
    v6: 'naturally aspirated V6 sports coupe engine, smooth and howling, sport exhaust',
    v8: 'big American V8 muscle car engine, deep burbling rumble, loud exhaust',
  }).flatMap(([fam, engine]) => [
    { id: `engine-${fam}-idle`, variant: 1, category: 'audio/engine', seconds: 4, influence: 0.75, loop: true, seamless: true, prompt: `${engine}, idling at a steady 900 rpm, recorded from behind the car near the exhaust, constant engine speed, no revving, no other sounds, no music` },
    { id: `engine-${fam}-low`, variant: 1, category: 'audio/engine', seconds: 4, influence: 0.75, loop: true, seamless: true, prompt: `${engine}, held at a constant 2500 rpm under part throttle load, recorded from behind the car, steady engine speed, no gear changes, no tyre noise, no music` },
    { id: `engine-${fam}-high`, variant: 1, category: 'audio/engine', seconds: 4, influence: 0.75, loop: true, seamless: true, prompt: fam === 'v8'
      // The first V8 take (same prompt as the others) came out lower in pitch than its 2500 rpm
      // loop: the "deep rumble" wording won over the rpm. A second, asking for a screaming high
      // note, was high but revved up and down in pulses. This one holds the note on a dyno.
      ? 'American V8 engine on a dyno held perfectly steady at 6500 rpm, full throttle, one continuous sustained high-pitched howl with a metallic rasp, the same pitch and loudness from start to end, no revving up or down, no pulses, no gear changes, no low rumble, no tyre noise, no music'
      : `${engine}, held at a constant 6000 rpm at full throttle, loud and aggressive, recorded from behind the car, steady engine speed, no gear changes, no tyre noise, no music` },
    { id: `engine-${fam}-off`, variant: 1, category: 'audio/engine', seconds: 4, influence: 0.75, loop: true, seamless: true, prompt: `${engine}, coasting off throttle at a steady 4000 rpm, engine braking with exhaust burble and light crackle, recorded from behind the car, steady engine speed, no music` },
  ]),
  // Car effects.
  { id: 'skid', variant: 1, category: 'audio/car', seconds: 4, influence: 0.7, loop: true, seamless: true, prompt: 'Car tyres skidding and squealing on dry asphalt, continuous steady screech, no engine, no music' },
  { id: 'nitro', variant: 1, category: 'audio/car', seconds: 4, influence: 0.7, loop: true, seamless: true, prompt: 'Nitrous oxide injection, steady high-pressure gas rush and hiss, continuous, no engine, no music' },
  { id: 'blowoff', variant: 1, category: 'audio/car', seconds: 1.2, influence: 0.7, prompt: 'Turbocharger blow-off valve release, one sharp pressurised air psssh, close, dry, no engine, no music' },
  { id: 'blowoff', variant: 2, category: 'audio/car', seconds: 1.2, influence: 0.7, prompt: 'Turbocharger compressor surge flutter when lifting off the throttle, fast chattering whoosh, close, no music' },
  { id: 'backfire', variant: 1, category: 'audio/car', seconds: 1.2, influence: 0.7, prompt: 'Car exhaust backfire on deceleration, two or three sharp loud pops and crackles, close, outdoors, no music' },
  { id: 'backfire', variant: 2, category: 'audio/car', seconds: 1.2, influence: 0.7, prompt: 'Single loud car exhaust backfire bang with a short crackle tail, outdoors, no music' },
  { id: 'shift', variant: 1, category: 'audio/car', seconds: 0.8, influence: 0.7, prompt: 'Manual car gearbox gear change clunk, short mechanical click and thunk, close, no engine, no music' },
  { id: 'engine-start', variant: 1, category: 'audio/car', seconds: 2.5, influence: 0.6, prompt: 'Sports car engine start, short starter motor crank then the engine catches with a rev and settles to idle, close, no music' },
  { id: 'engine-start', variant: 2, category: 'audio/car', seconds: 2.5, influence: 0.6, prompt: 'V8 muscle car engine starting, starter whine then a loud rumbling catch and blip, settles to idle, no music' },
];

/**
 * Music (ElevenLabs Music, instrumental). Original tracks; prompts name moods and instruments,
 * never artists or existing songs.
 * @type {{ id: string, variant: number, category: string, seconds: number, prompt: string }[]}
 */
export const MUSIC = [
  { id: 'music-menu', variant: 1, category: 'audio/music', seconds: 120, prompt: 'Instrumental night-drive synthwave for a street racing game menu and garage, 100 BPM, warm analog synth pads, pulsing bass, gated drums, moody city lights at night, steady energy, no vocals, ends where it began so it can loop' },
  { id: 'music-race', variant: 1, category: 'audio/music', seconds: 120, prompt: 'Instrumental high-energy electronic racing music for a street racing game, 128 BPM, driving four-on-the-floor drums, punchy sidechained bass, bright synth leads and arpeggios, constant momentum, no breakdowns, no vocals, ends where it began so it can loop' },
  { id: 'music-race-final', variant: 1, category: 'audio/music', seconds: 120, prompt: 'Instrumental intense electronic racing music for the final lap of a street race, 140 BPM, fast breakbeat drums, distorted reese bass, urgent rising synth stabs, tense and thrilling, no vocals, ends where it began so it can loop' },
];

/** Eleven Music API price per minute of audio (elevenlabs.io/pricing/api; paid plans only). */
export const MUSIC_USD_PER_MINUTE = 0.15;

/**
 * One-off images: reference renders for image-to-3D, building elevations, shop fronts, posters.
 * `ref` names another image to edit (the result keeps its layout), e.g. a night version.
 * @type {{ id: string, category: string, prompt: string, width?: number, height?: number, ref?: string, model?: string, seed?: number, meta?: object }[]}
 */
const CAR_REF = 'entire car fully in frame with margin, isolated on a plain seamless light grey studio background, soft even diffuse studio lighting, satin vivid pure green paint (chroma green) on every body panel, dark tinted windows, black tyres with silver alloy wheels, no badges, no logos, no text, no number plate text, no people, original fictional design, photorealistic product render, sharp focus';
export const IMAGES = [
  // Reference renders for image-to-3D. The green paint is a key: the importer turns it into a paint mask so the game can repaint the car.
  { id: 'ref-sports', category: 'vehicles/ref', width: 1344, height: 768, prompt: `Modern two-door sports coupe, low and wide, long bonnet, cab set back, fastback roofline, short rear deck with a subtle lip, large wheels, front three-quarter view from slightly above, ${CAR_REF}` },
  { id: 'ref-hatch', category: 'vehicles/ref', width: 1344, height: 768, prompt: `Modern five-door performance hot hatchback, compact, short bonnet, upright tailgate with a roof spoiler, flared arches, front three-quarter view from slightly above, ${CAR_REF}` },
  ...[11, 23, 37].map((seed) => ({ id: `ref-hatch-${seed}`, category: 'vehicles/ref', width: 1344, height: 768, seed, prompt: `A single modern five-door performance hot hatchback car, only one car in the image, compact European hot hatch proportions, short bonnet, steep tailgate with roof spoiler, wide flared wheel arches, plain smooth grille with no emblem, front three-quarter view from slightly above, ${CAR_REF}` })),
  { id: 'ref-muscle', category: 'vehicles/ref', width: 1344, height: 768, prompt: `Classic late-1960s style American muscle car coupe, long flat bonnet with a bulge, short boot, wide rectangular grille with round headlights, chrome bumpers, pillarless hardtop, front three-quarter view from slightly above, ${CAR_REF}` },
  // The rest of the catalogue, one body style per car so categories read apart. Two seeds each; the importer uses the better one.
  ...Object.entries({
    compact: 'A single small modern three-door city car, only one car in the image, very short overhangs, tall rounded cabin, short sloping bonnet, cheeky round-cornered headlamps, small rear roof spoiler, compact 3.8 metre proportions',
    exec: 'A single large modern four-door executive sports saloon, only one car in the image, long bonnet, sleek coupe-like roofline, short boot with an integrated lip, slim LED headlamps, wide low stance',
    rally: 'A single modern four-door compact sports sedan with a tall rear wing, only one car in the image, rally-inspired, bonnet scoop, flared arches, aggressive front bumper with large intakes',
    brute: 'A single modern American muscle coupe, only one car in the image, long bonnet with a power bulge, upright blunt nose with a wide grille, short boot, aggressive wide stance',
    suv: 'A single modern mid-size performance SUV, only one car in the image, tall boxy body, high ground clearance, roof rails, chunky wheel arch cladding, upright tailgate',
    drift: 'A single 1990s-style compact rear-drive two-door coupe, only one car in the image, low wedge nose with slim rectangular headlamps, long bonnet, notchback boot with a rear wing, fictional design',
    gt60: 'A single 1960s-style Italian grand tourer coupe, only one car in the image, long curvaceous bonnet, round covered headlamps, oval grille opening, small cabin set far back, chrome bumpers, wire-spoke-look wheels, fictional design',
    coupe70: 'A single 1970s-style European two-door coupe, only one car in the image, crisp straight lines, long flat bonnet, quad round headlamps in a full-width grille, thin chrome bumpers, fastback rear, fictional design',
  }).flatMap(([k, d]) => [5, 19].map((seed) => ({ id: `ref-${k}-${seed}`, category: 'vehicles/ref', width: 1344, height: 768, seed, prompt: `${d}, plain smooth surfaces with no emblem, front three-quarter view from slightly above, ${CAR_REF}` }))),
];

/**
 * Image-to-3D jobs. The GLB lands in .cache/assets/src/generated3d/ and is turned into a game
 * asset by scripts/assets/import.mjs.
 * @type {{ id: string, image: string, model: string, settings?: object, estimate?: number, meta?: object }[]}
 */
export const MODELS3D = [
  { id: 'gen-sports', image: 'ref-sports', model: 'microsoft:trellis-2@4b', settings: { resolution: 1024, textureSize: 2048, decimationTarget: 150000 }, estimate: 0.06 },
  { id: 'gen-sports-hi', image: 'ref-sports', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.08 },
  { id: 'gen-hatch', image: 'ref-hatch-37', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.08 },
  { id: 'gen-muscle', image: 'ref-muscle', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.08 },
  { id: 'gen-compact', image: 'ref-compact-5', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.09 },
  { id: 'gen-exec', image: 'ref-exec-5', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.09 },
  { id: 'gen-rally', image: 'ref-rally-19', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.09 },
  { id: 'gen-brute', image: 'ref-brute-5', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.09 },
  { id: 'gen-suv', image: 'ref-suv-19', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.09 },
  { id: 'gen-drift', image: 'ref-drift-5', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.09 },
  { id: 'gen-gt60', image: 'ref-gt60-19', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.09 },
  { id: 'gen-coupe70', image: 'ref-coupe70-19', model: 'microsoft:trellis-2@4b', settings: { resolution: 1536, textureSize: 2048, decimationTarget: 300000 }, estimate: 0.09 },
];

/** ElevenLabs sound effects are billed per second of audio (same rule clip-social uses). */
export const SFX_USD_PER_SECOND = (40 / 1000) * 0.3;
/** Planning figure for one 1024 px image on the default model; the real cost comes back with each result. */
export const IMAGE_USD_ESTIMATE = 0.02;
export const DEFAULT_IMAGE_MODEL = 'runware:400@2';
export const DEFAULT_BUDGET_USD = 2;
