# Cave

1v1 real-time strategy inside a cave, in the spirit of StarCraft 2. Each player starts in a corner chamber with a hall and six miners, mines ore and crystal, digs tunnels through the rock, builds a base and an army, researches upgrades at a forge (army) and an assayer (economy), and wins by destroying every enemy building. Hotkeys follow SC2's grid layout by key position; there's a generated ambient soundtrack and a fullscreen button. Spectators can watch with full vision or through one player's eyes, and the host can add a practice bot (or two, to watch them play). See [PLAN.md](PLAN.md). Live at https://cave.nexus.siever.ing.

## Develop

```sh
npm install
npm run dev        # game server on :2571 + Vite client on :5177
npm test           # simulation tests
npm run typecheck
npm run build      # dist/client (static) + dist/server.js
npm start          # serves the built client and the game server on $PORT (default 2571)
npm run e2e        # Playwright against BASE_URL (default http://localhost:2571, start the server first)
npx tsx scripts/bots.ts 10 25        # bot vs bot matches; prints winner, length and slowest tick
npx tsx scripts/mirror-check.ts 1085 # how long a bot match stays an exact mirror image (fairness)
npx tsx scripts/econ-check.ts        # mirrored economies: both sides should mine the same
npx tsx scripts/mid-fight.ts         # mirrored armies clash on real maps: wins should split evenly
npx tsx scripts/ascii.ts 7           # prints a generated map as text
```

Open `/?lag=200` on a development server to create a room that delays every command by 200 ms, to feel the game as if the server were far away. Production ignores it.

## Layout

- `src/shared/defs.ts` – units, buildings, upgrades, resources and other balance numbers.
- `src/shared/map.ts` – symmetric map generation, line of sight, A* pathfinding.
- `src/shared/sim.ts` – the authoritative simulation: orders, movement and collisions, mining, digging, building, production, combat.
- `src/shared/bot.ts` – the practice bot; it only issues commands, like a player.
- `src/shared/state.ts` – Colyseus schema synced to clients.
- `src/server/CaveRoom.ts` – room codes, lobby, bots, spectators, rejoin; runs the sim at 20 ticks/s and sends a patch every tick.
- `src/client/world.ts` – the client's view: interpolation, own-unit prediction, fog of war, unconfirmed commands.
- `src/client/render.ts` – PixiJS terrain, units, buildings and effects.
- `src/client/main.ts` – lobby, input (selection, smart commands, grid hotkeys, control groups), HUD and minimap.
- `src/client/audio.ts` – synthesized sound effects and the generated soundtrack.

## Deploy

Pushing to `master` runs Cave CI; on success Cave Deploy builds a release, activates it on nexus with
`/etc/nexus/nexus-deploy cave`, and runs the end-to-end test against https://cave.nexus.siever.ing.
The systemd service (port 8814), Caddy host and deploy script live in the `nexus` repository (`server-config/games.nix`).
