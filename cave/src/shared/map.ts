// The cave grid: generation, cell helpers, line of sight and pathfinding.
// Shared by server and client, so the client can predict paths the server will take.
import { BEDROCK, CELL_COUNT, CRYSTAL, DIG_HP, DIRT, FLOOR, H, ORE, RESOURCES, ROCK, W } from "./defs";

export const cellAt = (x: number, y: number) => y * W + x;
export const cellX = (i: number) => i % W;
export const cellY = (i: number) => Math.floor(i / W);
export const inBounds = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H;
/** The cell opposite this one; the map is the same after turning it 180°. */
export const mirrorCell = (i: number) => CELL_COUNT - 1 - i;
/** Orders cells the same way from either side's corner, for tie-breaking that doesn't favour one player. */
export const sideRank = (side: number, i: number) => (side === 0 ? i : CELL_COUNT - 1 - i);
export const isDiggable = (kind: number) => kind === DIRT || kind === ROCK;
export const isResource = (kind: number) => kind === ORE || kind === CRYSTAL;

/** Top-left cell of each side's starting hall (3×3). */
export function hallSpot(side: number) {
  return side === 0 ? { x: 9, y: 9 } : { x: W - 12, y: H - 12 };
}

/** Seeded PRNG (mulberry32). */
export function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface MapData {
  cells: Uint8Array;
  amount: Uint16Array;
}

/** Builds a symmetric cave: two starting chambers in opposite corners, a pocket base each, a crystal pocket in the middle. */
export function generateMap(seed: number): MapData {
  const random = makeRng(seed);
  const cells = new Uint8Array(CELL_COUNT);
  const amount = new Uint16Array(CELL_COUNT);
  const set = (x: number, y: number, kind: number, value = 0) => {
    if (!inBounds(x, y)) return;
    const i = cellAt(x, y);
    for (const c of [i, mirrorCell(i)]) {
      cells[c] = kind;
      amount[c] = kind === DIRT || kind === ROCK ? DIG_HP[kind] : value;
    }
  };
  const circle = (cx: number, cy: number, r: number, fn: (x: number, y: number, d: number) => void) => {
    for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) {
      for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d <= r && inBounds(x, y)) fn(x, y, d);
      }
    }
  };

  // Value noise decides soft dirt versus hard rock.
  const step = 6;
  const gw = Math.ceil(W / step) + 2;
  const lattice = Array.from({ length: gw * (Math.ceil(H / step) + 2) }, () => random());
  const noise = (x: number, y: number) => {
    const gx = x / step;
    const gy = y / step;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const v = (a: number, b: number) => lattice[b * gw + a];
    const top = v(x0, y0) * (1 - fx) + v(x0 + 1, y0) * fx;
    const bottom = v(x0, y0 + 1) * (1 - fx) + v(x0 + 1, y0 + 1) * fx;
    return top * (1 - fy) + bottom * fy;
  };

  const hall = hallSpot(0);
  const hc = { x: hall.x + 1.5, y: hall.y + 1.5 };
  const nc = { x: hc.x, y: hc.y + 17 };
  const mc = { x: W / 2, y: H / 2 };
  for (let i = 0; i < CELL_COUNT / 2; i++) {
    const x = cellX(i);
    const y = cellY(i);
    const nearBase = Math.min(Math.hypot(x - hc.x, y - hc.y), Math.hypot(x - nc.x, y - nc.y)) < 13 ? 0.2 : 0;
    set(x, y, noise(x, y) - nearBase < 0.5 ? DIRT : ROCK);
  }

  const farFromBases = (x: number, y: number, gap: number) =>
    [hc, nc, mc].every((p) => Math.hypot(x - p.x, y - p.y) > gap) && [hc, nc].every((p) => Math.hypot(W - x - p.x, H - y - p.y) > gap);
  const randomSpot = (gap: number) => {
    for (let tries = 0; tries < 200; tries++) {
      const x = 3 + random() * (W - 6);
      const y = 3 + random() * (H - 6);
      if (farFromBases(x, y, gap)) return { x, y };
    }
    return null;
  };

  // Small open caves, unbreakable pillars and lone ore veins, each mirrored.
  for (let n = 0; n < 7; n++) {
    const spot = randomSpot(10);
    if (spot) circle(spot.x, spot.y, 1.6 + random() * 1.6, (x, y) => set(x, y, FLOOR));
  }
  for (let n = 0; n < 5; n++) {
    const spot = randomSpot(9);
    if (spot) circle(spot.x, spot.y, 0.8 + random(), (x, y) => set(x, y, BEDROCK));
  }
  for (let n = 0; n < 5; n++) {
    const spot = randomSpot(8);
    if (spot) set(Math.floor(spot.x), Math.floor(spot.y), ORE, RESOURCES.ore.vein);
  }

  // Resource cells ring a base; the cell between each one and the hall is opened so miners can reach it.
  const ring = (c: { x: number; y: number }, r: number, from: number, to: number, kind: number, value: number) => {
    for (let a = from; a <= to; a += 9) {
      const rad = (a * Math.PI) / 180;
      const x = Math.floor(c.x + r * Math.cos(rad));
      const y = Math.floor(c.y + r * Math.sin(rad));
      set(x, y, kind, value);
      const ix = Math.floor(c.x + (r - 1) * Math.cos(rad));
      const iy = Math.floor(c.y + (r - 1) * Math.sin(rad));
      if (cells[cellAt(ix, iy)] !== ORE && cells[cellAt(ix, iy)] !== CRYSTAL) set(ix, iy, FLOOR);
    }
  };

  // Main chamber, a little off the hall towards the middle of the map.
  const toMid = Math.hypot(mc.x - hc.x, mc.y - hc.y);
  const chamber = { x: hc.x + ((mc.x - hc.x) / toMid) * 2.5, y: hc.y + ((mc.y - hc.y) / toMid) * 2.5 };
  circle(chamber.x, chamber.y, 7.6, (x, y) => {
    if (Math.hypot(x + 0.5 - chamber.x, y + 0.5 - chamber.y) < 7 + random() * 0.6) set(x, y, FLOOR);
  });
  circle(hc.x, hc.y, 4.6, (x, y) => set(x, y, FLOOR));
  ring(hc, 5.6, 180, 270, ORE, RESOURCES.ore.main);
  ring(hc, 5.8, 128, 146, CRYSTAL, RESOURCES.crystal.main);
  ring(hc, 5.8, 304, 322, CRYSTAL, RESOURCES.crystal.main);

  // Pocket base below the main, behind a few cells of dirt.
  circle(nc.x, nc.y, 5, (x, y) => set(x, y, FLOOR));
  ring(nc, 4.4, 150, 210, ORE, RESOURCES.ore.natural);
  ring(nc, 4.4, 82, 98, CRYSTAL, RESOURCES.crystal.natural);
  circle(hc.x, (hc.y + nc.y) / 2 + 1, 2.2, (x, y) => cells[cellAt(x, y)] === ROCK && set(x, y, DIRT));

  // Crystal pocket in the middle.
  circle(mc.x, mc.y, 4.6, (x, y) => set(x, y, FLOOR));
  for (const [x, y] of [
    [34, 23],
    [35, 23],
    [35, 22],
  ]) {
    set(x, y, CRYSTAL, RESOURCES.crystal.center);
  }

  for (let x = 0; x < W; x++) {
    set(x, 0, BEDROCK);
  }
  for (let y = 0; y < H; y++) {
    set(0, y, BEDROCK);
  }
  return { cells, amount };
}

// ---------------------------------------------------------------- line of sight

/** True if nothing solid lies on the straight line between two points (the end cells themselves don't count). */
export function lineOfSight(cells: Uint8Array, x0: number, y0: number, x1: number, y1: number): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 2);
  const startCell = cellAt(Math.floor(x0), Math.floor(y0));
  const endCell = cellAt(Math.floor(x1), Math.floor(y1));
  for (let s = 1; s < steps; s++) {
    const px = x0 + (dx * s) / steps;
    const py = y0 + (dy * s) / steps;
    // A point exactly on a cell border touches the cells on both sides. Checking both keeps sight lines
    // the same for both players; plain Math.floor would favour looking towards +x and +y.
    const xa = Math.floor(px - 1e-9);
    const xb = Math.floor(px + 1e-9);
    const ya = Math.floor(py - 1e-9);
    const yb = Math.floor(py + 1e-9);
    for (const x of xa === xb ? [xa] : [xa, xb]) {
      for (const y of ya === yb ? [ya] : [ya, yb]) {
        if (!inBounds(x, y)) return false;
        const c = cellAt(x, y);
        if (c !== startCell && c !== endCell && cells[c] !== FLOOR) return false;
      }
    }
  }
  return true;
}

/** Marks every cell seen from (x, y) within radius r. Walls are seen but block what lies behind them. */
export function addVision(cells: Uint8Array, seen: Uint8Array, x: number, y: number, r: number) {
  const r2 = r * r;
  const minX = Math.max(0, Math.floor(x - r));
  const maxX = Math.min(W - 1, Math.floor(x + r));
  const minY = Math.max(0, Math.floor(y - r));
  const maxY = Math.min(H - 1, Math.floor(y + r));
  for (let cy = minY; cy <= maxY; cy++) {
    for (let cx = minX; cx <= maxX; cx++) {
      const i = cy * W + cx;
      if (seen[i]) continue;
      const tx = cx + 0.5;
      const ty = cy + 0.5;
      if ((tx - x) * (tx - x) + (ty - y) * (ty - y) > r2) continue;
      if (lineOfSight(cells, x, y, tx, ty)) seen[i] = 1;
    }
  }
}

// ---------------------------------------------------------------- pathfinding

const NEIGHBORS = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
] as const;

const gScore = new Float64Array(CELL_COUNT);
const cameFrom = new Int32Array(CELL_COUNT);
const stamp = new Uint32Array(CELL_COUNT);
const closed = new Uint32Array(CELL_COUNT);
let search = 0;

/** Binary heap of cells ordered by f score. */
export class Heap {
  items: number[] = [];
  scores: number[] = [];
  push(item: number, score: number) {
    const { items, scores } = this;
    let i = items.length;
    items.push(item);
    scores.push(score);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (scores[p] <= score) break;
      items[i] = items[p];
      scores[i] = scores[p];
      i = p;
    }
    items[i] = item;
    scores[i] = score;
  }
  pop(): number {
    const { items, scores } = this;
    const top = items[0];
    const lastItem = items.pop()!;
    const lastScore = scores.pop()!;
    if (items.length) {
      let i = 0;
      const n = items.length;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && scores[r] < scores[l] ? r : l;
        if (scores[c] >= lastScore) break;
        items[i] = items[c];
        scores[i] = scores[c];
        i = c;
      }
      items[i] = lastItem;
      scores[i] = lastScore;
    }
    return top;
  }
  get size() {
    return this.items.length;
  }
}

export interface PathResult {
  /** Cells to walk through, excluding the start. */
  cells: number[];
  /** False if the goal can't be reached; the path then leads as close as possible. */
  reached: boolean;
}

/**
 * A* over walkable cells, 8 directions without cutting corners.
 * `isGoal` decides where the path may end; (hx, hy) is the point the heuristic aims for.
 */
export function findPath(
  walkable: (i: number) => boolean,
  sx: number,
  sy: number,
  isGoal: (i: number) => boolean,
  hx: number,
  hy: number,
  /** Search the neighbours in mirrored order (side 1), so both players get mirror-image paths. */
  flip = false,
): PathResult {
  search++;
  const sign = flip ? -1 : 1;
  const start = cellAt(Math.max(0, Math.min(W - 1, Math.floor(sx))), Math.max(0, Math.min(H - 1, Math.floor(sy))));
  const h = (i: number) => {
    const dx = Math.abs(cellX(i) + 0.5 - hx);
    const dy = Math.abs(cellY(i) + 0.5 - hy);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  const open = new Heap();
  gScore[start] = 0;
  cameFrom[start] = -1;
  stamp[start] = search;
  open.push(start, h(start));
  let best = start;
  let bestH = h(start);
  let found = -1;
  while (open.size) {
    const current = open.pop();
    if (closed[current] === search) continue;
    closed[current] = search;
    if (isGoal(current)) {
      found = current;
      break;
    }
    const ch = h(current);
    if (ch < bestH || (ch === bestH && gScore[current] < gScore[best])) {
      best = current;
      bestH = ch;
    }
    const x = cellX(current);
    const y = cellY(current);
    for (const [ndx, ndy, cost] of NEIGHBORS) {
      const dx = ndx * sign;
      const dy = ndy * sign;
      const nx = x + dx;
      const ny = y + dy;
      if (!inBounds(nx, ny)) continue;
      const n = ny * W + nx;
      if (!walkable(n)) continue;
      if (dx && dy && (!walkable(y * W + nx) || !walkable(ny * W + x))) continue;
      const g = gScore[current] + cost;
      if (stamp[n] === search && g >= gScore[n]) continue;
      stamp[n] = search;
      gScore[n] = g;
      cameFrom[n] = current;
      open.push(n, g + h(n) * 1.001);
    }
  }
  const end = found === -1 ? best : found;
  const cells: number[] = [];
  for (let c = end; c !== start && c !== -1; c = cameFrom[c]) cells.push(c);
  cells.reverse();
  return { cells, reached: found !== -1 };
}

/** Distance from a point to the nearest point of an axis-aligned rectangle (0 inside). */
export function distToRect(px: number, py: number, x: number, y: number, w: number, h: number) {
  const dx = Math.max(x - px, 0, px - (x + w));
  const dy = Math.max(y - py, 0, py - (y + h));
  return Math.hypot(dx, dy);
}
