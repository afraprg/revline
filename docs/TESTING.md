# Testing

| Suite | Command | What it covers | Time |
| --- | --- | --- | --- |
| Unit | `npm test` (`tests/unit`) | physics, garage economy, protocol codecs, security helpers, checkpoints, ranking, routes, bots | about 2 s |
| Integration | `npm test` (`tests/integration`) | real server and **20 real WebSocket clients** through the whole room and race lifecycle | about 50 s |
| End-to-end and visual | `npm run test:e2e` | two Chromium players through menu, join link, garage, ready, race and end race, with screenshot analysis | about 2.5 min |
| Load | `npm run loadtest` | 20 bots, latency and jitter, mid-race disconnects, full race, measurements | about 2 min |
| Types | `npm run typecheck` | the whole repository under `strict` TypeScript | about 5 s |
| Frame rate | `npx tsx scripts/perf.ts` (dev server running) | every graphics preset in three scenes, measured per frame | about 4 min |
| Screenshots | `npm run shots -- --label <name>` (dev server running) | 18 fixed views for before/after review, with draw calls and triangles | about 5 min |
| Audio graph | `npx tsx scripts/audio-check.ts` (dev server running) | builds every engine type and environment sound in a real page, reports levels and runtime errors | about 30 s |

Before the first e2e run, install the browser once with `npx playwright install chromium`.

## Unit tests (`tests/unit`)

- **Physics** (`physics.test.ts`):
  - Identical inputs produce bit-identical states over 900 ticks, which prediction depends on.
  - Cars accelerate and brake.
  - Reverse engages and is speed-limited.
  - Upgrades move the measured stats the right way (engine and turbo make it quicker; racing
    tyres add cornering grip).
  - All 12 cars reach 100 km/h in 3–12 s.
  - One physics step is cheap enough for 20 cars at 60 Hz.
- **Garage** (`garage.test.ts`):
  - Every car is free.
  - Purchases are charged and refunded exactly.
  - Purchases over €10,000 are refused.
  - Unknown, duplicate and incompatible items are refused, as are injection-shaped colours and
    plates.
  - Applying an action never mutates its input.
- **Race** (`race.test.ts`):
  - Gates count only when crossed forwards and inside their width.
  - Out-of-order gates (shortcuts) are ignored.
  - Laps count and the race finishes.
  - Ranking puts finishers first, then distance, then DNF.
  - Wrong-way detection works.
  - The world is deterministic.
  - **No route has a step or cliff** (largest grade under 20%).
  - A bot completes Downtown, Drag and Coastline from the grid.
- **Protocol and security** (`protocol.test.ts`):
  - Input and snapshot binary formats round-trip.
  - Malformed or oversized packets are rejected.
  - Ids and tokens are unguessable and validated.
  - Names are sanitised.
  - The token-bucket rate limit works.
  - The WebSocket origin policy accepts localhost and the public URL, and rejects other sites.

## Integration (`tests/integration/multiplayer.test.ts`)

An in-process server on a random port, with headless clients (`tests/support/bot.ts`) that speak
the real protocol over real sockets, some with simulated latency and jitter:

1. `/healthz` responds and security headers are present.
2. The host creates a room and gets an unguessable invite.
3. **19 more players join (20 total), and the 21st is refused (`full`).**
4. A duplicate name is refused, and so is an unknown invite.
5. Non-hosts cannot change settings, start or kick. The host kicks a player, and the player gets a
   `kicked` event.
6. Garage purchases are validated on the server. An over-budget purchase gets `budget`, a smuggled
   `balance` field is ignored, and an unknown action gets `bad-action`.
7. A full drag race with 18 cars:
   - The room locks: a latecomer gets `locked` and garage changes get `locked`.
   - A player **drops mid-race and resumes the same seat with their token**, while a forged token
     gets `bad-session`.
   - Snapshots arrive at about 20 Hz.
   - Results are complete and ordered.
   - Restart and back-to-lobby work.
   - The server tick stays under 16 ms.
8. A busy port is reported as `EADDRINUSE`, not a crash.
9. Malformed traffic (bad JSON, wrong types, broken binary) is answered with errors, and the server
   stays healthy.

## End-to-end and visual (`tests/e2e/race.spec.ts`)

Playwright builds the production bundle, serves it on port 8099 and drives **two separate browser
contexts** (host and guest) with Chromium's software WebGL (SwiftShader) at 960 × 540 on the Low
preset:

1. The main menu renders the 3D city. The screenshot is checked for a luminance spread above 12
   and more than 80 distinct colours, which catches black or blank canvases.
2. The host creates a room and reads the invitation link. The guest opens it and joins, and the
   host sees two drivers.
3. The guest buys ECU tuning; the server-validated budget shows €9,200 and the item shows "Remove".
4. Both ready up and the host starts. Both see the HUD and a 2-driver standings list.
5. After the countdown the host holds W and the speedometer must pass 20 km/h. The race view
   screenshot is checked again.
6. The host ends the race from the pause menu, and both players return to the lobby.
7. Neither page logs a console error (GPU driver warnings excepted).
8. An invalid invite shows a friendly "does not exist" message.

Screenshots (`01-menu.png` … `05-race-guest.png`) are saved in `test-results/` for manual review.

## Load test (`scripts/loadtest.ts`)

```bash
npm run loadtest -- --bots 20 --latency 40 --jitter 15 --drops 3 --route downtown --laps 1
```

Point it at a running server with `--url ws://host:port/ws`, including through ngrok with
`wss://…/ws`. `--traffic off|light|normal` and `--wear off|on|one-stop` set the room's traffic
and tyre wear & fuel. With `--wear one-stop --laps 2` the bots plan and make their pit stops over
the network; the summary counts them. A run with 6 bots, 80 ms round trips, Downtown and no
traffic: 6 stops by 6 cars, 6.0 s average, 6 of 6 finished.

Latest run, Apple-silicon laptop, in-process server:

```
players            20 (latency 40±15 ms, 3 reconnects)
race               downtown, 1 lap(s), 127 s
finished           20/20 (0 DNF)
snapshots/s/client 20.5 (min 20.1)
downstream/client  305.5 kbit/s
rtt (bots)         84 ms avg
server tick        0.39 ms avg, 1.84 ms max (budget 16.7 ms)
errors             none
```

## Duel bench (`scripts/duel.ts`)

Two bots race in a real server room (collisions on, no traffic). The leader starts ahead and the
chaser is held for a set delay. Per run it prints the winner and the gap; at the end, the lead
changes, contacts (footprint overlaps) and the time from catching (within 15 m) to passing.

```bash
npx tsx scripts/duel.ts --route downtown --laps 1 --chasecar strada-veloce --delay 0.2,0.4,0.6
```

- `--defend` turns on last-lap defending (off by default for bots).
- `--blind` hides the cars from each other, as bots raced before racecraft.
- `--car` sets the leader's car.
- `--aggr` sets the chaser's autopilot aggression.
- `--trace` prints both bots' state twice a second.
- `--contacts` prints each contact.
- `TRACE_FROM=<s>` prints both cars' road positions every 0.1 s for 3 s from that point.

## Manual checks done during development

These were done in the desktop app's browser pane at 1280 × 800 and 960 × 540:

- Menu, room creation, invite URL rewrite, lobby and garage (all three tabs).
- Reload keeps the seat.
- Test drive, and a solo race through countdown, GO, checkpoints and lap counter.
- Cinematic and chase cameras.
- Debug overlay: 0 prediction corrections and about 95 fps on High.

The frame-rate, screenshot and audio scripts each create a room. The server allows 15 rooms per
address per hour, so restart the dev server if a script reports "Join a room first".

## Bugs these tests caught

- **Black roads:** road and sidewalk ribbons were wound facing down and got back-face culled.
  Found visually.
- **Ramp launch:** Serpent Pass met the ring highway 7.5 m higher, which made a ramp that launched
  cars. Found by the bot; fixed with the junction-height pass and guarded by the route-grade test.
- **Reverse on lag:** a client that couldn't send inputs fast enough (slow software rendering) had
  its car held with the foot brake. That engaged reverse and drove it backwards. Found in an e2e
  screenshot. The server now holds starved cars with the handbrake, and the client catches up on
  missed input ticks.
- **Racing tyres looked worse:** they scored lower on the garage cornering stat because the stat
  measured a sliding car at full lock. Found by a unit test; the stat now measures usable grip.
- **Resume loop:** the client re-sent `resume` after every session message, which tripped the rate
  limit ("Slow down a little") and caused prediction corrections. Found with server-side logging.
- **Double-counted lap:** the HUD showed "Lap 2/3" on the grid.
- **Bots reversing at the start:** the bots' stuck timer ran through the countdown, while the car
  is held. Every bot in a server room reversed for 2.2 s at the green light. Found by the duel
  bench.
- **Garage overlap:** below 1100 px wide, the garage stage overlapped the tabs.
