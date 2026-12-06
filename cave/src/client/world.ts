// The client's view of the match: smoothed unit positions, own-unit prediction, fog of war,
// and optimistic bookkeeping for commands the server hasn't confirmed yet.
import {
  BUILDINGS,
  type BuildingType,
  CELL_COUNT,
  type Cost,
  FLOOR,
  H,
  TICK_RATE,
  UNITS,
  type TechId,
  speedOf,
  type UnitType,
  W,
  addVision,
  clearWalk,
  cellAt,
  inBounds,
  planPath,
} from "../shared/sim";
import type { BuildingState, CaveState, PlayerState, UnitState } from "../shared/state";

export interface UnitView {
  id: number;
  owner: number;
  type: UnitType;
  /** Latest server position and the one before it, with when they arrived. */
  sx: number;
  sy: number;
  px: number;
  py: number;
  sampleTime: number;
  sampleTick: number;
  prevTick: number;
  /** What's drawn. */
  x: number;
  y: number;
  facing: number;
  /** Seconds since this unit last attacked, for the lunge animation. */
  swing: number;
  state: UnitState;
}

interface Prediction {
  seq: number;
  /** Polyline starting at the unit's position when the command was given. */
  pts: number[];
  start: number;
  speed: number;
  /** Total length of the path, in cells. */
  length: number;
}

interface Pending {
  seq: number;
  time: number;
  cost?: Cost;
  /** A unit type or an upgrade id queued at a building. */
  train?: { building: number; unit: string };
  site?: { type: BuildingType; x: number; y: number };
  marks?: number[];
  rally?: { buildings: number[]; x: number; y: number };
}

/** A building as last seen through the fog. */
export interface Ghost {
  id: number;
  owner: number;
  type: BuildingType;
  x: number;
  y: number;
}

const PREDICTION_TIMEOUT = 1500;
const PENDING_TIMEOUT = 3000;

export class World {
  side = -1;
  spectator = false;
  /** Whose eyes a spectator watches through: -1 sees everything, 0 or 1 sees what that player sees. */
  watch = -1;
  units = new Map<number, UnitView>();
  /** Terrain as this player knows it: live where they can see, remembered elsewhere. */
  cells = new Uint8Array(CELL_COUNT);
  amount = new Uint16Array(CELL_COUNT);
  blocked = new Int32Array(CELL_COUNT);
  /** The server's terrain right now (including what's hidden by fog), copied once per patch. */
  live = new Uint8Array(CELL_COUNT);
  liveAmount = new Uint16Array(CELL_COUNT);
  visible = new Uint8Array(CELL_COUNT);
  explored = new Uint8Array(CELL_COUNT);
  ghosts = new Map<number, Ghost>();
  /** Bumped when known terrain changes so the renderer can redraw. */
  terrainVersion = 0;
  changedCells: number[] = [];
  private lastTick = -1;
  private visionAt = 0;
  private haveMap = false;
  private predictions = new Map<number, Prediction>();
  pending: Pending[] = [];
  /** Own finished upgrades, for predicting with the right speed. */
  techs = new Set<TechId>();
  seq = 0;

  /** The side whose vision is shown, or -1 for everything. */
  get viewSide() {
    return this.spectator ? this.watch : this.side;
  }

  setWatch(side: number) {
    if (side === this.watch) return;
    this.watch = side;
    // Switching eyes: start from the true map, fully explored, and let the next vision pass fog it.
    this.cells.set(this.live);
    this.amount.set(this.liveAmount);
    this.explored.fill(1);
    this.ghosts.clear();
    this.terrainVersion++;
    this.visionAt = 0;
  }

  reset() {
    this.watch = -1;
    this.units.clear();
    this.ghosts.clear();
    this.predictions.clear();
    this.pending = [];
    this.lastTick = -1;
    this.haveMap = false;
    this.visible.fill(0);
    this.explored.fill(0);
    this.seq = 0;
  }

  me(state: CaveState): PlayerState | undefined {
    return this.side < 0 ? undefined : [...state.players].find((p) => p.side === this.side);
  }

  /** Called every frame with the live state. */
  update(state: CaveState, now: number, dt: number) {
    if (state.cells.length !== CELL_COUNT) return;
    const newPatch = state.tick !== this.lastTick;
    if (newPatch || !this.haveMap) {
      let i = 0;
      for (const v of state.cells) this.live[i++] = v;
      i = 0;
      for (const v of state.amount) this.liveAmount[i++] = v;
    }
    if (!this.haveMap) {
      this.cells.set(this.live);
      this.amount.set(this.liveAmount);
      this.haveMap = true;
      this.terrainVersion++;
    }
    const me = this.me(state);
    this.techs = new Set((me ? [...me.tech] : []) as TechId[]);
    const ack = me?.ack ?? 0;
    this.pending = this.pending.filter((p) => p.seq > ack && now - p.time < PENDING_TIMEOUT);

    // Blocked cells from started buildings, for local pathing.
    this.blocked.fill(0);
    for (const b of state.buildings.values()) {
      if (!b.started) continue;
      const s = BUILDINGS[b.type as BuildingType].size;
      for (let y = b.y; y < b.y + s; y++) for (let x = b.x; x < b.x + s; x++) this.blocked[cellAt(x, y)] = b.id;
    }

    const seen = new Set<number>();
    for (const s of state.units.values()) {
      seen.add(s.id);
      let u = this.units.get(s.id);
      if (!u) {
        u = {
          id: s.id,
          owner: s.owner,
          type: s.type as UnitType,
          sx: s.x,
          sy: s.y,
          px: s.x,
          py: s.y,
          sampleTime: now,
          sampleTick: state.tick,
          prevTick: state.tick - 1,
          x: s.x,
          y: s.y,
          facing: s.owner === 0 ? Math.PI / 4 : (-3 * Math.PI) / 4,
          swing: 9,
          state: s,
        };
        this.units.set(s.id, u);
      }
      u.state = s;
      u.swing += dt;
      if (newPatch && (s.x !== u.sx || s.y !== u.sy || state.tick - u.sampleTick > 2)) {
        u.px = u.sx;
        u.py = u.sy;
        u.prevTick = u.sampleTick;
        u.sx = s.x;
        u.sy = s.y;
        u.sampleTick = state.tick;
        u.sampleTime = now;
      }
      this.place(u, ack, now, dt);
    }
    for (const id of this.units.keys()) {
      if (!seen.has(id)) {
        this.units.delete(id);
        this.predictions.delete(id);
      }
    }
    this.lastTick = state.tick;

    if (now - this.visionAt > 100) {
      this.visionAt = now;
      this.updateVision(state);
    }
  }

  /** Where to draw a unit: along its predicted path, else following the server with a little extrapolation. */
  private place(u: UnitView, ack: number, now: number, dt: number) {
    const pred = this.predictions.get(u.id);
    if (pred) {
      // Unconfirmed: keep predicting, but not forever (a lost or refused command).
      if (ack < pred.seq) {
        if (now - pred.start > PREDICTION_TIMEOUT) this.predictions.delete(u.id);
      } else if (!pred.speed || !this.serverFollows(u, pred, now)) {
        // Confirmed, and the server has gone its own way (or the order was stop/hold): hand over smoothly.
        this.predictions.delete(u.id);
      }
      // Otherwise the server walks the same path a little behind (by the network delay); keep drawing the
      // prediction so the unit never moves backwards, until the server catches up at the end.
    }
    let tx: number;
    let ty: number;
    let smoothing = 18;
    const live = this.predictions.get(u.id);
    if (live) {
      [tx, ty] = alongPath(live.pts, ((now - live.start) / 1000) * live.speed);
      smoothing = 40;
    } else {
      const ticks = Math.max(1, u.sampleTick - u.prevTick);
      const vx = (u.sx - u.px) / ticks;
      const vy = (u.sy - u.py) / ticks;
      // Moving units are shown where they are about now (≤ one patch ahead); a big jump is a teleport.
      const ahead = Math.min(1, ((now - u.sampleTime) / 1000) * TICK_RATE);
      const fresh = u.sampleTick - u.prevTick <= 3;
      tx = u.sx + (fresh ? vx * ahead : 0);
      ty = u.sy + (fresh ? vy * ahead : 0);
    }
    const dx = tx - u.x;
    const dy = ty - u.y;
    if (dx * dx + dy * dy > 9) {
      u.x = tx;
      u.y = ty;
    } else {
      const k = 1 - Math.exp(-dt * smoothing);
      u.x += dx * k;
      u.y += dy * k;
    }
    if (dx * dx + dy * dy > 0.0004) u.facing = Math.atan2(dy, dx);
  }

  /** Starts moving own units right away along the path the server will most likely take. */
  predict(
    seq: number,
    unitIds: number[],
    goal: (u: UnitView) => { isGoal: (c: number) => boolean; x: number; y: number; exact: boolean } | null,
    now: number,
  ) {
    for (const id of unitIds) {
      const u = this.units.get(id);
      if (!u) continue;
      const g = goal(u);
      if (!g) {
        // Stop and hold: freeze where it's drawn until the server agrees.
        this.predictions.set(id, { seq, pts: [u.x, u.y], start: now, speed: 0, length: 0 });
        continue;
      }
      const all = this.straighten([u.x, u.y, ...planPath(this, u, g.isGoal, g.x, g.y, g.exact)], UNITS[u.type].radius);
      this.predictions.set(id, { seq, pts: all, start: now, speed: speedOf(this.techs, u.type), length: pathLength(all) });
    }
  }

  /** Skips waypoints that can be walked to directly, the way units cut corners on the server. */
  private straighten(pts: number[], r: number) {
    const out = [pts[0], pts[1]];
    let i = 0;
    while (i + 2 < pts.length) {
      let j = pts.length - 2;
      while (j > i + 2 && !clearWalk(this, pts[i], pts[i + 1], pts[j], pts[j + 1], r)) j -= 2;
      out.push(pts[j], pts[j + 1]);
      i = j;
    }
    return out;
  }

  /** True while the server's unit is still on the predicted path and hasn't reached where the prediction is drawn. */
  private serverFollows(u: UnitView, pred: Prediction, now: number) {
    const travelled = ((now - pred.start) / 1000) * pred.speed;
    if (now - pred.start > (pred.length / Math.max(0.1, pred.speed)) * 1000 + PREDICTION_TIMEOUT) return false;
    if (distToPath(pred.pts, u.sx, u.sy) > 0.9) return false;
    if (travelled >= pred.length) {
      const ex = pred.pts[pred.pts.length - 2];
      const ey = pred.pts[pred.pts.length - 1];
      return Math.hypot(u.sx - ex, u.sy - ey) > 0.35;
    }
    return true;
  }

  isPredicted(id: number) {
    return this.predictions.has(id);
  }

  /** Resources minus what unconfirmed commands will spend. */
  wallet(state: CaveState) {
    const me = this.me(state);
    let ore = me?.ore ?? 0;
    let crystal = me?.crystal ?? 0;
    for (const p of this.pending) {
      ore -= p.cost?.ore ?? 0;
      crystal -= p.cost?.crystal ?? 0;
    }
    return { ore, crystal };
  }

  private updateVision(state: CaveState) {
    const seen = this.visible;
    seen.fill(0);
    let changed = false;
    const side = this.viewSide;
    if (side < 0) {
      seen.fill(1);
    } else {
      for (const u of this.units.values()) {
        if (u.owner === side) addVision(this.live, seen, u.x, u.y, UNITS[u.type].vision);
      }
      for (const b of state.buildings.values()) {
        if (b.owner !== side) continue;
        const def = BUILDINGS[b.type as BuildingType];
        const r = b.complete ? def.vision : 4;
        addVision(this.live, seen, b.x + def.size / 2, b.y + def.size / 2, r);
      }
    }
    this.changedCells = [];
    for (let c = 0; c < CELL_COUNT; c++) {
      if (!seen[c]) continue;
      this.explored[c] = 1;
      const kind = this.live[c];
      const amount = this.liveAmount[c];
      if (this.cells[c] !== kind || this.amount[c] !== amount) {
        this.cells[c] = kind;
        this.amount[c] = amount;
        this.changedCells.push(c);
        changed = true;
      }
    }
    if (changed) this.terrainVersion++;
    // Remember enemy buildings seen; forget ones whose spot is seen empty.
    for (const b of state.buildings.values()) {
      if (b.owner === side || !b.started) continue;
      if (this.buildingVisible(b)) this.ghosts.set(b.id, { id: b.id, owner: b.owner, type: b.type as BuildingType, x: b.x, y: b.y });
    }
    for (const g of [...this.ghosts.values()]) {
      if (this.visible[cellAt(g.x, g.y)] && !state.buildings.has(String(g.id))) this.ghosts.delete(g.id);
    }
  }

  unitVisible(u: { x: number; y: number; owner: number }) {
    if (this.viewSide < 0 || u.owner === this.viewSide) return true;
    const x = Math.floor(u.x);
    const y = Math.floor(u.y);
    return inBounds(x, y) && this.visible[cellAt(x, y)] === 1;
  }

  buildingVisible(b: Pick<BuildingState, "x" | "y" | "type" | "owner">) {
    if (this.viewSide < 0 || b.owner === this.viewSide) return true;
    const s = BUILDINGS[b.type as BuildingType].size;
    for (let y = b.y; y < b.y + s; y++) for (let x = b.x; x < b.x + s; x++) if (this.visible[cellAt(x, y)]) return true;
    return false;
  }

  /** Placement check against known terrain plus unconfirmed sites. */
  canPlace(state: CaveState, type: BuildingType, x: number, y: number): string | null {
    const size = BUILDINGS[type].size;
    if (!inBounds(x, y) || !inBounds(x + size - 1, y + size - 1)) return "Can't build there";
    const sites: { type: BuildingType; x: number; y: number }[] = [];
    for (const b of state.buildings.values()) sites.push({ type: b.type as BuildingType, x: b.x, y: b.y });
    for (const p of this.pending) if (p.site) sites.push(p.site);
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        const c = cellAt(x + dx, y + dy);
        if (this.cells[c] !== FLOOR) return "Clear the rock first";
      }
    }
    for (const s of sites) {
      const ss = BUILDINGS[s.type].size;
      if (x < s.x + ss && s.x < x + size && y < s.y + ss && s.y < y + size) return "Something is in the way";
    }
    return null;
  }
}

function pathLength(pts: number[]) {
  let d = 0;
  for (let i = 2; i < pts.length; i += 2) d += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
  return d;
}

/** Distance from a point to the nearest point of a polyline. */
function distToPath(pts: number[], x: number, y: number) {
  if (pts.length < 4) return Math.hypot(x - pts[0], y - pts[1]);
  let best = Infinity;
  for (let i = 2; i < pts.length; i += 2) {
    const ax = pts[i - 2];
    const ay = pts[i - 1];
    const bx = pts[i];
    const by = pts[i + 1];
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = len2 ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)));
  }
  return best;
}

/** Point at distance d along a polyline of x, y pairs. */
function alongPath(pts: number[], d: number): [number, number] {
  let x = pts[0];
  let y = pts[1];
  for (let i = 2; i < pts.length; i += 2) {
    const nx = pts[i];
    const ny = pts[i + 1];
    const seg = Math.hypot(nx - x, ny - y);
    if (d <= seg) {
      const t = seg ? d / seg : 0;
      return [x + (nx - x) * t, y + (ny - y) * t];
    }
    d -= seg;
    x = nx;
    y = ny;
  }
  return [x, y];
}

export const MAP_W = W;
export const MAP_H = H;
