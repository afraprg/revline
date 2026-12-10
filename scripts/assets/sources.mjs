// Where each vehicle's production body comes from. `src` is relative to .cache/assets/src.
// Licensed bodies are downloaded once by fetch-vehicles.mjs (or fetch.mjs for the Khronos car). Every entry ends up in client/assets/manifests/vehicles.json.
// Hand-built cars by vinish.dev (original designs with no real makes or logos), CC BY 4.0, fetched
// by fetch-vehicles.mjs. They share one set of material names, so one rule maps them all:
//   the coloured Paint_* takes the player's paint (Paint_Black stripes and roofs stay black),
//   LED and bulb faces are the headlamps (the chrome reflector on cars with plain bulb lamps),
//   LED_Red / Lamp_Red the tail lamps (the dark red lamp body behind the lens on older cars),
//   Lamp_Amber the indicators, and the plate quads show the game's own plates.
const vinishRole = (name, all) => {
  if (/^Paint_/.test(name)) return name === 'Paint_Black' && all.some((n) => /^Paint_/.test(n) && n !== 'Paint_Black') ? undefined : 'paint';
  if (/^Glass/.test(name)) return 'glass';
  if (name === 'Plate') return 'plate';
  if (name === 'LED' || name === 'Bulb') return 'head';
  if (name === 'Reflector_Chrome' && !all.includes('LED') && !all.includes('Bulb')) return 'head';
  if (name === 'LED_Red' || name === 'Lamp_Red') return 'tail';
  if (name === 'Lamp_RedDark' && !all.includes('LED_Red') && !all.includes('Lamp_Red')) return 'tail';
  if (name === 'Lamp_Amber') return 'indicator';
  return undefined;
};
const vinish = (vehicle, file, category, title) => ({
  vehicle, kind: 'licensed', src: `vinish/${file}.glb`,
  download: `https://models.vinish.dev/${category}/${file}.glb`,
  url: `https://vinish.dev/free-3d-models/${category}`,
  licence: 'CC-BY-4.0. Original design by vinish.dev with no real makes, badges or logos.',
  attribution: `"${title}" by vinish.dev (https://vinish.dev/free-3d-models/), CC BY 4.0. Modified: plate text replaced, brake hub parts moved onto the wheels, its rims also offered as bought rims on the other cars, rescaled, recompressed.`,
  scene: {
    roles: vinishRole, widthFrom: 'paint', drop: [], emissiveScale: { Screens: 0.12 }, // dashboard screens bloom like a lamp at night otherwise
    wheels: { fl: 'Wheel_FL', fr: 'Wheel_FR', rl: 'Wheel_RL', rr: 'Wheel_RR' },
    tyre: 'Wheel_FL', steering: 'Steering_Wheel', steeringParts: ['Steering_Wheel'], steeringHub: [0, 0, 0], steeringAxis: [0, 0, -1], hubParts: /^(Caliper_.*|Pad|Bolt|Cast|Steel)$/,
    wheelRoles: (m) => (/^(Tyre|Tread_|Sidewall)/.test(m) ? 'tyre' : /^(Alloy|Alloy_Black|Chrome)$/.test(m) ? 'face' : m === 'Alloy_Dark' ? 'barrel' : /^(Bolt|Cap)$/.test(m) ? 'hub' : undefined),
    lod1: 0.2,
  },
});

export const VEHICLE_SOURCES = [
  vinish('kessler-mito', 'pocket-rocket-hatch', 'sports-cars', 'Pocket Rocket Hatch'),
  vinish('vanta-pulse', 'hot-hatchback', 'realistic-cars', 'Hot Hatchback'),
  vinish('orion-sabre', 'executive-sedan', 'realistic-cars', 'Executive Sedan'),
  vinish('hakuto-ryu', 'sport-sedan', 'realistic-cars', 'Sport Sedan'),
  vinish('brava-stallion', 'muscle-coupe', 'realistic-cars', 'Muscle Coupe'),
  vinish('ironclad-brute', 'supercharged-street-machine', 'muscle-cars', 'Supercharged Street Machine'),
  vinish('strada-veloce', 'mid-engine-supercar', 'realistic-cars', 'Mid-Engine Supercar'),
  vinish('taiga-ranger', 'luxury-suv', 'realistic-cars', 'Luxury SUV'),
  vinish('kaido-drift', 'pro-drift-coupe', 'drift-and-drag-cars', 'Pro Drift Coupe'),
  vinish('rosso-classico', 'sixties-sports-coupe', 'classic-cars-1950s-1970s', 'Sixties Sports Coupe'),
  vinish('meridian-72', 'personal-luxury-coupe', 'classic-cars-1950s-1970s', 'Personal Luxury Coupe'),
  {
    vehicle: 'nimbus-aero', kind: 'licensed', src: 'khronos/CarConcept/CarConcept.gltf',
    url: 'https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept',
    licence: 'CC-BY-4.0 (model, textures). Khronos logos and trademarks are excluded from the licence and are not used: the logo texture is replaced with a blank one, the licence-plate part is removed, and the tyre sidewalls (Khronos and 3DCommerce logos) are made plain.',
    attribution: 'Car Concept by Eric Chadwick, Darmstadt Graphics Group GmbH (2024), from the Khronos glTF Sample Assets, CC BY 4.0. Modified: plate and logos removed (body and tyre sidewalls), rescaled, recompressed.',
    scene: {
      roles: { 'Paint 1 Carmine': 'paint', 'Paint 2 Carmine': 'paint2', Glass: 'glass', Headlight: 'head', Brakelight: 'tail', Signallight: 'indicator', License: 'drop' },
      drop: ['License Plate', 'Axles'],
      wheels: { fl: 'WheelFrontL', fr: 'WheelFrontR', rl: 'WheelRearL', rr: 'WheelRearR' },
      tyre: '__unnamed__', steering: 'InteriorSteeringCylinder', steeringParts: ['InteriorSteeringCylinder'], steeringHub: [0, 0.25, 0], steeringAxis: [0, 1, 0],
      wheelRoles: (m) => (/^Tire/.test(m) ? 'tyre' : /^Rim/.test(m) ? 'face' : undefined),
      plainMaterials: { Tireside: [0.0137, 0.0137, 0.0137] }, // its textures carry logos
      wheelFixed: /^Brake$/, // the caliper inside each wheel steers but does not spin
      lod1: 0.18,
    },
  },
];

// The earlier image-to-3D bodies (generate.mjs, see MODELS3D in catalog.mjs), replaced by the
// hand-built cars above. Kept so any car can be switched back by moving its entry up.
export const GENERATED_SOURCES = [
  { vehicle: 'strada-veloce', kind: 'generated', src: 'generated3d/gen-sports-hi.glb' },
  { vehicle: 'vanta-pulse', kind: 'generated', src: 'generated3d/gen-hatch.glb' },
  { vehicle: 'brava-stallion', kind: 'generated', src: 'generated3d/gen-muscle.glb' },
  { vehicle: 'kessler-mito', kind: 'generated', src: 'generated3d/gen-compact.glb', flip: true }, // automatic front/back check failed (tail lamps not red enough); set by eye
  { vehicle: 'orion-sabre', kind: 'generated', src: 'generated3d/gen-exec.glb' },
  { vehicle: 'hakuto-ryu', kind: 'generated', src: 'generated3d/gen-rally.glb' },
  { vehicle: 'ironclad-brute', kind: 'generated', src: 'generated3d/gen-brute.glb', flip: true },
  { vehicle: 'taiga-ranger', kind: 'generated', src: 'generated3d/gen-suv.glb', flip: true },
  { vehicle: 'kaido-drift', kind: 'generated', src: 'generated3d/gen-drift.glb', drawLamps: true }, // its bumper lamps are a featureless blur in the source: drawn instead
  { vehicle: 'rosso-classico', kind: 'generated', src: 'generated3d/gen-gt60.glb', flip: true },
  { vehicle: 'meridian-72', kind: 'generated', src: 'generated3d/gen-coupe70.glb', flip: true },
];
