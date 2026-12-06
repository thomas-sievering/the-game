// Plays bot against bot without a server and prints how each match went.
// Usage: npx tsx scripts/bots.ts [matches] [max minutes]
import { createBot, botStep } from "../src/shared/bot";
import { TICK_RATE, createGame, step, supplyUsed } from "../src/shared/sim";

const matches = Number(process.argv[2] ?? 3);
const maxMinutes = Number(process.argv[3] ?? 20);
for (let m = 0; m < matches; m++) {
  const seed = 1000 + m * 17;
  const game = createGame(seed);
  const bots = [createBot(0), createBot(1)];
  const started = performance.now();
  let slowest = 0;
  while (game.winner === -1 && game.tick < maxMinutes * 60 * TICK_RATE) {
    const t = performance.now();
    for (const bot of bots) botStep(game, bot);
    step(game);
    slowest = Math.max(slowest, performance.now() - t);
    if (game.tick % (TICK_RATE * 120) === 0) {
      const line = [0, 1].map((s) => {
        const p = game.players[s];
        const b = [...game.buildings.values()]
          .filter((x) => x.owner === s)
          .map((x) => x.type[0])
          .join("");
        return `side ${s}: ore ${p.ore} crystal ${p.crystal} supply ${supplyUsed(game, s as 0 | 1)} mined ${p.mined} killed ${p.killed} [${b}]`;
      });
      console.log(`  ${game.tick / TICK_RATE / 60} min | ${line.join(" | ")}`);
    }
  }
  const minutes = (game.tick / TICK_RATE / 60).toFixed(1);
  console.log(
    `seed ${seed}: winner ${game.winner} after ${minutes} min, ${((performance.now() - started) / 1000).toFixed(1)} s real, slowest tick ${slowest.toFixed(1)} ms`,
  );
}
