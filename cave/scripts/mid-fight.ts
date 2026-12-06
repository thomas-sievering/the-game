// Mirrored armies on real maps, both tunnels dug, attack-moving at each other's hall.
import { planTunnel } from "../src/shared/bot";
import { FLOOR, H, TICK_RATE, W, command, createGame, hallSpot, spawnUnit, step } from "../src/shared/sim";
const wins = [0, 0, 0];
for (let n = 0; n < 24; n++) {
  const game = createGame(3000 + n * 7);
  for (const s of [0, 1] as const) {
    const h = hallSpot(s),
      e = hallSpot(1 - s);
    for (const c of planTunnel(game, s, h.x + 1.5, h.y + 1.5, e.x + 1.5, e.y + 1.5))
      if (game.cells[c] !== FLOOR && game.cells[c] < 3) game.cells[c] = FLOOR;
  }
  for (const u of [...game.units.values()]) game.units.delete(u.id);
  const ids: number[][] = [[], []];
  const types = ["grunt", "slinger", "grunt", "slinger", "grunt", "golem"] as const;
  for (let i = 0; i < 12; i++) {
    const h = hallSpot(0);
    const x = h.x + 5.5 + (i % 4) * 0.8,
      y = h.y + 5.5 + Math.floor(i / 4) * 0.8;
    ids[0].push(spawnUnit(game, 0, types[i % 6], x, y).id);
    ids[1].push(spawnUnit(game, 1, types[i % 6], W - x, H - y).id);
  }
  for (const s of [0, 1] as const) {
    const e = hallSpot(1 - s);
    command(game, s, { type: "amove", units: ids[s], x: e.x + 1.5, y: e.y + 1.5 });
  }
  for (let t = 0; t < 120 * TICK_RATE && game.winner === -1; t++) step(game);
  const alive = [0, 1].map((s) => ids[s].filter((id) => game.units.has(id)).length);
  const hp = [0, 1].map((s) => [...game.buildings.values()].filter((b) => b.owner === s).reduce((a, b) => a + b.hp, 0));
  const w =
    game.winner !== -1
      ? game.winner
      : alive[0] !== alive[1]
        ? alive[0] > alive[1]
          ? 0
          : 1
        : hp[0] !== hp[1]
          ? hp[0] > hp[1]
            ? 0
            : 1
          : 2;
  wins[w > 1 ? 2 : w]++;
}
console.log("mid fights: side0", wins[0], "side1", wins[1], "even", wins[2]);
