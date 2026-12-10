# Graphics record

Two passes are recorded here. The **photorealism pass** (latest) replaced the procedural cars with
real 3D models, moved lighting to photographed HDR environments, rebuilt the roads with
photographed surfaces, added a detailed downtown district, traffic and pedestrians, and fixed the
look problems listed below. The **first upgrade** (further down) took the original prototype to a
consistent art direction.

- [screenshots/compare-phase2.html](screenshots/compare-phase2.html): photorealism pass, 18 matched
  before/after views (`phase1/` → `phase2/`), four new views, and phone screenshots.
- The first upgrade's before/after screenshots were removed from the repository to keep it small.
  Its write-up below stands on its own.

All shots are captured by `scripts/shots.ts` on the High preset at 1600 × 900. GTA V was used as a
quality reference only; no assets, maps, textures or designs from it or any other game are used.

## Photorealism pass

### Problems found at the start

1. **Cars** were procedural lofts. They had the right proportions but read as game props.
2. **Colour**: an unnatural blue cast in shade and washed-out, sky-blue reflections on paint.
3. **Contact shadows** showed as soft rectangles under every car, with visible edges.
4. **Night** was too dark overall, while lit windows were over-bright.
5. **Rain**: oversized streaks, white spray at night, and wet roads that behaved like mirrors.
6. **Roads** were one clean tiling texture, with no cracks, drains or furniture.
7. **The city** had no traffic and no people.
8. **Garage**: a mirror floor that doubled every car, and poor framing on phones.
9. **Phones**: lobby panels squeezed to their headers, a clipped garage, and HUD elements
   overlapping the touch pedals in landscape.

### What changed

| Area | Change |
| --- | --- |
| Cars | Twelve hand-built CC BY 4.0 models of original designs: eleven by vinish.dev and one from the Khronos samples ([ASSETS.md](ASSETS.md#third-party-art)). Each keeps its own materials, lamp units and interior; the game sets the paint, spins and steers the model's own wheels and fits bought rims (other cars' own rims) and tyre looks onto them, writes its plate text on the model's plates, lights the model's own lamps, and places the cockpit camera behind the modelled steering wheel. Two levels of detail. Physics shapes are separate and unchanged. (The earlier image-to-3D bodies and their importer remain available, see ASSETS.md) |
| Lamps | Head, tail and indicator glow is limited to the front and rear ends of the body, so lamp-coloured texels on the flanks no longer light up at night |
| Image-based lighting | A photographed CC0 HDR panorama per time of day (and one for the garage), prefiltered with PMREM. On load each map is normalised and **white-balanced against its upper hemisphere**; this is what removed the blue cast and the blue reflections |
| Contact shadows | A superellipse falloff instead of a separable box, so there is no rectangular outline |
| Night | Panorama strength set for night rather than normalised to day, a cool moonlit key, and window glow toned down |
| Bloom | Only light above the threshold blooms, capped per pixel, so the moon's glint on glossy paint and a lamp just over the line no longer flood the frame; lit headlamps glow from the reflector rather than blowing out as one flat patch (`screenshots/cars/night-headlamps-before-after.jpg`, before on the left); the smoked lamps on the Vanta Pulse and Hakuto Ryu now keep a lit reflector too (`screenshots/cars/dark-headlamps-before-after.jpg`) |
| Rain | Darker exposure and fill; short streaks (0.55–1.05 m) that fade near the camera and dim with the scene light; spray tinted by scene light. Wet asphalt darkens and drops to roughness 0.2, and only puddles approach a mirror (0.07, with ripples), so roads are wet, not chrome |
| Roads | CC0 photographed asphalt, pavement and concrete with derived normal and roughness; cracks, patches and oil in the ground shader; kerb drain grates every 32 m; lane markings kept crisp |
| Reference district | 16 downtown buildings rebuilt from a CC0 modular facade kit (7,375 instanced pieces, 100 draws) |
| Street furniture | CC0 fire hydrants, bins and utility cabinets, instanced and collidable on the server |
| Traffic | Server-authoritative: the server drives traffic cars along lanes with following distance and give-way at crossings, collides them with players (a hard hit turns one into a physics-driven wreck), and sends them in the normal snapshots. Room setting **Traffic: Off / Light / Normal** (host only, default Light) |
| Pedestrians | Client-only decoration: up to 100 instanced walkers on the pavements (by preset) who step aside from cars. Settings toggle **City life** |
| Garage | CC0 workshop equipment (welding cart, generator, toolboxes, crates, boxes, drums) and a steel bench; the `autoshop_01` panorama for paint reflections; the floor mirror much weaker under a near-opaque polished slab; a wall washer behind the car |
| Phones | Lobby panels keep their height and the page scrolls; three-column garage in landscape and a taller car list in portrait; the race HUD moves to the top row when touch controls are shown |
| Finish banner | Text no longer mirrored when seen from behind |

### Performance

`npx tsx scripts/perf.ts`, Apple M1 Pro, Chromium, 1600 × 900, dynamic resolution off, light
traffic and pedestrians on. Raw data: [perf.json](perf.json).

| Preset | Scene | Average fps | Frames over 20 ms | 1% low | Worst frame | Draw calls | Triangles |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Low | day / night / rain | 60 / 60 / 60 | 0.6% / 0.3% / 0.3% | 53 / 51 / 51 | 31 / 60 / 20 ms | 336–344 | 0.55–0.59 M |
| Medium | day / night / rain | 60 / 60 / 60 | 0.3% / 0.3% / 0% | 52 / 53 / 53 | 29 / 60 / 19 ms | 577–626 | 3.6–3.7 M |
| High | day / night / rain | 60 / 60 / 60 | 0.3% / 0.3% / 0% | 53 / 52 / 53 | 31 / 60 / 19 ms | 644–705 | 4.0–4.1 M |
| Ultra | day / night / rain | 60 / 60 / 60 | 0.3% / 0.3% / 0% | 53 / 53 / 53 | 30 / 58 / 19 ms | 735–777 | 4.9–5.0 M |

The 20-player load test (`npm run loadtest`) with light traffic: server tick 1.6 ms average
(6.6 ms worst) of a 16.7 ms budget, 20 snapshots per second to every client, and **334 kbit/s per
client** down (305 kbit/s before traffic).

How it is held at 60 fps:

- **Car levels of detail.** Each body has a low-detail mesh with vertex colours, and far cars draw
  a single impostor mesh.
- **Instancing everywhere.** District kit pieces, street furniture, trees and pedestrians are
  instanced per material and culled by distance in chunks.
- **Pooled traffic cars.** Building a car view costs about 40 ms on the main thread. Traffic views
  are built ahead during the countdown (enough for the room's density) and reused with a repaint,
  so cars arriving mid-race never stall a frame. Before this, the 1% low with traffic was 22–24.
- **Compressed assets.** Meshopt geometry and WebP textures; the car bodies are 2.6–3.2 MB each.

### Limitations

- **Cars are free hand-built models, not studio assets.** The eleven bodies that were generated by
  image-to-3D are replaced by CC BY 4.0 models built by vinish.dev (`screenshots/cars/handbuilt-before-after.jpg`,
  generated on the left): clean panels and shut lines, real grilles, lamp units with lenses and
  reflectors that light at night (`lamps-night.jpg`), and full interiors for the cockpit camera.
  They are still a free library's work: materials are plain colours with few textures, badges
  and fine trim are simple, and the cars are picked by body type, so a few read differently from
  their catalogue names (the Taiga Ranger is a road SUV, the Rosso Classico a sixties coupe of
  another shape). Bought rims are other cars' stock rims, so there are ten designs in all
  (two per option). Painted rims are one flat colour over the whole rim, so a two-tone rim
  (black spokes, polished lip) becomes one colour; bolts and cap stay bare metal. A smooth
  windscreen at night mirrors the moon as a small glint; its brightness is capped so it does not
  bloom.
- **No screen-space or planar reflections** outside the garage. Wet roads and paint reflect the
  HDR environment, not nearby buildings, lights or cars.
- **Traffic is simple.** Cars drive straight through junctions (no turns), give way by slot order
  rather than by rules, and do not use traffic lights. They spawn and despawn out of sight.
- **Pedestrians are stylised** low-poly figures and purely decorative: they never cross roads and
  step aside from cars, but a car that reaches one anyway passes through.
- **One stall per night race.** Night scenes still show one frame of about 60 ms during the
  benchmark window (a first-use upload); averages and 1% lows are unaffected.
- **Only the reference district is kit-built.** The rest of the city still uses the shader
  buildings, which are flatter up close.
- **Measured on one machine**, in headless Chromium on an Apple M1 Pro. High-density displays rely
  on dynamic resolution, which is on by default.

## First upgrade: review of the starting point

The first build was complete as a game but read as a prototype. In order of how much each hurt:

1. **Cars** were an extruded side profile with a box greenhouse: no wheel arches, no curvature
   across the body, lights and plates floating on flat faces.
2. **Buildings** were plain boxes with a repeating window grid and nothing at street level.
3. **Lighting** was flat: navy shadows, washed-out paint, nothing for glass or clearcoat to
   reflect, and a night that was mostly black.
4. **Ground** was a single tiling canvas texture per surface, with no wear and no wet state.
5. **Trees and props** were cones and spheres.
6. **Garage** was a bare turntable in a studio environment.
7. **HUD and menus** worked but had a generic cyan "dashboard" look.
8. **Audio** was one engine recipe for every car, with no weather, no space and centred impacts.

## First upgrade: what changed

| Area | Before | After |
| --- | --- | --- |
| Car bodies | Extruded profile | Lofted from cross-sections per body style, with wheel-arch cut-outs, fender bulges, raked glass, rounded plan-view corners; lamps, grille and shut lines projected onto the surface; interior, brakes, arch liners, mirrors, wipers. Collision shape unchanged |
| Car motion | Wheel spin, steering, suspension | Adds body roll and pitch from acceleration, contact shadow, rear-wheel spray in rain, paint that dulls with damage |
| Paint and glass | Flat standard material | Clearcoat paint per finish, tinted glass with interior visible, chrome, reflections of a real skyline |
| Buildings | Box + window grid | Facade shader with eight wall types, windows fitted to each wall, frames, sills, blinds, storefronts with signs, plinths, parapets, weathering; instanced cornices, canopies, awnings, balconies, rooftop plant, masts, tiled gable roofs on houses |
| Ground | Tiling canvas | World-space shader: aggregate, repair panels, oil, manhole covers, grass variation; wet roads and puddles in rain |
| Vegetation | Cones and spheres | Limbed trees with leaf-textured crowns that sway, tiered pines, palms |
| Sky and light | One look per time | Morning, day, sunset, night × clear, cloudy, rain, fog, each with its own sun, fill, fog, exposure and grade; lightning in rain; brighter, readable night |
| Post | AO, bloom, SMAA | Adds a grade pass (saturation, contrast, vignette); AO no longer outlines soft overlays |
| Garage | Turntable | Tuning workshop with mirror-polished floor, lift, tool chests, tyre racks, overhead battens, preset camera views |
| HUD and menus | Cyan dashboard | Revline identity: rev-limiter red on graphite, angular controls, tachometer dial with redline and shift light |
| Camera | Fixed feel | Corner lead, and sliders for distance, follow speed, shake and speed zoom |
| Audio | One engine recipe | Engine character per layout, body type and fitted parts; rev limiter, overrun pops, turbo flutter, gear whine; rain, wet-road hiss, thunder, tunnel reverb, distant city; impacts placed in 3D; mute switch |
| Assets | Procedural only | Procedural plus an optional, costed generator for textures and sounds ([ASSETS.md](ASSETS.md#generated-assets)) |

Multiplayer, rooms, the garage economy and its server validation, race rules, physics and the
ngrok flow were not changed. The one protocol addition is `weather` in the race settings, so
every player sees the same sky. Weather does not affect handling.

## First upgrade: performance

Measured with `npx tsx scripts/perf.ts`: a real race, driving through downtown, every frame timed
against a 60 Hz display for six seconds per scene. Apple M1 Pro, Chromium, 1600 × 900, dynamic
resolution **off** so the preset itself is measured. Raw data: [perf.json](perf.json).

| Preset | Scene | Average fps | Frames over 20 ms | 1% low | Draw calls | Triangles |
| --- | --- | --- | --- | --- | --- | --- |
| Low | day / night / rain | 60 / 60 / 60 | 0% / 0% / 0.3% | 56 / 57 / 56 | 302 | 0.39 M |
| Medium | day / night / rain | 60 / 60 / 60 | 0% / 0% / 0% | 55 / 56 / 55 | 461 | 0.87 M |
| High | day / night / rain | 60 / 60 / 60 | 0% / 0% / 0% | 55 / 55 / 56 | 519 | 1.11 M |
| Ultra | day / night / rain | 60 / 57 / 55 | 0% / 13.9% / 17.7% | 56 / 43 / 42 | 564 | 1.89 M |

Against the first build on the same High view (downtown, day, chase camera): draw calls went from
644 to 514 and triangles from 2.57 M to 1.11 M, while every surface gained detail.

How the budget was held:

- **One draw per building.** All facade detail is in the shader; trim is instanced.
- **Chunked culling.** Props and trim are instanced per 360 m cell and hidden by distance, which
  took the scene from 4.1 M triangles (first pass of the new city) to 1.1 M.
- **Decimated distant cars.** Parked and far cars use a nine-point ring version of the same loft.
- **Ambient occlusion from the frame's depth buffer.** The stock pass re-draws the whole scene for
  depth and normals. Reading the depth already rendered, at half resolution, cut High from about
  14.2 ms to 10.2 ms of GPU work per frame and halved the draw calls. Before this change the same
  benchmark gave **45 fps on High and 34 fps on Ultra**.
- **Dynamic resolution** as a safety net on slower GPUs and high-density displays.

Server cost is unchanged: the 20-player load test still runs the simulation in 0.35 ms per tick
with 20 snapshots per second to every client.

## First upgrade: limitations (superseded by the photorealism pass above)

- **Cars are procedural.** They read as a sedan, a muscle car, a sports car and an SUV with
  correct proportions, but they are not hand-modelled production cars: surfacing is simple around
  the nose and tail, and there is no damage deformation (damage shows as dulled paint, smoke and
  sparks).
- **No generated assets are installed.** The generator is built and its runtime path is tested
  with local stand-in files, but no paid generation has been run. Roads, walls and sounds are
  the procedural versions.
- **Ultra** drops below 60 fps at night and in rain on an M1 Pro at 1600 × 900 unless dynamic
  resolution is on (it is by default).
- **High-density displays** render 1.5 to 4 times the pixels of the benchmark. Dynamic resolution
  covers this; the table above does not.
- **Weather is cosmetic** and identical for everyone in the room. There is no wet-grip model.
- **City life is light.** There is no moving traffic or pedestrians; life comes from parked cars,
  signals, lit windows, signs, swaying trees and distant sound.
- **Reflections** are from one captured environment per time of day, not screen-space or
  ray-traced. Only the garage floor is a true mirror.
- **Measured on one machine.** Frame rates are from one Apple silicon laptop in headless Chromium.
