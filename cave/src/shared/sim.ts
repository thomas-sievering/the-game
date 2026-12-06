// The authoritative game simulation. The server runs `step` at TICK_RATE; every player action is a
// command function that returns an error string or null. The client reuses the helpers for prediction.
import {
  ACQUIRE_EXTRA,
  BUILDINGS,
  type BuildingType,
  CANCEL_REFUND,
  CELL_COUNT,
  type Cost,
  DT,
  FLOOR,
  H,
  MAX_SUPPLY,
  ORE,
  QUEUE_LIMIT,
  REACH,
  RESOURCES,
  type Resource,
  START,
  TECH,
  type TechId,
  TICK_RATE,
  UNITS,
  type UnitType,
  W,
} from "./defs";
import {
  cellAt,
  cellX,
  cellY,
  distToRect,
  findPath,
  generateMap,
  hallSpot,
  inBounds,
  isDiggable,
  isResource,
  lineOfSight,
  sideRank,
} from "./map";

export * from "./defs";
export * from "./map";

export type Side = 0 | 1;
export const DRAW = 2;

export type Order =
  | { k: "move"; x: number; y: number; group: number; size: number }
  | { k: "amove"; x: number; y: number; group: number; size: number }
  | { k: "attack"; target: number }
  | { k: "gather"; cell: number; res: Resource }
  | { k: "return" }
  | { k: "dig"; cell: number }
  | { k: "marks" }
  | { k: "build"; site: number }
  | { k: "hold" };

export interface Unit {
  id: number;
  owner: Side;
  type: UnitType;
  x: number;
  y: number;
  hp: number;
  orders: Order[];
  /** Waypoints as x, y pairs, and the index of the next one. */
  path: number[];
  pathAt: number;
  /** Identifies what the current path leads to; a new goal replans. */
  pathKey: string;
  replanTick: number;
  vx: number;
  vy: number;
  cooldown: number;
  carry: Resource | "";
  carryAmount: number;
  /** Ticks spent on the current mining trip. */
  work: number;
  /** Enemy picked up automatically while idle, holding or attack-moving. */
  target: number;
  /** Phase of a gather order. */
  phase: "go" | "mine" | "back";
  /** The cell a digging worker is on (for the marks order). */
  digCell: number;
  /** Last mined cell, so a "return cargo" order can go back to it. */
  lastCell: number;
  /** Group of the move order this unit arrived from, used to stop crowds piling onto one spot. */
  arrived: number;
  /** What it's doing right now, for animation: 0 none, 1 mine, 2 dig, 3 attack, 4 build. */
  act: number;
  /** Ticks without getting closer to its goal. */
  stuck: number;
  bestDist: number;
}

/** A unit being trained or an upgrade being researched. */
export interface QueueItem {
  unit?: UnitType;
  tech?: TechId;
  progress: number;
}

export interface Building {
  id: number;
  owner: Side;
  type: BuildingType;
  x: number;
  y: number;
  hp: number;
  /** A site waits for its miner; once started it blocks its cells and grows. */
  started: boolean;
  /** Construction ticks done. */
  progress: number;
  complete: boolean;
  queue: QueueItem[];
  rallyX: number;
  rallyY: number;
  /** A resource cell rallied to, so new miners start mining it; -1 if none. */
  rallyCell: number;
  cooldown: number;
  /** Production is waiting for supply. */
  blocked: boolean;
}

export interface Player {
  ore: number;
  crystal: number;
  /** Rock cells this player wants dug. */
  marks: Set<number>;
  /** Last command sequence number processed, so the client knows when its prediction is confirmed. */
  ack: number;
  /** Total gathered, for the end screen. */
  mined: number;
  lost: number;
  killed: number;
  /** Finished upgrades. */
  tech: Set<TechId>;
}

export type Fx =
  | { k: "hit"; from: number; to: number; x: number; y: number; tx: number; ty: number; kind: string; owner: number }
  | { k: "die"; id: number; x: number; y: number; kind: string; owner: number; building: boolean }
  | { k: "dug"; cell: number; owner: number }
  | { k: "built"; id: number; owner: number; kind: string }
  | { k: "trained"; id: number; owner: number; kind: string }
  | { k: "alert"; owner: number; x: number; y: number }
  | { k: "error"; owner: number; text: string }
  | { k: "researched"; owner: number; tech: string };

export interface Game {
  seed: number;
  tick: number;
  cells: Uint8Array;
  amount: Uint16Array;
  /** Building id on each cell once construction started, else 0. */
  blocked: Int32Array;
  players: [Player, Player];
  units: Map<number, Unit>;
  buildings: Map<number, Building>;
  nextId: number;
  nextGroup: number;
  /** -1 while playing, then the winning side or DRAW. */
  winner: number;
  events: Fx[];
  /** Cells whose kind or amount changed since the last sync. */
  dirty: Set<number>;
  /** Last tick an "under attack" alert went out, per side. */
  alertTick: [number, number];
  /** Killed this tick, by id, with the side that killed them; removed at the end of the tick. */
  dying: Map<number, Side>;
}

const ticks = (seconds: number) => Math.round(seconds * TICK_RATE);
export const buildTicks = (type: BuildingType) => ticks(BUILDINGS[type].seconds);
export const trainTicks = (type: UnitType) => ticks(UNITS[type].seconds);
export const researchTicks = (tech: TechId) => ticks(TECH[tech].seconds);
/** Ticks a queue entry (a unit type or an upgrade id) takes. */
export const queueTicks = (entry: string) => (entry in TECH ? researchTicks(entry as TechId) : trainTicks(entry as UnitType));

// ---------------------------------------------------------------- upgrades

/** Anything with a set of finished upgrades: a sim player's set, or the client's view of one. */
export type Techs = { has(tech: TechId): boolean };
const army = (type: UnitType) => type !== "worker";
const level = (t: Techs, a: TechId, b: TechId) => (t.has(a) ? 1 : 0) + (t.has(b) ? 1 : 0);

export const damageOf = (t: Techs, type: UnitType) => UNITS[type].damage + (army(type) ? level(t, "weapons1", "weapons2") : 0);
export const armorOf = (t: Techs, type: UnitType) => (army(type) ? level(t, "armor1", "armor2") : 0);
export const rangeOf = (t: Techs, type: UnitType) => UNITS[type].range + (type === "slinger" && t.has("slings") ? 1 : 0);
export const maxHpOf = (t: Techs, type: UnitType) => UNITS[type].hp + (type === "golem" && t.has("hide") ? 100 : 0);
export const speedOf = (t: Techs, type: UnitType) => UNITS[type].speed * (type === "worker" && t.has("boots") ? 1.2 : 1);
export const digOf = (t: Techs, type: UnitType) => UNITS[type].dig * (t.has("picks") ? 1.6 : 1);
export const carryOf = (t: Techs, res: Resource) => RESOURCES[res].carry + ((res === "ore" ? t.has("carts") : t.has("sieves")) ? 1 : 0);
export const towerDamageOf = (t: Techs) => (BUILDINGS.tower.damage ?? 0) + (t.has("bolts") ? 8 : 0);
export const towerRangeOf = (t: Techs) => (BUILDINGS.tower.range ?? 0) + (t.has("bolts") ? 1 : 0);

/** Why a side can not start an upgrade, or null. */
export function researchError(game: Game, side: Side, tech: TechId): string | null {
  const def = TECH[tech];
  const p = game.players[side];
  if (p.tech.has(tech)) return "Already researched";
  for (const b of game.buildings.values()) if (b.owner === side && b.queue.some((q) => q.tech === tech)) return "Already being researched";
  if (def.after && !p.tech.has(def.after)) return `Needs ${TECH[def.after].name} first`;
  if (def.needs && !hasBuilding(game, side, def.needs)) return `Needs a ${BUILDINGS[def.needs].name.toLowerCase()}`;
  return null;
}

export function createGame(seed = 1): Game {
  const { cells, amount } = generateMap(seed);
  const game: Game = {
    seed,
    tick: 0,
    cells,
    amount,
    blocked: new Int32Array(CELL_COUNT),
    players: [newPlayer(), newPlayer()],
    units: new Map(),
    buildings: new Map(),
    nextId: 1,
    nextGroup: 1,
    winner: -1,
    events: [],
    dirty: new Set(),
    alertTick: [-999, -999],
    dying: new Map(),
  };
  for (const side of [0, 1] as Side[]) {
    const spot = hallSpot(side);
    const hall = placeBuilding(game, side, "hall", spot.x, spot.y);
    hall.started = true;
    hall.complete = true;
    hall.progress = buildTicks("hall");
    hall.hp = BUILDINGS.hall.hp;
    block(game, hall);
    // Miners start between the hall and the ore, like in SC2.
    const dir = side === 0 ? -1 : 1;
    for (let n = 0; n < START.workers; n++) {
      const along = (n - (START.workers - 1) / 2) * 0.75;
      const x = spot.x + 1.5 + dir * 2.4 + (dir * along) / 2;
      const y = spot.y + 1.5 + dir * 2.4 - (dir * along) / 2;
      spawnUnit(game, side, "worker", x, y);
    }
  }
  return game;
}

function newPlayer(): Player {
  return { ore: START.ore, crystal: START.crystal, marks: new Set(), ack: 0, mined: 0, lost: 0, killed: 0, tech: new Set() };
}

export function spawnUnit(game: Game, owner: Side, type: UnitType, x: number, y: number): Unit {
  const unit: Unit = {
    id: game.nextId++,
    owner,
    type,
    x,
    y,
    hp: maxHpOf(game.players[owner].tech, type),
    orders: [],
    path: [],
    pathAt: 0,
    pathKey: "",
    replanTick: 0,
    vx: 0,
    vy: 0,
    cooldown: 0,
    carry: "",
    carryAmount: 0,
    work: 0,
    target: 0,
    phase: "go",
    digCell: -1,
    lastCell: -1,
    arrived: 0,
    act: 0,
    stuck: 0,
    bestDist: Infinity,
  };
  game.units.set(unit.id, unit);
  return unit;
}

function placeBuilding(game: Game, owner: Side, type: BuildingType, x: number, y: number): Building {
  const building: Building = {
    id: game.nextId++,
    owner,
    type,
    x,
    y,
    hp: 1,
    started: false,
    progress: 0,
    complete: false,
    queue: [],
    rallyX: -1,
    rallyY: -1,
    rallyCell: -1,
    cooldown: 0,
    blocked: false,
  };
  game.buildings.set(building.id, building);
  return building;
}

function footprint(type: BuildingType, x: number, y: number): number[] {
  const size = BUILDINGS[type].size;
  const out: number[] = [];
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) out.push(cellAt(x + dx, y + dy));
  return out;
}

function block(game: Game, b: Building) {
  for (const c of footprint(b.type, b.x, b.y)) game.blocked[c] = b.id;
}

function unblock(game: Game, b: Building) {
  for (const c of footprint(b.type, b.x, b.y)) if (game.blocked[c] === b.id) game.blocked[c] = 0;
}

export const walkable = (game: Pick<Game, "cells" | "blocked">, i: number) => game.cells[i] === FLOOR && game.blocked[i] === 0;

// ---------------------------------------------------------------- economy helpers

export function supplyUsed(game: Game, side: Side) {
  let used = 0;
  for (const u of game.units.values()) if (u.owner === side) used += UNITS[u.type].supply;
  for (const b of game.buildings.values()) {
    const head = b.queue[0];
    if (b.owner === side && head?.progress && head.unit) used += UNITS[head.unit].supply;
  }
  return used;
}

export function supplyMax(game: Game, side: Side) {
  let max = 0;
  for (const b of game.buildings.values()) if (b.owner === side && b.complete) max += BUILDINGS[b.type].supply;
  return Math.min(MAX_SUPPLY, max);
}

export function hasBuilding(game: Game, side: Side, type: BuildingType) {
  for (const b of game.buildings.values()) if (b.owner === side && b.type === type && b.complete) return true;
  return false;
}

export function costError(player: { ore: number; crystal: number }, cost: Cost): string | null {
  if (player.ore < cost.ore) return "Not enough ore";
  if (player.crystal < cost.crystal) return "Not enough crystal";
  return null;
}

function pay(player: Player, cost: Cost, factor = 1) {
  player.ore -= Math.floor(cost.ore * factor);
  player.crystal -= Math.floor(cost.crystal * factor);
}

function refund(player: Player, cost: Cost, factor = 1) {
  player.ore += Math.floor(cost.ore * factor);
  player.crystal += Math.floor(cost.crystal * factor);
}

/** Why a building can't go at (x, y), or null. Ignores units: they get pushed out of the way. */
export function placementError(
  game: Pick<Game, "cells" | "blocked" | "buildings">,
  type: BuildingType,
  x: number,
  y: number,
): string | null {
  const size = BUILDINGS[type].size;
  if (!inBounds(x, y) || !inBounds(x + size - 1, y + size - 1)) return "Can't build there";
  for (const c of footprint(type, x, y)) {
    if (game.cells[c] !== FLOOR) return "Clear the rock first";
    if (game.blocked[c]) return "Something is in the way";
  }
  for (const b of game.buildings.values()) {
    if (b.started) continue;
    const s = BUILDINGS[b.type].size;
    if (x < b.x + s && b.x < x + size && y < b.y + s && b.y < y + size) return "Something is in the way";
  }
  return null;
}

// ---------------------------------------------------------------- commands

export interface Command {
  type: string;
  units?: number[];
  buildings?: number[];
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  target?: number;
  cell?: number;
  queue?: boolean;
  building?: string;
  unit?: string;
  tech?: string;
  index?: number;
}

/** Applies a player's command. Returns an error to show them, or null. */
export function command(game: Game, side: Side, cmd: Command): string | null {
  if (game.winner !== -1) return "The match is over";
  const units = ownUnits(game, side, cmd.units);
  const queue = !!cmd.queue;
  const x = Number(cmd.x);
  const y = Number(cmd.y);
  switch (cmd.type) {
    case "move":
    case "amove": {
      if (!units.length || !Number.isFinite(x) || !Number.isFinite(y)) return null;
      const group = game.nextGroup++;
      const targets = formationTargets(units, clampX(x), clampY(y));
      units.forEach((u, n) => {
        const order: Order = { k: cmd.type as "move" | "amove", x: targets[n].x, y: targets[n].y, group, size: units.length };
        give(u, order, queue);
      });
      return null;
    }
    case "attack": {
      const target = Number(cmd.target);
      const victim = game.units.get(target) ?? game.buildings.get(target);
      if (!victim) return null;
      for (const u of units) if (u.type !== "worker" || victim.owner !== side) give(u, { k: "attack", target }, queue);
      return null;
    }
    case "gather": {
      const cell = Number(cmd.cell);
      if (!(cell >= 0 && cell < CELL_COUNT) || !isResource(game.cells[cell])) return null;
      const res: Resource = game.cells[cell] === ORE ? "ore" : "crystal";
      const workers = units.filter((u) => u.type === "worker");
      if (!workers.length) return null;
      for (const u of workers) give(u, { k: "gather", cell, res }, queue);
      return null;
    }
    case "return": {
      for (const u of units) if (u.type === "worker" && u.carryAmount > 0) give(u, { k: "return" }, queue);
      return null;
    }
    case "dig": {
      const cell = Number(cmd.cell);
      if (!(cell >= 0 && cell < CELL_COUNT) || !isDiggable(game.cells[cell])) return "Can't dig there";
      const diggers = units.filter((u) => UNITS[u.type].dig > 0);
      if (!diggers.length) return "Only miners and golems can dig";
      game.players[side].marks.add(cell);
      for (const u of diggers) give(u, { k: "dig", cell }, queue);
      return null;
    }
    case "mark":
    case "unmark": {
      const marks = game.players[side].marks;
      const x2 = Number(cmd.x2);
      const y2 = Number(cmd.y2);
      if (![x, y, x2, y2].every(Number.isFinite)) return null;
      let added = 0;
      for (let cy = Math.max(0, Math.min(y, y2)); cy <= Math.min(H - 1, Math.max(y, y2)); cy++) {
        for (let cx = Math.max(0, Math.min(x, x2)); cx <= Math.min(W - 1, Math.max(x, x2)); cx++) {
          const c = cellAt(cx, cy);
          if (cmd.type === "unmark") marks.delete(c);
          else if (isDiggable(game.cells[c])) {
            marks.add(c);
            added++;
          }
        }
      }
      if (cmd.type === "mark") {
        if (!added) return "No rock to dig there";
        for (const u of units) if (UNITS[u.type].dig > 0) give(u, { k: "marks" }, queue);
      }
      return null;
    }
    case "build": {
      const type = cmd.building as BuildingType;
      const def = BUILDINGS[type];
      if (!def) return null;
      const workers = units.filter((u) => u.type === "worker");
      if (!workers.length) return "Only miners can build";
      if (def.requires && !hasBuilding(game, side, def.requires)) return `Needs a ${BUILDINGS[def.requires].name.toLowerCase()}`;
      const bx = Math.floor(x);
      const by = Math.floor(y);
      const error = placementError(game, type, bx, by) ?? costError(game.players[side], def.cost);
      if (error) return error;
      pay(game.players[side], def.cost);
      const site = placeBuilding(game, side, type, bx, by);
      // Like SC2, the nearest selected miner goes (or the first when queueing, so one miner builds a whole row).
      const cx = bx + def.size / 2;
      const cy = by + def.size / 2;
      const builder = queue ? workers[0] : workers.reduce((a, b) => (dist(a.x, a.y, cx, cy) <= dist(b.x, b.y, cx, cy) ? a : b));
      give(builder, { k: "build", site: site.id }, queue);
      return null;
    }
    case "construct": {
      const site = game.buildings.get(Number(cmd.target));
      if (!site || site.owner !== side || site.complete) return null;
      for (const u of units) if (u.type === "worker") give(u, { k: "build", site: site.id }, queue);
      return null;
    }
    case "stop":
      for (const u of units) give(u, null, false);
      return null;
    case "hold":
      for (const u of units) give(u, { k: "hold" }, queue);
      return null;
    case "train": {
      const type = cmd.unit as UnitType;
      const def = UNITS[type];
      if (!def) return null;
      const from = ownBuildings(game, side, cmd.buildings).filter((b) => b.complete && BUILDINGS[b.type].trains.includes(type));
      if (!from.length) return null;
      const open = from.filter((b) => b.queue.length < QUEUE_LIMIT);
      if (!open.length) return "The queue is full";
      const error = costError(game.players[side], def.cost);
      if (error) return error;
      // Shortest queue first, like SC2 does with several production buildings selected.
      const b = open.reduce((a, c) => (c.queue.length < a.queue.length ? c : a));
      pay(game.players[side], def.cost);
      b.queue.push({ unit: type, progress: 0 });
      return null;
    }
    case "research": {
      const tech = cmd.tech as TechId;
      const def = TECH[tech];
      if (!def) return null;
      const b = ownBuildings(game, side, cmd.buildings).find((x) => x.complete && x.type === def.building && x.queue.length < QUEUE_LIMIT);
      if (!b) return null;
      const error = researchError(game, side, tech) ?? costError(game.players[side], def.cost);
      if (error) return error;
      pay(game.players[side], def.cost);
      b.queue.push({ tech, progress: 0 });
      return null;
    }
    case "cancel": {
      const b = ownBuildings(game, side, cmd.buildings)[0];
      if (!b) return null;
      if (!b.complete) {
        refund(game.players[side], BUILDINGS[b.type].cost, b.started ? CANCEL_REFUND : 1);
        removeBuilding(game, b, false);
        return null;
      }
      // A queue slot by index (clicking it), else the last one (Escape).
      const index = Number.isInteger(cmd.index) && cmd.index! >= 0 && cmd.index! < b.queue.length ? cmd.index! : b.queue.length - 1;
      const [item] = index >= 0 ? b.queue.splice(index, 1) : [];
      if (item) refund(game.players[side], item.tech ? TECH[item.tech].cost : UNITS[item.unit!].cost);
      return null;
    }
    case "rally": {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      const cell = Number(cmd.cell);
      for (const b of ownBuildings(game, side, cmd.buildings)) {
        b.rallyX = clampX(x);
        b.rallyY = clampY(y);
        b.rallyCell = cell >= 0 && cell < CELL_COUNT && isResource(game.cells[cell]) ? cell : -1;
      }
      return null;
    }
    default:
      return null;
  }
}

/** Ends the match in the other player's favour. */
export function forfeit(game: Game, side: Side) {
  if (game.winner === -1) game.winner = 1 - side;
}

const clampX = (x: number) => Math.max(0.5, Math.min(W - 0.5, x));
const clampY = (y: number) => Math.max(0.5, Math.min(H - 0.5, y));

function ownUnits(game: Game, side: Side, ids: unknown): Unit[] {
  if (!Array.isArray(ids)) return [];
  const out: Unit[] = [];
  for (const id of ids.slice(0, 200)) {
    const u = game.units.get(Number(id));
    if (u && u.owner === side && !out.includes(u)) out.push(u);
  }
  return out;
}

function ownBuildings(game: Game, side: Side, ids: unknown): Building[] {
  if (!Array.isArray(ids)) return [];
  const out: Building[] = [];
  for (const id of ids.slice(0, 50)) {
    const b = game.buildings.get(Number(id));
    if (b && b.owner === side && !out.includes(b)) out.push(b);
  }
  return out;
}

/** Replaces or appends to a unit's orders. A null order just clears them (stop). */
function give(u: Unit, order: Order | null, queue: boolean) {
  if (!queue || !u.orders.length || u.orders[0].k === "hold") {
    u.orders = [];
    u.path = [];
    u.pathKey = "";
    u.target = 0;
    u.work = 0;
    u.act = 0;
    u.arrived = 0;
    u.stuck = 0;
    u.bestDist = Infinity;
    u.phase = "go";
  }
  if (order) u.orders.push(order);
}

/**
 * Where each unit of a group should go. A clump moved somewhere outside itself keeps its shape (SC2 does this);
 * a spread-out group converges on the point.
 */
export function formationTargets(units: { x: number; y: number }[], x: number, y: number) {
  if (units.length < 2) return units.map(() => ({ x, y }));
  let cx = 0;
  let cy = 0;
  for (const u of units) {
    cx += u.x;
    cy += u.y;
  }
  cx /= units.length;
  cy /= units.length;
  const spread = Math.max(...units.map((u) => dist(u.x, u.y, cx, cy)));
  const keepShape = spread < 3.5 && dist(x, y, cx, cy) > spread + 1;
  return units.map((u) => (keepShape ? { x: clampX(x + u.x - cx), y: clampY(y + u.y - cy) } : { x, y }));
}

// ---------------------------------------------------------------- simulation

export function step(game: Game) {
  if (game.winner !== -1) return;
  game.tick++;
  const units = [...game.units.values()];
  for (const u of units) {
    u.vx = 0;
    u.vy = 0;
    u.act = 0;
    if (u.cooldown > 0) u.cooldown--;
    if (game.units.has(u.id)) think(game, u);
  }
  for (const u of game.units.values()) {
    u.x += u.vx;
    u.y += u.vy;
  }
  separate(game);
  for (const b of [...game.buildings.values()]) updateBuilding(game, b);
  reap(game);
  dropAbandonedSites(game);
  checkWinner(game);
}

function think(game: Game, u: Unit) {
  const order = u.orders[0];
  if (!order) return idle(game, u, false);
  switch (order.k) {
    case "move":
      return moveOrder(game, u, order);
    case "amove": {
      if (fightNearby(game, u, rangeOf(game.players[u.owner].tech, u.type) + ACQUIRE_EXTRA)) return;
      return moveOrder(game, u, order);
    }
    case "hold":
      return idle(game, u, true);
    case "attack": {
      const target = targetOf(game, order.target);
      if (!target) return next(u);
      engage(game, u, target);
      return;
    }
    case "gather":
    case "return":
      return gather(game, u, order);
    case "dig":
      return dig(game, u, order.cell, true);
    case "marks":
      return digMarks(game, u);
    case "build":
      return construct(game, u, order.site);
  }
}

function next(u: Unit) {
  u.orders.shift();
  u.path = [];
  u.pathKey = "";
  u.target = 0;
  u.work = 0;
  u.stuck = 0;
  u.bestDist = Infinity;
  u.phase = "go";
}

function moveOrder(game: Game, u: Unit, order: Extract<Order, { k: "move" | "amove" }>) {
  const d = dist(u.x, u.y, order.x, order.y);
  if (d < 0.2) {
    u.arrived = order.group;
    return next(u);
  }
  // In a crowd, stop once touching someone from the same move who already stopped.
  const crowd = 0.5 + Math.sqrt(order.size) * 0.55;
  if (order.size > 1 && d < crowd) {
    for (const other of game.units.values()) {
      if (other === u || other.arrived !== order.group) continue;
      if (dist(u.x, u.y, other.x, other.y) < UNITS[u.type].radius + UNITS[other.type].radius + 0.12) {
        u.arrived = order.group;
        return next(u);
      }
    }
  }
  const tc = cellAt(Math.floor(order.x), Math.floor(order.y));
  const reachedEnd = navigate(game, u, `m${order.x},${order.y}`, (c) => c === tc, order.x, order.y, true);
  if (reachedEnd || isStuck(u, d)) {
    u.arrived = order.group;
    next(u);
  }
}

function isStuck(u: Unit, d: number) {
  if (d < u.bestDist - 0.05) {
    u.bestDist = d;
    u.stuck = 0;
    return false;
  }
  return ++u.stuck > TICK_RATE * 1.5;
}

/** Idle or holding: fight what comes in range. Workers only defend themselves when told to. */
function idle(game: Game, u: Unit, hold: boolean) {
  if (u.type === "worker") return;
  const def = UNITS[u.type];
  const range = rangeOf(game.players[u.owner].tech, u.type);
  fightNearby(game, u, hold ? range : range + ACQUIRE_EXTRA, hold);
}

/** Picks up (or keeps) an enemy within `radius` and attacks it. Returns false if there's none. */
function fightNearby(game: Game, u: Unit, radius: number, hold = false): boolean {
  if (u.type === "worker") return false;
  let target = u.target ? targetOf(game, u.target) : null;
  // Keep chasing a picked-up target a little beyond pickup range, then let it go.
  if (target && (edgeDist(u, target) > radius + 2 || !seesTarget(game, u, target))) target = null;
  if (!target) target = acquire(game, u.owner, u.x, u.y, radius + UNITS[u.type].radius);
  u.target = target?.id ?? 0;
  if (!target) return false;
  if (hold && edgeDist(u, target) > rangeOf(game.players[u.owner].tech, u.type)) return false;
  engage(game, u, target, hold);
  return true;
}

type Target = Unit | Building;
const isUnit = (t: Target): t is Unit => "orders" in t;

function targetOf(game: Game, id: number): Target | null {
  return game.units.get(id) ?? game.buildings.get(id) ?? null;
}

function center(t: Target) {
  if (isUnit(t)) return { x: t.x, y: t.y };
  const s = BUILDINGS[t.type].size;
  return { x: t.x + s / 2, y: t.y + s / 2 };
}

/** Gap between a unit's edge and a target's edge. */
function edgeDist(u: { x: number; y: number; type: UnitType }, t: Target) {
  const r = UNITS[u.type].radius;
  if (isUnit(t)) return dist(u.x, u.y, t.x, t.y) - r - UNITS[t.type].radius;
  const s = BUILDINGS[t.type].size;
  return distToRect(u.x, u.y, t.x, t.y, s, s) - r;
}

function seesTarget(game: Game, u: { x: number; y: number }, t: Target) {
  const c = center(t);
  return lineOfSight(game.cells, u.x, u.y, c.x, c.y);
}

/** Nearest enemy worth shooting: armed units first, then workers, then buildings. */
function acquire(game: Game, side: Side, x: number, y: number, radius: number): Target | null {
  let best: Target | null = null;
  let bestScore = Infinity;
  for (const e of game.units.values()) {
    if (e.owner === side) continue;
    const d = dist(x, y, e.x, e.y) - UNITS[e.type].radius;
    if (d > radius) continue;
    const score = d + (e.type === "worker" ? 2 : 0);
    if (score < bestScore && lineOfSight(game.cells, x, y, e.x, e.y)) {
      best = e;
      bestScore = score;
    }
  }
  for (const b of game.buildings.values()) {
    if (b.owner === side || !b.started) continue;
    const s = BUILDINGS[b.type].size;
    const d = distToRect(x, y, b.x, b.y, s, s);
    if (d > radius) continue;
    const score = d + (b.type === "tower" ? 1 : 6);
    if (score < bestScore && lineOfSight(game.cells, x, y, b.x + s / 2, b.y + s / 2)) {
      best = b;
      bestScore = score;
    }
  }
  return best;
}

function engage(game: Game, u: Unit, target: Target, hold = false) {
  const tech = game.players[u.owner].tech;
  const def = { ...UNITS[u.type], range: rangeOf(tech, u.type) };
  if (edgeDist(u, target) <= def.range && (def.range < 1 || seesTarget(game, u, target))) {
    u.path = [];
    u.pathKey = "";
    u.act = 3;
    if (u.cooldown <= 0) {
      u.cooldown = ticks(def.cooldown);
      const damage = damageOf(tech, u.type) + (isUnit(target) ? 0 : def.vsBuilding);
      hit(game, u.id, u.owner, u.type, u.x, u.y, target, damage);
    }
    return;
  }
  if (hold) return;
  const c = center(target);
  const size = isUnit(target) ? 0 : BUILDINGS[target.type].size;
  const goal = isUnit(target)
    ? (cell: number) => dist(cellX(cell) + 0.5, cellY(cell) + 0.5, target.x, target.y) <= Math.max(1, def.range + 0.6)
    : (cell: number) => distToRect(cellX(cell) + 0.5, cellY(cell) + 0.5, target.x, target.y, size, size) <= Math.max(0.55, def.range + 0.4);
  // Moving targets get a fresh path every half second.
  const key = isUnit(target) ? `t${target.id}:${Math.floor(target.x)},${Math.floor(target.y)}` : `t${target.id}`;
  // At the end of the path but still short of range (a crowd, a corner): close in directly.
  if (navigate(game, u, key, goal, c.x, c.y, isUnit(target))) stepToward(game, u, c.x, c.y);
}

function stepToward(game: Game, u: Unit, x: number, y: number) {
  const d = dist(u.x, u.y, x, y);
  if (d < 1e-3) return;
  const s = Math.min(speedOf(game.players[u.owner].tech, u.type) * DT, d);
  u.vx = ((x - u.x) / d) * s;
  u.vy = ((y - u.y) / d) * s;
}

function hit(game: Game, from: number, owner: Side, kind: string, x: number, y: number, target: Target, damage: number) {
  const c = center(target);
  // Armor takes a flat amount off every hit, but a hit always does at least 1.
  target.hp -= isUnit(target) ? Math.max(1, damage - armorOf(game.players[target.owner].tech, target.type)) : damage;
  game.events.push({ k: "hit", from, to: target.id, x, y, tx: c.x, ty: c.y, kind, owner });
  if (game.tick - game.alertTick[target.owner] > TICK_RATE * 8) {
    game.alertTick[target.owner] = game.tick;
    game.events.push({ k: "alert", owner: target.owner, x: c.x, y: c.y });
  }
  if (target.hp > 0) {
    // Hit units that are idle fight back (and workers are told nothing, like SC2).
    if (isUnit(target) && target.type !== "worker" && !target.orders.length && !target.target) target.target = from;
    return;
  }
  // Deaths are settled at the end of the tick, so everything that fights this tick hits at the same time;
  // otherwise whoever happens to be updated first would win even trades.
  if (!game.dying.has(target.id)) game.dying.set(target.id, owner);
}

function reap(game: Game) {
  for (const [id, killer] of game.dying) {
    const target = targetOf(game, id);
    if (!target) continue;
    game.players[killer].killed++;
    game.players[target.owner].lost++;
    if (isUnit(target)) {
      game.units.delete(target.id);
      game.events.push({ k: "die", id: target.id, x: target.x, y: target.y, kind: target.type, owner: target.owner, building: false });
    } else {
      removeBuilding(game, target, true);
    }
  }
  game.dying.clear();
}

function removeBuilding(game: Game, b: Building, died: boolean) {
  unblock(game, b);
  game.buildings.delete(b.id);
  if (died) {
    const s = BUILDINGS[b.type].size;
    game.events.push({ k: "die", id: b.id, x: b.x + s / 2, y: b.y + s / 2, kind: b.type, owner: b.owner, building: true });
  }
  for (const u of game.units.values()) {
    const order = u.orders[0];
    if (order?.k === "build" && order.site === b.id) next(u);
  }
}

// ---------------------------------------------------------------- mining, digging, building

/** Walkable cells touching a solid cell or rectangle are where a worker stands to reach it. */
function touchesRect(cell: number, x: number, y: number, size: number) {
  return distToRect(cellX(cell) + 0.5, cellY(cell) + 0.5, x, y, size, size) <= 0.75;
}

function reaches(u: Unit, x: number, y: number, size: number) {
  return distToRect(u.x, u.y, x, y, size, size) - UNITS[u.type].radius <= REACH;
}

/** At the end of its path but not quite in reach (standing diagonally, say): walk straight at the nearest point. */
function closeIn(game: Game, u: Unit, x: number, y: number, size: number) {
  stepToward(game, u, Math.max(x, Math.min(u.x, x + size)), Math.max(y, Math.min(u.y, y + size)));
}

function gather(game: Game, u: Unit, order: Extract<Order, { k: "gather" | "return" }>) {
  const carry = carryOf(game.players[u.owner].tech, u.carry || "ore");
  const wanted = order.k === "gather" ? order.res : u.carry;
  if (order.k === "return" || (u.carryAmount > 0 && (u.carry !== wanted || u.carryAmount >= carry))) u.phase = "back";
  if (u.phase === "back") {
    if (u.carryAmount === 0) {
      if (order.k === "return") {
        if (u.lastCell >= 0 && isResource(game.cells[u.lastCell])) {
          u.orders[0] = { k: "gather", cell: u.lastCell, res: game.cells[u.lastCell] === ORE ? "ore" : "crystal" };
        } else next(u);
        return;
      }
      u.phase = "go";
      return;
    }
    const hall = nearestHall(game, u);
    if (!hall) return next(u);
    if (reaches(u, hall.x, hall.y, 3)) {
      const player = game.players[u.owner];
      player[u.carry as Resource] += u.carryAmount;
      player.mined += u.carryAmount;
      u.carryAmount = 0;
      u.carry = "";
      u.path = [];
      u.pathKey = "";
      if (order.k === "return") return;
      u.phase = "go";
      return;
    }
    navigate(game, u, `h${hall.id}`, (c) => touchesRect(c, hall.x, hall.y, 3), hall.x + 1.5, hall.y + 1.5, false);
    return;
  }

  if (order.k !== "gather") return;
  const res = order.res;
  if (game.cells[order.cell] !== RESOURCES[res].cell) {
    const replacement = pickResource(game, u, res, order.cell);
    if (replacement < 0) return next(u);
    order.cell = replacement;
    u.path = [];
    u.pathKey = "";
  }
  // Starting a trip: if two others already work this cell, take a quieter one nearby (SC2 workers spread out too).
  if (u.work === 0 && !u.pathKey && minersOn(game, u, order.cell) >= 2) {
    const quieter = pickResource(game, u, res, order.cell);
    if (quieter >= 0 && minersOn(game, u, quieter) < minersOn(game, u, order.cell)) order.cell = quieter;
  }
  const cx = cellX(order.cell);
  const cy = cellY(order.cell);
  if (reaches(u, cx, cy, 1)) {
    u.path = [];
    u.pathKey = "";
    u.act = 1;
    u.lastCell = order.cell;
    if (++u.work >= ticks(RESOURCES[res].mineSeconds)) {
      u.work = 0;
      const take = Math.min(carryOf(game.players[u.owner].tech, res), game.amount[order.cell]);
      game.amount[order.cell] -= take;
      game.dirty.add(order.cell);
      if (game.amount[order.cell] <= 0) game.cells[order.cell] = FLOOR;
      u.carry = res;
      u.carryAmount = take;
      u.phase = "back";
    }
    return;
  }
  u.work = 0;
  const target = order.cell;
  if (navigate(game, u, `g${target}`, (c) => touchesRect(c, cx, cy, 1), cx + 0.5, cy + 0.5, false)) {
    closeIn(game, u, cx, cy, 1);
    // Can't get there: try another cell of the same kind nearby.
    if (isStuck(u, dist(u.x, u.y, cx + 0.5, cy + 0.5))) {
      const other = pickResource(game, u, res, target, target);
      if (other < 0) return next(u);
      order.cell = other;
    }
  }
}

function minersOn(game: Game, u: Unit, cell: number) {
  let n = 0;
  for (const o of game.units.values()) {
    const order = o.orders[0];
    if (o !== u && o.owner === u.owner && order?.k === "gather" && order.cell === cell && o.phase !== "back") n++;
  }
  return n;
}

/** Nearest cell of a resource near `near`, preferring ones fewer miners are using (saturation). */
export function pickResource(game: Game, u: Unit, res: Resource, near: number, exclude = -1): number {
  const kind = RESOURCES[res].cell;
  const nx = cellX(near);
  const ny = cellY(near);
  const load = new Map<number, number>();
  for (const other of game.units.values()) {
    const o = other.orders[0];
    if (other !== u && other.owner === u.owner && o?.k === "gather") load.set(o.cell, (load.get(o.cell) ?? 0) + 1);
  }
  let best = -1;
  let bestScore = Infinity;
  for (let y = Math.max(0, ny - 8); y <= Math.min(H - 1, ny + 8); y++) {
    for (let x = Math.max(0, nx - 8); x <= Math.min(W - 1, nx + 8); x++) {
      const c = cellAt(x, y);
      if (c === exclude || game.cells[c] !== kind || !hasOpenSide(game, c)) continue;
      const score = dist(x, y, nx, ny) + dist(x + 0.5, y + 0.5, u.x, u.y) * 0.3 + (load.get(c) ?? 0) * 3;
      if (score < bestScore || (score === bestScore && sideRank(u.owner, c) < sideRank(u.owner, best))) {
        best = c;
        bestScore = score;
      }
    }
  }
  return best;
}

function hasOpenSide(game: Game, c: number) {
  const x = cellX(c);
  const y = cellY(c);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && inBounds(x + dx, y + dy) && walkable(game, cellAt(x + dx, y + dy))) return true;
  }
  return false;
}

function nearestHall(game: Game, u: Unit): Building | null {
  let best: Building | null = null;
  let bestD = Infinity;
  for (const b of game.buildings.values()) {
    if (b.owner !== u.owner || b.type !== "hall" || !b.complete) continue;
    const d = dist(u.x, u.y, b.x + 1.5, b.y + 1.5);
    if (d < bestD) {
      best = b;
      bestD = d;
    }
  }
  return best;
}

/** Digs one cell. Returns once it's open (or can't be reached). */
function dig(game: Game, u: Unit, cell: number, ownOrder: boolean) {
  if (!isDiggable(game.cells[cell])) {
    game.players[u.owner].marks.delete(cell);
    if (ownOrder) next(u);
    else u.digCell = -1;
    return;
  }
  const cx = cellX(cell);
  const cy = cellY(cell);
  if (reaches(u, cx, cy, 1)) {
    u.path = [];
    u.pathKey = "";
    u.act = 2;
    const power = digOf(game.players[u.owner].tech, u.type) * DT;
    const hp = game.amount[cell] - power;
    game.amount[cell] = Math.max(0, Math.ceil(hp));
    game.dirty.add(cell);
    if (hp <= 0) {
      game.cells[cell] = FLOOR;
      game.amount[cell] = 0;
      for (const p of game.players) p.marks.delete(cell);
      game.events.push({ k: "dug", cell, owner: u.owner });
      if (ownOrder) next(u);
      else u.digCell = -1;
    }
    return;
  }
  if (navigate(game, u, `d${cell}`, (c) => touchesRect(c, cx, cy, 1), cx + 0.5, cy + 0.5, false)) closeIn(game, u, cx, cy, 1);
  if (isStuck(u, dist(u.x, u.y, cx + 0.5, cy + 0.5))) {
    if (ownOrder) next(u);
    else u.digCell = -1;
  }
}

/** Works through the owner's dig marks, nearest reachable first, spreading diggers over the face. */
function digMarks(game: Game, u: Unit) {
  const marks = game.players[u.owner].marks;
  if (u.digCell >= 0 && marks.has(u.digCell)) return dig(game, u, u.digCell, false);
  if (!marks.size) return next(u);
  // Nothing was reachable a moment ago: look again once a second rather than every tick.
  if (u.pathKey === "marks-wait" && game.tick < u.replanTick) return;
  u.digCell = -1;
  u.stuck = 0;
  u.bestDist = Infinity;
  const taken = new Map<number, number>();
  for (const other of game.units.values())
    if (other !== u && other.owner === u.owner && other.digCell >= 0) taken.set(other.digCell, (taken.get(other.digCell) ?? 0) + 1);
  const cellFor = (c: number) => {
    const x = cellX(c);
    const y = cellY(c);
    let pick = -1;
    const sign = u.owner === 0 ? 1 : -1;
    for (let ddy = -1; ddy <= 1; ddy++) {
      for (let ddx = -1; ddx <= 1; ddx++) {
        const dx = ddx * sign;
        const dy = ddy * sign;
        if (!inBounds(x + dx, y + dy)) continue;
        const m = cellAt(x + dx, y + dy);
        if (!marks.has(m) || !isDiggable(game.cells[m])) continue;
        // Orthogonal faces first; a cell already being dug by two others is left to them.
        if ((taken.get(m) ?? 0) >= 2) continue;
        if (pick < 0 || dx === 0 || dy === 0) pick = m;
      }
    }
    return pick;
  };
  let mx = 0;
  let my = 0;
  for (const m of marks) {
    mx += cellX(m);
    my += cellY(m);
  }
  const path = findPath(
    (c) => walkable(game, c),
    u.x,
    u.y,
    (c) => cellFor(c) >= 0,
    mx / marks.size + 0.5,
    my / marks.size + 0.5,
    u.owner === 1,
  );
  if (!path.reached) {
    // Nothing reachable right now; forget marks nobody can get to only if no one is digging.
    if (![...game.units.values()].some((o) => o.owner === u.owner && o.digCell >= 0)) return next(u);
    u.pathKey = "marks-wait";
    u.replanTick = game.tick + TICK_RATE;
    return;
  }
  const stand = path.cells.length ? path.cells[path.cells.length - 1] : cellAt(Math.floor(u.x), Math.floor(u.y));
  u.digCell = cellFor(stand);
  if (u.digCell >= 0) dig(game, u, u.digCell, false);
}

function construct(game: Game, u: Unit, siteId: number) {
  const site = game.buildings.get(siteId);
  if (!site || site.complete) return next(u);
  const size = BUILDINGS[site.type].size;
  if (reaches(u, site.x, site.y, size)) {
    u.path = [];
    u.pathKey = "";
    if (!site.started) {
      if (placementError({ ...game, buildings: new Map() }, site.type, site.x, site.y)) {
        refund(game.players[u.owner], BUILDINGS[site.type].cost);
        game.events.push({ k: "error", owner: u.owner, text: "Couldn't build there" });
        removeBuilding(game, site, false);
        return;
      }
      site.started = true;
      site.hp = Math.ceil(BUILDINGS[site.type].hp * 0.1);
      block(game, site);
    }
    u.act = 4;
    const total = buildTicks(site.type);
    site.progress++;
    site.hp = Math.min(BUILDINGS[site.type].hp, site.hp + (BUILDINGS[site.type].hp * 0.9) / total);
    if (site.progress >= total) {
      site.complete = true;
      site.hp = Math.round(site.hp);
      game.events.push({ k: "built", id: site.id, owner: site.owner, kind: site.type });
      next(u);
    }
    return;
  }
  if (navigate(game, u, `b${site.id}`, (c) => touchesRect(c, site.x, site.y, size), site.x + size / 2, site.y + size / 2, false)) {
    closeIn(game, u, site.x, site.y, size);
  }
  if (isStuck(u, distToRect(u.x, u.y, site.x, site.y, size, size))) next(u);
}

/** A site whose miner was sent elsewhere before it started is dropped and refunded. */
function dropAbandonedSites(game: Game) {
  for (const b of [...game.buildings.values()]) {
    if (b.started) continue;
    let wanted = false;
    for (const u of game.units.values()) if (u.owner === b.owner && u.orders.some((o) => o.k === "build" && o.site === b.id)) wanted = true;
    if (!wanted) {
      refund(game.players[b.owner], BUILDINGS[b.type].cost);
      removeBuilding(game, b, false);
    }
  }
}

function updateBuilding(game: Game, b: Building) {
  if (!b.complete) return;
  const def = BUILDINGS[b.type];
  if (def.damage && def.range) {
    const tech = game.players[b.owner].tech;
    const range = towerRangeOf(tech);
    if (b.cooldown > 0) b.cooldown--;
    else {
      const cx = b.x + def.size / 2;
      const cy = b.y + def.size / 2;
      let best: Unit | null = null;
      let bestD = Infinity;
      for (const e of game.units.values()) {
        if (e.owner === b.owner) continue;
        const d = distToRect(e.x, e.y, b.x, b.y, def.size, def.size) - UNITS[e.type].radius;
        if (d <= range && d < bestD && lineOfSight(game.cells, cx, cy, e.x, e.y)) {
          best = e;
          bestD = d;
        }
      }
      if (best) {
        b.cooldown = ticks(def.cooldown!);
        hit(game, b.id, b.owner, b.type, cx, cy, best, towerDamageOf(tech));
      }
    }
  }
  const item = b.queue[0];
  if (!item) {
    b.blocked = false;
    return;
  }
  if (item.tech) {
    if (++item.progress < researchTicks(item.tech)) return;
    b.queue.shift();
    const player = game.players[b.owner];
    player.tech.add(item.tech);
    if (item.tech === "hide") for (const u of game.units.values()) if (u.owner === b.owner && u.type === "golem") u.hp += 100;
    game.events.push({ k: "researched", owner: b.owner, tech: item.tech });
    return;
  }
  const unitType = item.unit!;
  if (item.progress === 0) {
    const free = supplyMax(game, b.owner) - supplyUsed(game, b.owner);
    if (free < UNITS[unitType].supply) {
      if (!b.blocked) game.events.push({ k: "error", owner: b.owner, text: "Not enough supply: build a hut" });
      b.blocked = true;
      return;
    }
  }
  b.blocked = false;
  if (++item.progress < trainTicks(unitType)) return;
  b.queue.shift();
  const unit = spawnNear(game, b, unitType);
  game.events.push({ k: "trained", id: unit.id, owner: b.owner, kind: unit.type });
  if (b.rallyCell >= 0 && unit.type === "worker" && isResource(game.cells[b.rallyCell])) {
    give(unit, { k: "gather", cell: b.rallyCell, res: game.cells[b.rallyCell] === ORE ? "ore" : "crystal" }, false);
  } else if (b.rallyX >= 0) {
    give(unit, { k: "move", x: b.rallyX, y: b.rallyY, group: game.nextGroup++, size: 1 }, false);
  }
}

/** New units appear on the free cell around the building closest to its rally point. */
function spawnNear(game: Game, b: Building, type: UnitType): Unit {
  const size = BUILDINGS[b.type].size;
  const goalX = b.rallyX >= 0 ? b.rallyX : b.x + size / 2;
  // Without a rally point, units appear on the side facing the middle of the map (below for side 0, above for side 1).
  const goalY = b.rallyY >= 0 ? b.rallyY : b.owner === 0 ? b.y + size + 1 : b.y - 1;
  let best = -1;
  let bestD = Infinity;
  for (let ring = 1; ring <= 4 && best < 0; ring++) {
    for (let y = b.y - ring; y < b.y + size + ring; y++) {
      for (let x = b.x - ring; x < b.x + size + ring; x++) {
        if (!inBounds(x, y) || !walkable(game, cellAt(x, y))) continue;
        const d = dist(x + 0.5, y + 0.5, goalX, goalY);
        if (d < bestD || (d === bestD && sideRank(b.owner, cellAt(x, y)) < sideRank(b.owner, best))) {
          best = cellAt(x, y);
          bestD = d;
        }
      }
    }
  }
  const cell = best < 0 ? cellAt(b.x, b.y + size) : best;
  return spawnUnit(game, b.owner, type, cellX(cell) + 0.5, cellY(cell) + 0.5);
}

function checkWinner(game: Game) {
  const alive = [false, false];
  for (const b of game.buildings.values()) if (b.started) alive[b.owner] = true;
  if (alive[0] && alive[1]) return;
  game.winner = alive[0] ? 0 : alive[1] ? 1 : DRAW;
}

// ---------------------------------------------------------------- movement

const dist = (x0: number, y0: number, x1: number, y1: number) => Math.hypot(x1 - x0, y1 - y0);

/**
 * Walks a unit along a path towards a goal, replanning when the goal changes or every second and a half.
 * `exact` adds (hx, hy) itself as the final waypoint. Returns true once the path is used up.
 */
function navigate(game: Game, u: Unit, key: string, isGoal: (c: number) => boolean, hx: number, hy: number, exact: boolean): boolean {
  if (u.pathKey !== key || game.tick >= u.replanTick) {
    u.pathKey = key;
    u.replanTick = game.tick + Math.round(TICK_RATE * 1.5);
    u.path = planPath(game, u, isGoal, hx, hy, exact);
    u.pathAt = 0;
  }
  return follow(game, u);
}

/** Path waypoints (cell centres, smoothed) towards a goal. Exported for client prediction. */
export function planPath(
  game: Pick<Game, "cells" | "blocked">,
  u: { x: number; y: number; owner?: number },
  isGoal: (c: number) => boolean,
  hx: number,
  hy: number,
  exact: boolean,
): number[] {
  const startCell = cellAt(Math.floor(u.x), Math.floor(u.y));
  if (isGoal(startCell)) return exact ? [hx, hy] : [];
  const result = findPath((c) => walkable(game, c), u.x, u.y, isGoal, hx, hy, u.owner === 1);
  const pts: number[] = [];
  for (const c of result.cells) pts.push(cellX(c) + 0.5, cellY(c) + 0.5);
  if (exact && result.reached) {
    if (pts.length) pts.splice(pts.length - 2, 2);
    pts.push(hx, hy);
  }
  return pts;
}

/** Moves along the path at full speed. Returns true when there's nothing left to follow. */
function follow(game: Game, u: Unit): boolean {
  const def = UNITS[u.type];
  const path = u.path;
  while (u.pathAt < path.length && dist(u.x, u.y, path[u.pathAt], path[u.pathAt + 1]) < 0.12) u.pathAt += 2;
  // Skip waypoints that can be walked to directly, so units move in straight lines, not grid steps.
  for (let n = 0; n < 3 && u.pathAt + 2 < path.length; n++) {
    if (!clearWalk(game, u.x, u.y, path[u.pathAt + 2], path[u.pathAt + 3], def.radius)) break;
    u.pathAt += 2;
  }
  if (u.pathAt >= path.length) return true;
  const tx = path[u.pathAt];
  const ty = path[u.pathAt + 1];
  const d = dist(u.x, u.y, tx, ty);
  const s = Math.min(speedOf(game.players[u.owner].tech, u.type) * DT, d);
  u.vx = ((tx - u.x) / d) * s;
  u.vy = ((ty - u.y) / d) * s;
  return false;
}

/** True if a circle of radius r can slide straight from one point to another without touching a solid cell. */
export function clearWalk(game: Pick<Game, "cells" | "blocked">, x0: number, y0: number, x1: number, y1: number, r: number) {
  const d = dist(x0, y0, x1, y1);
  const steps = Math.ceil(d / 0.25);
  for (let s = 1; s <= steps; s++) {
    const x = x0 + ((x1 - x0) * s) / steps;
    const y = y0 + ((y1 - y0) * s) / steps;
    for (const [ox, oy] of [
      [-r, -r],
      [r, -r],
      [-r, r],
      [r, r],
    ]) {
      const cx = Math.floor(x + ox);
      const cy = Math.floor(y + oy);
      if (!inBounds(cx, cy) || !walkable(game, cellAt(cx, cy))) return false;
    }
  }
  return true;
}

const busyMining = (u: Unit) => u.type === "worker" && (u.orders[0]?.k === "gather" || u.orders[0]?.k === "return");

/** Pushes overlapping units apart and out of walls. Movers shove idle friends aside; mining miners pass through each other. */
function separate(game: Game) {
  const pushes = new Map<Unit, { x: number; y: number }>();
  const addPush = (u: Unit, x: number, y: number) => {
    const p = pushes.get(u);
    if (p) {
      p.x += x;
      p.y += y;
    } else pushes.set(u, { x, y });
  };
  const buckets = new Map<number, Unit[]>();
  for (const u of game.units.values()) {
    const key = Math.floor(u.x) + Math.floor(u.y) * W;
    let list = buckets.get(key);
    if (!list) buckets.set(key, (list = []));
    list.push(u);
  }
  for (const u of game.units.values()) {
    const ra = UNITS[u.type].radius;
    const bx = Math.floor(u.x);
    const by = Math.floor(u.y);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = buckets.get(bx + dx + (by + dy) * W);
        if (!list) continue;
        for (const o of list) {
          if (o.id <= u.id) continue;
          if (busyMining(u) && busyMining(o)) continue;
          const rb = UNITS[o.type].radius;
          let ddx = o.x - u.x;
          let ddy = o.y - u.y;
          let d = Math.hypot(ddx, ddy);
          const overlap = ra + rb - d;
          if (overlap <= 0) continue;
          if (d < 1e-4) {
            // Exactly on top of each other: split along a direction derived from the ids.
            ddx = Math.cos(u.id + o.id);
            ddy = Math.sin(u.id + o.id);
            d = 1;
          }
          const nx = ddx / d;
          const ny = ddy / d;
          const uMoving = u.vx !== 0 || u.vy !== 0;
          const oMoving = o.vx !== 0 || o.vy !== 0;
          let share = 0.5;
          if (u.owner === o.owner && uMoving !== oMoving) share = uMoving ? 0.15 : 0.85;
          const push = Math.min(overlap, 0.2);
          // Collected and applied together below, so the result doesn't depend on the order pairs are visited.
          addPush(u, -nx * push * share, -ny * push * share);
          addPush(o, nx * push * (1 - share), ny * push * (1 - share));
        }
      }
    }
  }
  for (const [u, p] of pushes) {
    u.x += p.x;
    u.y += p.y;
  }
  for (const u of game.units.values()) pushOutOfWalls(game, u);
}

/** Resolves a unit's circle against the solid cells around it. */
export function pushOutOfWalls(game: Pick<Game, "cells" | "blocked">, u: { x: number; y: number; type: UnitType; owner?: number }) {
  const r = UNITS[u.type].radius;
  const sign = u.owner === 1 ? -1 : 1;
  for (let pass = 0; pass < 2; pass++) {
    const cx = Math.floor(u.x);
    const cy = Math.floor(u.y);
    // Inside a solid cell (a building just went up, or rock appeared): move to the nearest open cell.
    if (!inBounds(cx, cy) || !walkable(game, cellAt(cx, cy))) {
      const open = nearestWalkable(game, u.x, u.y);
      if (open >= 0) {
        u.x = cellX(open) + 0.5;
        u.y = cellY(open) + 0.5;
      }
      continue;
    }
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const dx = ox * sign;
        const dy = oy * sign;
        if (!dx && !dy) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (inBounds(x, y) && walkable(game, cellAt(x, y))) continue;
        const px = Math.max(x, Math.min(u.x, x + 1));
        const py = Math.max(y, Math.min(u.y, y + 1));
        const ddx = u.x - px;
        const ddy = u.y - py;
        const d = Math.hypot(ddx, ddy);
        if (d >= r || d < 1e-6) continue;
        u.x = px + (ddx / d) * r;
        u.y = py + (ddy / d) * r;
      }
    }
  }
}

function nearestWalkable(game: Pick<Game, "cells" | "blocked">, x: number, y: number): number {
  let best = -1;
  let bestD = Infinity;
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  for (let ry = -4; ry <= 4; ry++) {
    for (let rx = -4; rx <= 4; rx++) {
      if (!inBounds(cx + rx, cy + ry)) continue;
      const c = cellAt(cx + rx, cy + ry);
      if (!walkable(game, c)) continue;
      const d = dist(x, y, cx + rx + 0.5, cy + ry + 0.5);
      if (d < bestD) {
        best = c;
        bestD = d;
      }
    }
  }
  return best;
}
