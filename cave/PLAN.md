# Cave — plan

## Goal

A browser-based 1v1 real-time strategy game set inside a cave, for Thomas and friends, hosted on `nexus` at `cave.nexus.siever.ing`. Asked for on 2026-12-06: grid-based, 2D top-down, symmetric map, rock you break to carve out from your starting base, workers, two resources, a few buildings, box select, StarCraft 2 best practices, and above all a lag-free feel (optimistic UI, responsive units). Spectator mode like the other games.

## Decisions

- **Platform:** web, desktop, mouse + keyboard.
- **Mode:** 1v1 via room code; extra visitors spectate; the host can fill empty seats with practice bots (two bots make a match to watch).
- **Spectators:** see everything by default, or exactly what one player sees (buttons or 0/1/2); an observer bar shows both players' resources, supply, miners and army.
- **Tech:** same stack as the other games: TypeScript, authoritative Colyseus server, PixiJS client, Vite, shared simulation, Vitest + Playwright.
- **Feel:** commands are applied the moment they reach the server and every tick is sent out (20/s). The client never waits for the server to react: own units start along a locally computed path at once, and costs, queues, building sites, dig marks and rally points show immediately. Each confirmation (`ack`) retires the matching prediction, and positions blend so nothing snaps.
- **Fog of war:** computed on the client with line of sight; rock blocks sight. Enemy buildings stay as remembered ghosts.
- **Research:** asked for on 2026-12-06: two research buildings, one for units (forge) and one for the economy (assayer).
- **Hotkeys:** grid layout like SC2's grid preset, by physical key position, so the top-left button is always the key at Q's place (Q W E R T / A S D F G / Z X C V B on QWERTY; Y bottom left on QWERTZ). Labels follow the keyboard layout where the browser reports it.
- **Presentation:** fullscreen button; a generated, chill ambient soundtrack (pads, sparse plucks, drips, cave reverb) with its own toggle next to the sound-effects toggle.
- **Repo & deploy:** `cave/` in this repo; `cave-ci.yml` and `cave-deploy.yml`; `/etc/nexus/nexus-deploy cave`; systemd service on port 8814 and Caddy host in `server-config/games.nix` of the nexus repo.

## StarCraft 2 conventions followed

Grid hotkeys; box select (units win over buildings), Shift to add or toggle, Ctrl-click or double-click for all of a type on screen; smart right-click (move, attack, mine, return cargo, dig, resume construction, rally); A-move, stop, hold position; Shift-queued orders with waypoints shown while Shift is held; control groups (Ctrl+n set, Shift+n add, n select, double tap jumps); F1 idle miner, F2 army, Backspace cycles halls, Space jumps to the last alert; command card in a grid with hotkeys and a build sub-menu (B); production queues of 5, cancelled by clicking a slot or Esc; several buildings selected share production (shortest queue first); rally points, rallied onto ore for new miners; miners spread over the ore line and pass through each other while mining; moving units push idle friends aside; clumped groups keep their shape when moved; minimap with camera box, click to jump and right-click to move; under-attack alerts with minimap pings; supply blocks; 75% refund for cancelled construction; green and red order markers and instant acknowledgement sounds.

## Rules (v1)

Numbers are tuning, not promises; they live in `src/shared/defs.ts`.

- **Map:** 72 × 48 cells, generated from a random seed and identical after turning it 180°. Floor, soft dirt (dug in under 2 s by one miner), hard rock (5 s), unbreakable bedrock, ore and crystal. Each player starts in a corner chamber with ore and crystal; a pocket base with more of both lies behind a few cells of dirt, and a crystal pocket sits in the middle. Small open caves and lone ore veins are scattered around.
- **Resources:** ore (5 per trip) pays for everything; crystal (4 per trip, slower) pays for slingers, golems, the workshop and towers.
- **Start:** a hall, six miners, 100 ore.
- **Units:** miner (50 ore; mines, digs, builds), grunt (50; melee), slinger (50 + 25 crystal; range 4.5), golem (125 + 100; heavy, double damage to buildings, digs fast). Supply: halls give 10, huts 8, up to 100.
- **Buildings:** hall (400; trains miners, drop-off), hut (100; supply), barracks (150; grunts and slingers), workshop (150 + 100, needs a barracks; golems), tower (100 + 50, needs a barracks; 1×1, 650 hp, 20 damage every 0.9 s within 6.5, can plug a tunnel; buffed on 2026-12-06 because it was too weak), forge (150, needs a barracks; army research), assayer (125; economy research). A miner builds it; the cost is paid when the order is given and refunded if the site is abandoned before it starts.
- **Research (forge):** Weapons 1 and 2 (+1 damage each for grunts, slingers, golems), Armor 1 and 2 (−1 damage per hit taken each, never below 1), Long slings (+1 slinger range), Stone hide (+100 golem hp, needs a workshop), Bolt throwers (towers +8 damage, +1 range).
- **Research (assayer):** Ore carts (6 ore per trip), Crystal sieves (5 crystal per trip), Steel picks (dig 60% faster), Miner boots (miners 20% faster).
- Research uses the production queue (up to 5, cancel refunds fully), uses no supply, and each upgrade is researched once per player; level 2 needs level 1 finished.
- **Digging:** mark rock (D + drag); miners and golems dig marked rock nearest first and spread over the face.
- **Combat:** idle and attack-moving units fight anything within range + 3; holding units only what's in range; units hit back when attacked; ranged units need line of sight. Damage in a tick lands at the same time for both players.
- **Win:** destroy every enemy building, or the other player gives up or stays away for 60 s.

## Out of scope (for now)

More unit types and abilities, teams, matchmaking, accounts, replays, mobile.
