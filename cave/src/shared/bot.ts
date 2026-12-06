// A simple practice opponent. It only uses `command`, like a player, and thinks once a second.
import {
  BUILDINGS,
  type BuildingType,
  CELL_COUNT,
  CRYSTAL,
  DIRT,
  FLOOR,
  type Game,
  H,
  ORE,
  ROCK,
  type Side,
  TICK_RATE,
  UNITS,
  type Unit,
  type UnitType,
  W,
  cellAt,
  cellX,
  cellY,
  command,
  Heap,
  findPath,
  hallSpot,
  sideRank,
  inBounds,
  placementError,
  researchError,
  TECH,
  type TechId,
  supplyMax,
  supplyUsed,
  walkable,
} from "./sim";

const BOT_RESEARCH: Partial<Record<BuildingType, TechId[]>> = {
  assayer: ["carts", "picks", "sieves", "boots"],
  forge: ["weapons1", "armor1", "slings", "hide", "weapons2", "armor2", "bolts"],
};

export interface BotMemory {
  side: Side;
  /** Tunnel cells to the enemy, planned once. */
  tunnel: number[] | null;
  attacking: boolean;
  /** Army size that triggers the next attack; grows after each wave. */
  wave: number;
}

export function createBot(side: Side): BotMemory {
  return { side, tunnel: null, attacking: false, wave: 8 };
}

const THINK_EVERY = TICK_RATE;

export function botStep(game: Game, bot: BotMemory) {
  if (game.winner !== -1 || game.tick % THINK_EVERY !== 0) return;
  const side = bot.side;
  const me = game.players[side];
  const units = [...game.units.values()].filter((u) => u.owner === side);
  const workers = units.filter((u) => u.type === "worker");
  const army = units.filter((u) => u.type !== "worker");
  const mine = [...game.buildings.values()].filter((b) => b.owner === side);
  const halls = mine.filter((b) => b.type === "hall" && b.complete);
  const count = (type: BuildingType) => mine.filter((b) => b.type === type).length;
  const done = (type: BuildingType) => mine.some((b) => b.type === type && b.complete);
  const hall = halls[0];
  if (!hall) return;
  const free = supplyMax(game, side) - supplyUsed(game, side);
  const say = (cmd: Parameters<typeof command>[2]) => command(game, side, cmd);

  // Economy: idle miners go mine, a few on crystal once there's something to spend it on.
  const onCrystal = workers.filter((u) => u.orders[0]?.k === "gather" && (u.orders[0] as { res: string }).res === "crystal").length;
  const builders = new Set(
    workers.filter((u) => u.orders.some((o) => o.k === "build" || o.k === "marks" || o.k === "dig")).map((u) => u.id),
  );
  for (const u of workers) {
    if (u.orders.length) continue;
    const wantCrystal = done("barracks") && onCrystal < 3;
    const cell =
      nearestResource(game, side, hall.x + 1.5, hall.y + 1.5, wantCrystal ? CRYSTAL : ORE) ??
      nearestResource(game, side, hall.x + 1.5, hall.y + 1.5, ORE);
    if (cell !== null) say({ type: "gather", units: [u.id], cell });
  }

  const pickBuilder = () => workers.find((u) => !builders.has(u.id) && !u.carryAmount) ?? workers.find((u) => !builders.has(u.id));
  const tryBuild = (type: BuildingType) => {
    const def = BUILDINGS[type];
    if (me.ore < def.cost.ore || me.crystal < def.cost.crystal) return false;
    const spot = findSpot(game, side, type);
    const builder = pickBuilder();
    if (!spot || !builder) return false;
    const err = say({ type: "build", units: [builder.id], building: type, x: spot.x, y: spot.y });
    if (err) return false;
    builders.add(builder.id);
    return true;
  };

  const building = (type: BuildingType) => mine.some((b) => b.type === type && !b.complete);
  if (free <= 3 && supplyMax(game, side) < 100 && !building("hut")) tryBuild("hut");
  else if (workers.length >= 10 && count("barracks") === 0) tryBuild("barracks");
  else if (done("barracks") && count("workshop") === 0 && me.crystal >= 100) tryBuild("workshop");
  else if (done("barracks") && count("barracks") < (me.ore > 600 ? 4 : 2) && workers.length >= 14 && me.ore > 300) tryBuild("barracks");
  else if (done("barracks") && count("tower") < 1 && me.ore > 250 && me.crystal > 50) tryBuild("tower");
  else if (done("barracks") && count("assayer") === 0 && workers.length >= 14 && me.ore > 200) tryBuild("assayer");
  else if (done("workshop") && count("forge") === 0 && me.ore > 250) tryBuild("forge");

  // Production.
  if (workers.length < 18 && hall.queue.length < 1) say({ type: "train", buildings: [hall.id], unit: "worker" });
  for (const b of mine) {
    if (!b.complete || b.queue.length >= 2) continue;
    let unit: UnitType | null = null;
    if (b.type === "workshop") unit = "golem";
    else if (b.type === "barracks")
      unit = me.crystal >= 25 && army.filter((u) => u.type === "slinger").length * 2 < army.length + 1 ? "slinger" : "grunt";
    if (unit && me.ore >= UNITS[unit].cost.ore && me.crystal >= UNITS[unit].cost.crystal) say({ type: "train", buildings: [b.id], unit });
    // Research the first upgrade it can afford, in a fixed order per building.
    if (BUILDINGS[b.type].research.length && !b.queue.length) {
      const next = BOT_RESEARCH[b.type]?.find((t) => !researchError(game, side, t));
      if (next && me.ore >= TECH[next].cost.ore + 100 && me.crystal >= TECH[next].cost.crystal)
        say({ type: "research", buildings: [b.id], tech: next });
    }
  }

  // Dig a tunnel towards the enemy once the economy is going.
  const enemyHall = hallSpot(1 - side);
  const target = { x: enemyHall.x + 1.5, y: enemyHall.y + 1.5 };
  if (game.tick > TICK_RATE * 60 && !bot.tunnel) bot.tunnel = planTunnel(game, side, hall.x + 1.5, hall.y + 1.5, target.x, target.y);
  if (bot.tunnel) {
    const left = bot.tunnel.filter((c) => game.cells[c] === DIRT || game.cells[c] === ROCK);
    const diggers = workers.filter((u) => u.orders[0]?.k === "marks" || u.orders[0]?.k === "dig");
    if (left.length && diggers.length < 3) {
      const crew = workers.filter((u) => !builders.has(u.id)).slice(0, 3 - diggers.length);
      for (const c of left) me.marks.add(c);
      if (crew.length)
        say({ type: "mark", units: crew.map((u) => u.id), x: cellX(left[0]), y: cellY(left[0]), x2: cellX(left[0]), y2: cellY(left[0]) });
    }
  }

  // Defend: anything hostile near home gets the whole army.
  const threat = [...game.units.values()].find((e) => e.owner !== side && Math.hypot(e.x - hall.x - 1.5, e.y - hall.y - 1.5) < 14);
  const idleArmy = army.filter((u) => !u.orders.length || u.orders[0].k !== "amove");
  if (threat && !bot.attacking) {
    if (idleArmy.length) say({ type: "amove", units: idleArmy.map((u) => u.id), x: threat.x, y: threat.y });
    return;
  }
  const reachable = findPath(
    (c) => walkable(game, c),
    hall.x + 1.5,
    hall.y + 1.5 + (side === 0 ? 3 : -3),
    (c) => distToHall(c, enemyHall) < 3,
    target.x,
    target.y,
    side === 1,
  ).reached;
  // Attack once the army is big enough; late in the game (main running dry) go with what there is.
  const late = game.tick > TICK_RATE * 60 * 9 && army.length >= 4;
  if (!bot.attacking && (army.length >= bot.wave || late) && reachable) {
    bot.attacking = true;
    bot.wave = Math.min(14, bot.wave + 3);
  }
  if (bot.attacking) {
    if (army.length < 3) bot.attacking = false;
    else if (idleArmy.length) {
      const enemyBuilding = [...game.buildings.values()].find((b) => b.owner !== side);
      const goal = enemyBuilding ? { x: enemyBuilding.x + 1, y: enemyBuilding.y + 1 } : target;
      say({ type: "amove", units: idleArmy.map((u) => u.id), x: goal.x, y: goal.y });
    }
  } else {
    // Gather at the mouth of the tunnel.
    const rally = bot.tunnel?.find((c) => game.cells[c] === FLOOR && Math.hypot(cellX(c) - hall.x, cellY(c) - hall.y) > 8);
    const loose = army.filter(
      (u) => !u.orders.length && rally !== undefined && Math.hypot(u.x - cellX(rally) - 0.5, u.y - cellY(rally) - 0.5) > 4,
    );
    if (loose.length && rally !== undefined)
      say({ type: "move", units: loose.map((u) => u.id), x: cellX(rally) + 0.5, y: cellY(rally) + 0.5 });
  }
}

function distToHall(c: number, hall: { x: number; y: number }) {
  return Math.hypot(cellX(c) - hall.x - 1, cellY(c) - hall.y - 1);
}

function nearestResource(game: Game, side: Side, x: number, y: number, kind: number): number | null {
  let best: number | null = null;
  let bestD = 12;
  for (let c = 0; c < CELL_COUNT; c++) {
    if (game.cells[c] !== kind) continue;
    const d = Math.hypot(cellX(c) + 0.5 - x, cellY(c) + 0.5 - y);
    if (d > bestD || (d === bestD && best !== null && sideRank(side, c) > sideRank(side, best))) continue;
    const open = [c - 1, c + 1, c - W, c + W].some((n) => n >= 0 && n < CELL_COUNT && walkable(game, n));
    if (open) [best, bestD] = [c, d];
  }
  return best;
}

/**
 * A free spot near the hall with a ring of floor around it, so buildings never wall the base in.
 * Searched in side 0's frame and mirrored for side 1, so both bots lay out their bases the same way.
 */
function findSpot(game: Game, side: Side, type: BuildingType) {
  const size = BUILDINGS[type].size;
  const h = hallSpot(0);
  const toReal = (x: number, y: number) => (side === 0 ? { x, y } : { x: W - x - size, y: H - y - size });
  let best: { x: number; y: number } | null = null;
  let bestScore = Infinity;
  for (let y0 = h.y - 10; y0 <= h.y + 10; y0++) {
    for (let x0 = h.x - 10; x0 <= h.x + 10; x0++) {
      const { x, y } = toReal(x0, y0);
      if (placementError(game, type, x, y)) continue;
      let ok = true;
      for (let dy = -1; dy <= size && ok; dy++) {
        for (let dx = -1; dx <= size && ok; dx++) {
          if (!inBounds(x + dx, y + dy) || !walkable(game, cellAt(x + dx, y + dy))) ok = false;
        }
      }
      if (!ok) continue;
      // Prefer the side of the hall facing away from the ore line.
      const score = Math.hypot(x0 + size / 2 - h.x - 1.5 - 5, y0 + size / 2 - h.y - 1.5 - 5);
      if (score < bestScore) [best, bestScore] = [{ x, y }, score];
    }
  }
  return best;
}

/** Cheapest line of cells to dig from one point to another (Dijkstra, rock costs more than dirt). */
export function planTunnel(game: Game, side: Side, sx: number, sy: number, tx: number, ty: number): number[] {
  const sign = side === 0 ? 1 : -1;
  const cost = (c: number) => {
    const k = game.cells[c];
    if (k === FLOOR) return 1;
    if (k === DIRT) return 3;
    if (k === ROCK) return 8;
    return Infinity;
  };
  const best = new Float64Array(CELL_COUNT).fill(Infinity);
  const from = new Int32Array(CELL_COUNT).fill(-1);
  const start = cellAt(Math.floor(sx), Math.floor(sy));
  const goal = cellAt(Math.floor(tx), Math.floor(ty));
  best[start] = 0;
  const open = new Heap();
  open.push(start, 0);
  while (open.size) {
    const top = open.scores[0];
    const c = open.pop();
    const d = top;
    if (d > best[c]) continue;
    if (c === goal) break;
    const x = cellX(c);
    const y = cellY(c);
    for (const [ddx, ddy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const dx = ddx * sign;
      const dy = ddy * sign;
      if (!inBounds(x + dx, y + dy)) continue;
      const n = cellAt(x + dx, y + dy);
      const nd = d + cost(n);
      if (nd < best[n]) {
        best[n] = nd;
        from[n] = c;
        open.push(n, nd);
      }
    }
  }
  const out: number[] = [];
  for (let c = goal; c !== -1 && c !== start; c = from[c]) out.push(c);
  return out.reverse().filter((c) => cellY(c) < H);
}
