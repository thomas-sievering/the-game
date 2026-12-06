import { describe, expect, it } from "vitest";
import {
  BUILDINGS,
  CELL_COUNT,
  CRYSTAL,
  DIRT,
  FLOOR,
  type Game,
  ORE,
  type Side,
  TICK_RATE,
  UNITS,
  type Unit,
  W,
  buildTicks,
  cellAt,
  cellX,
  cellY,
  command,
  createGame,
  findPath,
  forfeit,
  hallSpot,
  mirrorCell,
  placementError,
  spawnUnit,
  step,
  supplyMax,
  supplyUsed,
  walkable,
} from "../src/shared/sim";

const run = (game: Game, seconds: number) => {
  for (let n = 0; n < seconds * TICK_RATE; n++) step(game);
};
const workers = (game: Game, side: Side) => [...game.units.values()].filter((u) => u.owner === side && u.type === "worker");
const ids = (units: Unit[]) => units.map((u) => u.id);
const hall = (game: Game, side: Side) => [...game.buildings.values()].find((b) => b.owner === side && b.type === "hall")!;
const sides = (c: number) => [c - 1, c + 1, c - W, c + W].filter((n) => n >= 0 && n < CELL_COUNT);

/** The cell of a kind nearest a side's hall. */
function nearestCell(game: Game, side: Side, kind: number) {
  const h = hallSpot(side);
  let best = -1;
  let bestD = Infinity;
  for (let c = 0; c < CELL_COUNT; c++) {
    if (game.cells[c] !== kind) continue;
    const d = Math.hypot(cellX(c) - h.x - 1, cellY(c) - h.y - 1);
    if (d < bestD) [best, bestD] = [c, d];
  }
  return best;
}

/** A free 3×3 spot near the hall, towards the middle of the map. */
function freeSpot(game: Game, side: Side) {
  const h = hallSpot(side);
  const dir = side === 0 ? 1 : -1;
  for (let r = 4; r < 12; r++) {
    for (let k = -r; k <= r; k++) {
      for (const [x, y] of [
        [h.x + dir * r, h.y + k],
        [h.x + k, h.y + dir * r],
      ]) {
        if (!placementError(game, "barracks", x, y)) return { x, y };
      }
    }
  }
  throw new Error("no spot");
}

/** Opens a big floor area between the halls so armies can meet. */
function openMiddle(game: Game) {
  for (let y = 14; y <= 34; y++) for (let x = 12; x <= 58; x++) game.cells[cellAt(x, y)] = FLOOR;
}

describe("map", () => {
  it("is the same for both players after turning it around", () => {
    const game = createGame(42);
    for (let c = 0; c < CELL_COUNT; c++) {
      expect(game.cells[c]).toBe(game.cells[mirrorCell(c)]);
      expect(game.amount[c]).toBe(game.amount[mirrorCell(c)]);
    }
  });

  it("gives each base ore and crystal its miners can reach", () => {
    for (const seed of [1, 2, 3, 99, 1234]) {
      const game = createGame(seed);
      for (const side of [0, 1] as Side[]) {
        const h = hallSpot(side);
        const reachable = new Set<number>();
        const queue = [cellAt(h.x + 1, side === 0 ? h.y + 4 : h.y - 2)];
        while (queue.length) {
          const c = queue.pop()!;
          if (reachable.has(c) || !walkable(game, c)) continue;
          reachable.add(c);
          queue.push(...sides(c));
        }
        let ore = 0;
        let crystal = 0;
        for (let c = 0; c < CELL_COUNT; c++) {
          if (game.cells[c] !== ORE && game.cells[c] !== CRYSTAL) continue;
          if (!sides(c).some((n) => reachable.has(n))) continue;
          if (game.cells[c] === ORE) ore++;
          else crystal++;
        }
        expect(ore, `seed ${seed} side ${side}`).toBeGreaterThanOrEqual(7);
        expect(crystal, `seed ${seed} side ${side}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe("economy", () => {
  it("starts with a hall, six miners and 10 supply", () => {
    const game = createGame(1);
    for (const side of [0, 1] as Side[]) {
      expect(workers(game, side)).toHaveLength(6);
      expect(supplyUsed(game, side)).toBe(6);
      expect(supplyMax(game, side)).toBe(10);
    }
  });

  it("mines ore and brings it back to the hall", () => {
    const game = createGame(1);
    const ore = nearestCell(game, 0, ORE);
    expect(command(game, 0, { type: "gather", units: ids(workers(game, 0)), cell: ore })).toBeNull();
    run(game, 30);
    expect(game.players[0].ore).toBeGreaterThan(100 + 100);
    expect(game.players[1].ore).toBe(100);
  });

  it("spreads miners over the ore line instead of crowding one cell (saturation)", () => {
    const game = createGame(1);
    const ore = nearestCell(game, 0, ORE);
    command(game, 0, { type: "gather", units: ids(workers(game, 0)), cell: ore });
    run(game, 20);
    let touched = 0;
    for (let c = 0; c < CELL_COUNT; c++) if (game.cells[c] === ORE && game.amount[c] < 500 && game.amount[c] > 150) touched++;
    expect(touched).toBeGreaterThanOrEqual(1);
  });

  it("mines crystal too", () => {
    const game = createGame(1);
    const crystal = nearestCell(game, 0, CRYSTAL);
    command(game, 0, { type: "gather", units: ids(workers(game, 0).slice(0, 3)), cell: crystal });
    run(game, 30);
    expect(game.players[0].crystal).toBeGreaterThan(20);
  });

  it("trains a miner, spends ore and rallies it to mine", () => {
    const game = createGame(1);
    const h = hall(game, 0);
    const ore = nearestCell(game, 0, ORE);
    expect(command(game, 0, { type: "rally", buildings: [h.id], x: cellX(ore) + 0.5, y: cellY(ore) + 0.5, cell: ore })).toBeNull();
    expect(command(game, 0, { type: "train", buildings: [h.id], unit: "worker" })).toBeNull();
    expect(game.players[0].ore).toBe(50);
    expect(command(game, 0, { type: "train", buildings: [h.id], unit: "worker" })).toBeNull();
    expect(command(game, 0, { type: "train", buildings: [h.id], unit: "worker" })).toBe("Not enough ore");
    run(game, UNITS.worker.seconds + 1);
    expect(workers(game, 0)).toHaveLength(7);
    expect(workers(game, 0).some((u) => u.orders[0]?.k === "gather")).toBe(true);
  });

  it("cancelling a queued unit refunds it", () => {
    const game = createGame(1);
    const h = hall(game, 0);
    command(game, 0, { type: "train", buildings: [h.id], unit: "worker" });
    command(game, 0, { type: "cancel", buildings: [h.id] });
    expect(game.players[0].ore).toBe(100);
    expect(h.queue).toHaveLength(0);
  });

  it("waits for supply before training", () => {
    const game = createGame(1);
    const h = hall(game, 0);
    game.players[0].ore = 1000;
    for (let n = 0; n < 5; n++) command(game, 0, { type: "train", buildings: [h.id], unit: "worker" });
    run(game, UNITS.worker.seconds * 5 + 2);
    expect(workers(game, 0)).toHaveLength(10);
    expect(h.queue).toHaveLength(1);
    expect(h.blocked).toBe(true);
    expect(game.events.some((e) => e.k === "error" && e.owner === 0)).toBe(true);
  });
});

describe("digging", () => {
  it("a miner digs a rock cell into floor", () => {
    const game = createGame(1);
    const w = workers(game, 0)[0];
    let target = -1;
    for (let c = 0; c < CELL_COUNT && target < 0; c++) {
      if (game.cells[c] !== DIRT) continue;
      if (sides(c).some((n) => walkable(game, n)) && Math.hypot(cellX(c) - 12, cellY(c) - 12) < 10) target = c;
    }
    expect(target).toBeGreaterThan(0);
    expect(command(game, 0, { type: "dig", units: [w.id], cell: target })).toBeNull();
    expect(game.players[0].marks.has(target)).toBe(true);
    run(game, 10);
    expect(game.cells[target]).toBe(FLOOR);
    expect(game.players[0].marks.has(target)).toBe(false);
    expect(game.events.some((e) => e.k === "dug" && e.cell === target)).toBe(true);
  });

  it("miners work through an area of marks and open a tunnel", () => {
    const game = createGame(1);
    const h = hallSpot(0);
    const y = h.y + 1;
    let x = h.x + 3;
    while (walkable(game, cellAt(x, y)) || game.blocked[cellAt(x, y)]) x++;
    const crew = workers(game, 0).slice(0, 4);
    expect(command(game, 0, { type: "mark", units: ids(crew), x, y: y - 1, x2: x + 5, y2: y + 1 })).toBeNull();
    run(game, 120);
    for (let cx = x; cx <= x + 5; cx++) expect(game.cells[cellAt(cx, y)], `cell ${cx},${y}`).toBe(FLOOR);
  });

  it("refuses to dig bedrock", () => {
    const game = createGame(1);
    const w = workers(game, 0)[0];
    expect(command(game, 0, { type: "dig", units: [w.id], cell: 0 })).toBe("Can't dig there");
  });
});

describe("building", () => {
  it("a miner walks over and builds a barracks; the cost is paid up front", () => {
    const game = createGame(1);
    game.players[0].ore = 400;
    const spot = freeSpot(game, 0);
    const w = workers(game, 0)[0];
    expect(command(game, 0, { type: "build", units: [w.id], building: "barracks", x: spot.x, y: spot.y })).toBeNull();
    expect(game.players[0].ore).toBe(250);
    run(game, BUILDINGS.barracks.seconds + 8);
    const barracks = [...game.buildings.values()].find((b) => b.type === "barracks")!;
    expect(barracks.complete).toBe(true);
    expect(barracks.hp).toBe(BUILDINGS.barracks.hp);
    expect(game.blocked[cellAt(spot.x, spot.y)]).toBe(barracks.id);
  });

  it("refunds a site whose miner is sent elsewhere before it starts", () => {
    const game = createGame(1);
    game.players[0].ore = 400;
    const spot = freeSpot(game, 0);
    const w = workers(game, 0)[0];
    command(game, 0, { type: "build", units: [w.id], building: "barracks", x: spot.x, y: spot.y });
    command(game, 0, { type: "stop", units: [w.id] });
    step(game);
    expect(game.players[0].ore).toBe(400);
    expect([...game.buildings.values()].some((b) => b.type === "barracks")).toBe(false);
  });

  it("needs a barracks before a workshop, and can't build on rock", () => {
    const game = createGame(1);
    game.players[0].ore = 1000;
    game.players[0].crystal = 1000;
    const w = workers(game, 0)[0];
    const spot = freeSpot(game, 0);
    expect(command(game, 0, { type: "build", units: [w.id], building: "workshop", x: spot.x, y: spot.y })).toBe("Needs a barracks");
    expect(command(game, 0, { type: "build", units: [w.id], building: "hut", x: 1, y: 1 })).toBe("Clear the rock first");
  });

  it("cancelling a building under construction refunds 75%", () => {
    const game = createGame(1);
    game.players[0].ore = 250;
    const spot = freeSpot(game, 0);
    command(game, 0, { type: "build", units: [workers(game, 0)[0].id], building: "barracks", x: spot.x, y: spot.y });
    run(game, 8);
    const b = [...game.buildings.values()].find((b) => b.type === "barracks")!;
    expect(b.started).toBe(true);
    command(game, 0, { type: "cancel", buildings: [b.id] });
    expect(game.players[0].ore).toBe(100 + Math.floor(150 * 0.75));
    expect(game.buildings.has(b.id)).toBe(false);
  });

  it("pushes units out of the way when construction starts", () => {
    const game = createGame(1);
    game.players[0].ore = 400;
    const spot = freeSpot(game, 0);
    const [builder, bystander] = workers(game, 0);
    bystander.x = spot.x + 1.5;
    bystander.y = spot.y + 1.5;
    command(game, 0, { type: "build", units: [builder.id], building: "barracks", x: spot.x, y: spot.y });
    run(game, 10);
    expect(game.blocked[cellAt(Math.floor(bystander.x), Math.floor(bystander.y))]).toBe(0);
  });

  it("build time matches the definition", () => {
    expect(buildTicks("hut")).toBe(BUILDINGS.hut.seconds * TICK_RATE);
  });
});

describe("combat", () => {
  it("attack-moving grunts kill enemy units on the way", () => {
    const game = createGame(1);
    openMiddle(game);
    const army = Array.from({ length: 5 }, (_, n) => spawnUnit(game, 0, "grunt", 24 + n * 0.8, 20));
    const enemy = spawnUnit(game, 1, "slinger", 34, 21);
    expect(command(game, 0, { type: "amove", units: ids(army), x: 48, y: 24 })).toBeNull();
    run(game, 10);
    expect(game.units.has(enemy.id)).toBe(false);
    expect(game.events.some((e) => e.k === "die" && e.id === enemy.id)).toBe(true);
  });

  it("a plain move ignores enemies, and idle enemies fight back", () => {
    const game = createGame(1);
    openMiddle(game);
    const mover = spawnUnit(game, 0, "grunt", 24, 20);
    const sitter = spawnUnit(game, 1, "grunt", 30, 20);
    command(game, 0, { type: "move", units: [mover.id], x: 48, y: 20 });
    run(game, 1);
    expect(mover.orders[0]?.k).toBe("move");
    run(game, 1);
    expect(sitter.target).toBe(mover.id);
  });

  it("slingers shoot from range without walking in", () => {
    const game = createGame(1);
    openMiddle(game);
    const s = spawnUnit(game, 0, "slinger", 24, 20);
    const t = spawnUnit(game, 1, "worker", 28, 20);
    command(game, 0, { type: "attack", units: [s.id], target: t.id });
    run(game, 3);
    expect(t.hp).toBeLessThan(UNITS.worker.hp);
    expect(Math.abs(s.x - 24)).toBeLessThan(0.6);
  });

  it("holding units don't chase", () => {
    const game = createGame(1);
    openMiddle(game);
    const g = spawnUnit(game, 0, "grunt", 24, 20);
    spawnUnit(game, 1, "grunt", 28, 20);
    command(game, 0, { type: "hold", units: [g.id] });
    run(game, 1);
    expect(Math.hypot(g.x - 24, g.y - 20)).toBeLessThan(0.3);
  });

  it("units can't see or shoot through rock", () => {
    const game = createGame(1);
    openMiddle(game);
    for (let y = 14; y <= 34; y++) game.cells[cellAt(30, y)] = DIRT;
    const s = spawnUnit(game, 0, "slinger", 28, 20);
    const t = spawnUnit(game, 1, "slinger", 32, 20);
    run(game, 3);
    expect(s.hp).toBe(UNITS.slinger.hp);
    expect(t.hp).toBe(UNITS.slinger.hp);
  });

  it("golems smash buildings, and losing every building loses the match", () => {
    const game = createGame(1);
    const h = hall(game, 1);
    for (const u of workers(game, 1)) game.units.delete(u.id);
    const golems = Array.from({ length: 4 }, (_, n) => spawnUnit(game, 0, "golem", h.x - 0.5 + n, h.y - 1));
    for (const g of golems) game.cells[cellAt(Math.floor(g.x), Math.floor(g.y))] = FLOOR;
    command(game, 0, { type: "attack", units: ids(golems), target: h.id });
    run(game, 60);
    expect(game.buildings.has(h.id)).toBe(false);
    expect(game.winner).toBe(0);
  });

  it("a finished tower shoots enemies in range", () => {
    const game = createGame(1);
    openMiddle(game);
    game.players[0].ore = 1000;
    game.players[0].crystal = 1000;
    const spot = freeSpot(game, 0);
    command(game, 0, { type: "build", units: [workers(game, 0)[0].id], building: "barracks", x: spot.x, y: spot.y });
    run(game, BUILDINGS.barracks.seconds + 8);
    expect(command(game, 0, { type: "build", units: [workers(game, 0)[1].id], building: "tower", x: 26, y: 20 })).toBeNull();
    run(game, BUILDINGS.tower.seconds + 15);
    const tower = [...game.buildings.values()].find((b) => b.type === "tower")!;
    expect(tower.complete).toBe(true);
    const victim = spawnUnit(game, 1, "grunt", 30, 20.5);
    run(game, 2);
    expect(victim.hp).toBeLessThan(UNITS.grunt.hp);
  });

  it("giving up ends the match", () => {
    const game = createGame(1);
    forfeit(game, 1);
    expect(game.winner).toBe(0);
    expect(command(game, 0, { type: "stop", units: [] })).toBe("The match is over");
  });
});

describe("movement", () => {
  it("finds paths through floor only", () => {
    const game = createGame(1);
    const h = hallSpot(0);
    const path = findPath(
      (c) => walkable(game, c),
      h.x + 1.5,
      h.y + 4.5,
      (c) => c === cellAt(h.x + 6, h.y - 2),
      h.x + 6.5,
      h.y - 1.5,
    );
    for (const c of path.cells) expect(walkable(game, c)).toBe(true);
  });

  it("a group move spreads out at the target instead of fighting over one spot", () => {
    const game = createGame(1);
    const crew = workers(game, 0);
    const h = hallSpot(0);
    command(game, 0, { type: "move", units: ids(crew), x: h.x + 7, y: h.y + 7 });
    run(game, 8);
    for (const u of crew) {
      expect(u.orders).toHaveLength(0);
      expect(Math.hypot(u.x - h.x - 7, u.y - h.y - 7)).toBeLessThan(2.5);
    }
  });

  it("shift-queued moves run one after another", () => {
    const game = createGame(1);
    const w = workers(game, 0)[0];
    const h = hallSpot(0);
    command(game, 0, { type: "move", units: [w.id], x: h.x + 7, y: h.y + 1 });
    command(game, 0, { type: "move", units: [w.id], x: h.x + 7, y: h.y + 7, queue: true });
    expect(w.orders).toHaveLength(2);
    run(game, 8);
    expect(w.orders).toHaveLength(0);
    expect(Math.hypot(w.x - h.x - 7, w.y - h.y - 7)).toBeLessThan(0.5);
  });

  it("ignores commands for the other player's units", () => {
    const game = createGame(1);
    const theirs = workers(game, 1)[0];
    command(game, 0, { type: "move", units: [theirs.id], x: 10, y: 10 });
    expect(theirs.orders).toHaveLength(0);
  });
});

describe("fairness", () => {
  it("same seed and commands give the same game", () => {
    const play = () => {
      const game = createGame(5);
      command(game, 0, { type: "gather", units: ids(workers(game, 0)), cell: nearestCell(game, 0, ORE) });
      command(game, 1, { type: "gather", units: ids(workers(game, 1)), cell: nearestCell(game, 1, ORE) });
      run(game, 20);
      return JSON.stringify([...game.units.values()].map((u) => [u.x.toFixed(4), u.y.toFixed(4)])) + game.players[0].ore;
    };
    expect(play()).toBe(play());
  });

  it("both sides mine about the same from a mirrored start", () => {
    const game = createGame(5);
    command(game, 0, { type: "gather", units: ids(workers(game, 0)), cell: nearestCell(game, 0, ORE) });
    command(game, 1, { type: "gather", units: ids(workers(game, 1)), cell: nearestCell(game, 1, ORE) });
    run(game, 60);
    expect(Math.abs(game.players[0].ore - game.players[1].ore)).toBeLessThanOrEqual(15);
  });
});
