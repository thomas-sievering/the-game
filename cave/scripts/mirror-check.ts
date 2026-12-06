// Finds the first tick where a bot-vs-bot match stops being a mirror image.
import { botStep, createBot } from "../src/shared/bot";
import { H, TICK_RATE, W, createGame, step } from "../src/shared/sim";
const game = createGame(Number(process.argv[2] ?? 1085));
const bots = [createBot(0), createBot(1)];
const snap = (s: number) => {
  const p = game.players[s];
  const units = [...game.units.values()]
    .filter((u) => u.owner === s)
    .map((u) => (s === 0 ? [u.type, u.x, u.y] : [u.type, W - u.x, H - u.y]));

  return { ore: p.ore, crystal: p.crystal, n: units.length, units };
};
while (game.tick < 6 * 60 * TICK_RATE) {
  for (const b of bots) botStep(game, b);
  step(game);
  const a = snap(0);
  const b = snap(1);
  if (a.ore !== b.ore || a.n !== b.n || a.crystal !== b.crystal) {
    console.log("diverged at tick", game.tick, `(${(game.tick / TICK_RATE).toFixed(1)} s)`, {
      ore: [a.ore, b.ore],
      crystal: [a.crystal, b.crystal],
      n: [a.n, b.n],
    });
    break;
  }
  let worst = 0;
  for (let i = 0; i < a.units.length; i++)
    worst = Math.max(
      worst,
      Math.hypot((a.units[i][1] as number) - (b.units[i][1] as number), (a.units[i][2] as number) - (b.units[i][2] as number)),
    );
  if (worst > 0.5) {
    console.log("positions diverged at tick", game.tick, worst.toFixed(3));
    for (const s of [0, 1])
      for (const u of [...game.units.values()].filter((u) => u.owner === s))
        console.log(
          s,
          u.id,
          u.type,
          (s ? W - u.x : u.x).toFixed(2),
          (s ? H - u.y : u.y).toFixed(2),
          JSON.stringify(u.orders[0]),
          u.phase,
          u.carryAmount,
        );
    break;
  }
}
