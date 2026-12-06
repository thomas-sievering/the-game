# Agent instructions

- Read PLAN.md before changing gameplay; it records what the user asked for. The numbers under "Rules (v1)" are tuning.
- Every player action is a `command` in `src/shared/sim.ts` that returns an error string or `null`; the room only forwards messages to it. Keep validation in the sim so tests cover it. The bot uses the same commands.
- Keep the match fair: the map is the same after turning it 180°, and side 1 must get the mirror image of side 0's behaviour. Break ties with `sideRank`, search in mirrored order for side 1 (`findPath(..., flip)`), apply simultaneous effects (damage, collision pushes) after everyone has acted, and avoid anything keyed on unit ids or a plain top-left scan order. Check with `npx tsx scripts/mirror-check.ts <seed>` (a bot match should stay mirrored for well over a minute), `npx tsx scripts/econ-check.ts` and `npx tsx scripts/mid-fight.ts` (both should come out even). `scripts/bots.ts` still shows side 0 winning about two thirds of bot-vs-bot matches even though economy and fights test even; the cause is somewhere in the bot's own decisions and hasn't been found.
- Responsiveness matters most. The server applies commands as they arrive and patches every tick; the client predicts own units along the shared `planPath`, shows spending, queues, sites, dig marks and rallies before the server confirms, and drops each prediction once `PlayerState.ack` reaches its sequence number. A new command needs the same treatment in `src/client/main.ts`.
- Upgrade effects go through the helpers in `src/shared/sim.ts` (`damageOf`, `armorOf`, `rangeOf`, `carryOf`, ...), which the client also uses for tooltips, stats and prediction; don't read `UNITS[...]` directly where an upgrade could apply.
- Command card buttons have a grid `slot` (0–14), not a letter; the key is whatever sits at that position (`GRID_CODES` in `src/client/main.ts`). Keep slots stable so hotkeys don't move.
- Unit, building and resource numbers live in `src/shared/defs.ts`. After balance changes run `npx tsx scripts/bots.ts 10 25` and check matches still end in roughly 5–15 minutes.
- Verify UI changes with `npm run build`, `npm start`, and `npm run e2e`; look at the screenshots in `artifacts/e2e/`.
- The server defaults to port 2571 and Vite to 5177 so cave can run next to the other games.
- Deploy only by pushing to `master`; do not deploy manually over SSH.
