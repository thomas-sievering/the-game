import { describe, expect, it } from "vitest";
import {
  BUILDINGS,
  FLOOR,
  type Game,
  ORE,
  type Side,
  TECH,
  TICK_RATE,
  UNITS,
  type Unit,
  cellAt,
  cellX,
  cellY,
  command,
  createGame,
  hallSpot,
  placementError,
  researchTicks,
  spawnUnit,
  step,
} from "../src/shared/sim";

const run = (game: Game, seconds: number) => {
  for (let n = 0; n < seconds * TICK_RATE; n++) step(game);
};
const workers = (game: Game, side: Side) => [...game.units.values()].filter((u) => u.owner === side && u.type === "worker");

/** Puts a finished building of a type for side 0 on a free spot near the hall. */
function building(game: Game, type: keyof typeof BUILDINGS) {
  const h = hallSpot(0);
  for (let y = h.y; y < h.y + 12; y++) {
    for (let x = h.x + 4; x < h.x + 12; x++) {
      if (placementError(game, type, x, y)) continue;
      game.players[0].ore += BUILDINGS[type].cost.ore;
      game.players[0].crystal += BUILDINGS[type].cost.crystal;
      expect(command(game, 0, { type: "build", units: [workers(game, 0)[0].id], building: type, x, y })).toBeNull();
      run(game, BUILDINGS[type].seconds + 10);
      const b = [...game.buildings.values()].find((b) => b.type === type && b.owner === 0)!;
      expect(b.complete).toBe(true);
      return b;
    }
  }
  throw new Error("no spot");
}

function rich(game: Game) {
  game.players[0].ore = 5000;
  game.players[0].crystal = 5000;
}

describe("research", () => {
  it("the forge needs a barracks; the assayer only a hall", () => {
    const game = createGame(1);
    rich(game);
    const w = workers(game, 0)[0];
    const h = hallSpot(0);
    let spot = { x: 0, y: 0 };
    for (let y = h.y; y < h.y + 10; y++) for (let x = h.x + 4; x < h.x + 10; x++) if (!placementError(game, "forge", x, y)) spot = { x, y };
    expect(command(game, 0, { type: "build", units: [w.id], building: "forge", x: spot.x, y: spot.y })).toBe("Needs a barracks");
    expect(command(game, 0, { type: "build", units: [w.id], building: "assayer", x: spot.x, y: spot.y })).toBeNull();
  });

  it("researches an upgrade once, in order, and charges for it", () => {
    const game = createGame(1);
    building(game, "barracks");
    const forge = building(game, "forge");
    rich(game);
    expect(command(game, 0, { type: "research", buildings: [forge.id], tech: "weapons2" })).toBe("Needs Weapons 1 first");
    expect(command(game, 0, { type: "research", buildings: [forge.id], tech: "weapons1" })).toBeNull();
    expect(game.players[0].ore).toBe(5000 - TECH.weapons1.cost.ore);
    expect(command(game, 0, { type: "research", buildings: [forge.id], tech: "weapons1" })).toBe("Already being researched");
    run(game, TECH.weapons1.seconds + 1);
    expect(game.players[0].tech.has("weapons1")).toBe(true);
    expect(game.events.some((e) => e.k === "researched" && e.tech === "weapons1")).toBe(true);
    expect(command(game, 0, { type: "research", buildings: [forge.id], tech: "weapons1" })).toBe("Already researched");
    expect(command(game, 0, { type: "research", buildings: [forge.id], tech: "weapons2" })).toBeNull();
  });

  it("cancelling research refunds it", () => {
    const game = createGame(1);
    const assayer = building(game, "assayer");
    rich(game);
    command(game, 0, { type: "research", buildings: [assayer.id], tech: "carts" });
    command(game, 0, { type: "cancel", buildings: [assayer.id] });
    expect(game.players[0].ore).toBe(5000);
    expect(assayer.queue).toHaveLength(0);
  });

  it("research doesn't use supply", () => {
    const game = createGame(1);
    const assayer = building(game, "assayer");
    rich(game);
    command(game, 0, { type: "research", buildings: [assayer.id], tech: "picks" });
    run(game, 1);
    expect(assayer.blocked).toBe(false);
    expect(researchTicks("picks")).toBe(TECH.picks.seconds * TICK_RATE);
  });
});

/** Two grunts slug it out in an open room; returns the hp side 1's grunt has lost after a few hits. */
function duel(setup: (game: Game) => void) {
  const game = createGame(1);
  for (let y = 18; y <= 24; y++) for (let x = 30; x <= 40; x++) game.cells[cellAt(x, y)] = FLOOR;
  setup(game);
  const a = spawnUnit(game, 0, "grunt", 34.5, 21.5);
  const b = spawnUnit(game, 1, "grunt", 35.4, 21.5);
  command(game, 0, { type: "attack", units: [a.id], target: b.id });
  command(game, 1, { type: "hold", units: [b.id] });
  run(game, 0.2);
  b.cooldown = 99999;
  const before = b.hp;
  run(game, 4);
  return { lost: before - b.hp, attacker: a };
}

describe("upgrade effects", () => {
  it("weapons add damage and armor takes it away", () => {
    const plain = duel(() => {}).lost;
    const sharper = duel((g) => g.players[0].tech.add("weapons1")).lost;
    const armored = duel((g) => {
      g.players[0].tech.add("weapons1");
      g.players[1].tech.add("armor1");
    }).lost;
    const hits = plain / UNITS.grunt.damage;
    expect(sharper).toBe(hits * (UNITS.grunt.damage + 1));
    expect(armored).toBe(plain);
  });

  it("ore carts make each trip carry more", () => {
    const mine = (carts: boolean) => {
      const game = createGame(1);
      if (carts) game.players[0].tech.add("carts");
      let ore = -1;
      for (let c = 0; c < game.cells.length && ore < 0; c++)
        if (game.cells[c] === ORE && Math.hypot(cellX(c) - 10, cellY(c) - 10) < 7) ore = c;
      const w: Unit = workers(game, 0)[0];
      command(game, 0, { type: "gather", units: [w.id], cell: ore });
      while (!w.carryAmount) step(game);
      return w.carryAmount;
    };
    expect(mine(false)).toBe(5);
    expect(mine(true)).toBe(6);
  });

  it("stone hide gives existing and new golems more hit points", () => {
    const game = createGame(1);
    building(game, "barracks");
    building(game, "workshop");
    const forge = building(game, "forge");
    rich(game);
    const golem = spawnUnit(game, 0, "golem", 12.5, 14.5);
    expect(command(game, 0, { type: "research", buildings: [forge.id], tech: "hide" })).toBeNull();
    run(game, TECH.hide.seconds + 1);
    expect(golem.hp).toBe(UNITS.golem.hp + 100);
    expect(spawnUnit(game, 0, "golem", 13.5, 14.5).hp).toBe(UNITS.golem.hp + 100);
  });
});
