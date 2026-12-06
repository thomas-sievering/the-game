// Both sides only mine and train miners; prints how much each side mined after six minutes.
import { CELL_COUNT, ORE, TICK_RATE, cellX, cellY, command, createGame, hallSpot, step } from "../src/shared/sim";
let lead = [0, 0];
for (let n = 0; n < 10; n++) {
  const game = createGame(2000 + n * 13);
  const halls = [0, 1].map((s) => [...game.buildings.values()].find((b) => b.owner === s)!);
  const nearestOre = (s: number) => {
    const h = hallSpot(s);
    let best = -1,
      bd = 1e9;
    for (let c = 0; c < CELL_COUNT; c++)
      if (game.cells[c] === ORE) {
        const d = Math.hypot(cellX(c) - h.x - 1, cellY(c) - h.y - 1);
        if (d < bd) [best, bd] = [c, d];
      }
    return best;
  };
  for (const s of [0, 1] as const) {
    const ore = nearestOre(s);
    command(game, s, { type: "rally", buildings: [halls[s].id], x: cellX(ore) + 0.5, y: cellY(ore) + 0.5, cell: ore });
    command(game, s, { type: "gather", units: [...game.units.values()].filter((u) => u.owner === s).map((u) => u.id), cell: ore });
  }
  for (let t = 0; t < 6 * 60 * TICK_RATE; t++) {
    if (t % TICK_RATE === 0)
      for (const s of [0, 1] as const)
        if (!halls[s].queue.length) command(game, s, { type: "train", buildings: [halls[s].id], unit: "worker" });
    step(game);
  }
  const m = game.players.map((p) => p.mined);
  if (m[0] !== m[1]) lead[m[0] > m[1] ? 0 : 1]++;
  console.log(2000 + n * 13, m.join(" vs "));
}
console.log("side 0 ahead", lead[0], "side 1 ahead", lead[1]);
