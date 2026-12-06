import { Application, Container, Graphics, Sprite, Texture } from "pixi.js";
import {
  BEDROCK,
  BUILDINGS,
  type BuildingType,
  CRYSTAL,
  DIG_HP,
  DIRT,
  FLOOR,
  H,
  ORE,
  RESOURCES,
  ROCK,
  UNITS,
  type UnitType,
  W,
  buildTicks,
  cellAt,
  queueTicks,
} from "../shared/sim";
import type { BuildingState, CaveState } from "../shared/state";
import type { World } from "./world";

export const COLORS = {
  page: 0x07060a,
  me: 0x3d9bff,
  meDark: 0x174a8c,
  them: 0xff5340,
  themDark: 0x8c2318,
  select: 0x5dff7a,
  selectEnemy: 0xff5a4a,
  ore: 0xf5b83d,
  crystal: 0x56e3ff,
  mark: 0xffd84a,
};

const CHUNK = 8;
const CHUNKS_X = Math.ceil(W / CHUNK);
const CHUNKS_Y = Math.ceil(H / CHUNK);

export interface Fx {
  kind: "shot" | "spark" | "death" | "dust" | "click" | "ping" | "built";
  x: number;
  y: number;
  tx: number;
  ty: number;
  color: number;
  age: number;
  life: number;
  size: number;
}

export interface Frame {
  state: CaveState;
  world: World;
  /** The side drawn in blue: yourself, or side 0 for spectators. */
  blueSide: number;
  selected: Set<number>;
  hover: number;
  /** Building placement preview. */
  ghost: { type: BuildingType; x: number; y: number; ok: boolean } | null;
  /** Dig marks the client sent but the server hasn't confirmed yet. */
  pendingMarks: number[];
  pendingSites: { type: BuildingType; x: number; y: number }[];
  /** Unconfirmed rally points by building id. */
  rallies: Map<number, { x: number; y: number }>;
  /** Waypoints of selected units, shown while Shift is held. */
  waypoints: Map<number, { x: number; y: number }[]>;
  showWaypoints: boolean;
  /** Drag box in screen pixels. */
  box: { x0: number; y0: number; x1: number; y1: number; dig: boolean } | null;
  time: number;
}

const hash = (n: number) => {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

const isSolid = (k: number) => k !== FLOOR;

export class Renderer {
  app = new Application();
  /** Camera: top-left visible point in cells, and pixels per cell. */
  camX = 0;
  camY = 0;
  zoom = 28;
  private world = new Container();
  private chunks: Graphics[] = [];
  private chunkVersion = -1;
  private ground = new Graphics();
  private dyn = new Graphics();
  private fogCanvas = document.createElement("canvas");
  private fogCtx: CanvasRenderingContext2D;
  private fogImage: ImageData;
  private fogTexture!: Texture;
  private fogSprite!: Sprite;
  private fogAt = 0;
  private screen = new Graphics();
  fx: Fx[] = [];
  /** Height of the HUD covering the bottom of the canvas, so the camera can show the whole map above it. */
  hudHeight = 0;

  constructor() {
    this.fogCanvas.width = W;
    this.fogCanvas.height = H;
    this.fogCtx = this.fogCanvas.getContext("2d")!;
    this.fogImage = this.fogCtx.createImageData(W, H);
  }

  async init(parent: HTMLElement) {
    await this.app.init({
      resizeTo: parent,
      background: COLORS.page,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });
    parent.appendChild(this.app.canvas);
    for (let i = 0; i < CHUNKS_X * CHUNKS_Y; i++) {
      const g = new Graphics();
      this.chunks.push(g);
      this.world.addChild(g);
    }
    this.fogTexture = Texture.from(this.fogCanvas);
    this.fogTexture.source.scaleMode = "linear";
    this.fogSprite = new Sprite(this.fogTexture);
    this.fogSprite.width = W;
    this.fogSprite.height = H;
    this.world.addChild(this.ground, this.dyn, this.fogSprite);
    this.app.stage.addChild(this.world, this.screen);
  }

  get width() {
    return this.app.screen.width;
  }
  get height() {
    return this.app.screen.height;
  }

  /** Keeps the camera on the map, allowing a little slack so the edges can be seen above the HUD. */
  clampCamera() {
    const viewW = this.width / this.zoom;
    const viewH = (this.height - this.hudHeight) / this.zoom;
    const margin = 2;
    this.camX = viewW >= W + margin * 2 ? (W - viewW) / 2 : Math.max(-margin, Math.min(W + margin - viewW, this.camX));
    this.camY = viewH >= H + margin * 2 ? (H - viewH) / 2 : Math.max(-margin, Math.min(H + margin - viewH, this.camY));
  }

  centerOn(x: number, y: number) {
    this.camX = x - this.width / this.zoom / 2;
    this.camY = y - (this.height - this.hudHeight) / this.zoom / 2;
    this.clampCamera();
  }

  zoomAt(factor: number, sx: number, sy: number) {
    const before = this.toWorld(sx, sy);
    this.zoom = Math.max(14, Math.min(56, this.zoom * factor));
    this.camX = before.x - sx / this.zoom;
    this.camY = before.y - sy / this.zoom;
    this.clampCamera();
  }

  toWorld(sx: number, sy: number) {
    return { x: this.camX + sx / this.zoom, y: this.camY + sy / this.zoom };
  }

  toScreen(x: number, y: number) {
    return { x: (x - this.camX) * this.zoom, y: (y - this.camY) * this.zoom };
  }

  addFx(fx: Omit<Fx, "age">) {
    this.fx.push({ ...fx, age: 0 });
    if (this.fx.length > 400) this.fx.splice(0, this.fx.length - 400);
  }

  draw(f: Frame, dt: number) {
    this.world.scale.set(this.zoom);
    this.world.position.set(-this.camX * this.zoom, -this.camY * this.zoom);
    this.drawTerrain(f.world);
    this.drawFog(f.world, f.time);
    const g = this.dyn;
    g.clear();
    this.drawMarks(g, f);
    this.drawBuildings(g, f);
    this.drawUnits(g, f);
    this.drawOrders(g, f);
    this.drawGhost(g, f);
    this.drawFx(g, dt);
    this.drawScreen(f);
  }

  // ------------------------------------------------------------ terrain

  private drawTerrain(world: World) {
    if (this.chunkVersion === world.terrainVersion) return;
    const dirty = new Set<number>();
    if (this.chunkVersion === -1 || world.changedCells.length === 0) for (let i = 0; i < this.chunks.length; i++) dirty.add(i);
    for (const c of world.changedCells) {
      // A changed cell also changes its neighbours' edges, so redraw chunks around it.
      const x = c % W;
      const y = Math.floor(c / W);
      for (const [dx, dy] of [
        [0, 0],
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ]) {
        const cx = Math.floor((x + dx) / CHUNK);
        const cy = Math.floor((y + dy) / CHUNK);
        if (cx >= 0 && cy >= 0 && cx < CHUNKS_X && cy < CHUNKS_Y) dirty.add(cy * CHUNKS_X + cx);
      }
    }
    this.chunkVersion = world.terrainVersion;
    for (const i of dirty) this.drawChunk(world, i);
  }

  private drawChunk(world: World, index: number) {
    const g = this.chunks[index];
    g.clear();
    const x0 = (index % CHUNKS_X) * CHUNK;
    const y0 = Math.floor(index / CHUNKS_X) * CHUNK;
    const kind = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? BEDROCK : world.cells[cellAt(x, y)]);
    for (let y = y0; y < Math.min(H, y0 + CHUNK); y++) {
      for (let x = x0; x < Math.min(W, x0 + CHUNK); x++) {
        const c = cellAt(x, y);
        const k = world.cells[c];
        const r = hash(c);
        if (k === FLOOR) {
          const shade = [0x2c2622, 0x2a241f, 0x2f2924, 0x29231e][Math.floor(r * 4)];
          g.rect(x, y, 1, 1).fill(shade);
          if (r > 0.72) g.circle(x + 0.2 + hash(c + 7) * 0.6, y + 0.2 + hash(c + 9) * 0.6, 0.05 + r * 0.04).fill(0x3d352d);
          // Walls cast a shadow onto the floor below and beside them.
          if (isSolid(kind(x, y - 1))) g.rect(x, y, 1, 0.22).fill({ color: 0x000000, alpha: 0.4 });
          if (isSolid(kind(x - 1, y))) g.rect(x, y, 0.12, 1).fill({ color: 0x000000, alpha: 0.25 });
          if (isSolid(kind(x + 1, y))) g.rect(x + 0.88, y, 0.12, 1).fill({ color: 0x000000, alpha: 0.18 });
          continue;
        }
        const palette =
          k === DIRT
            ? { top: 0x6e4b2e, face: 0x47301d, speck: 0x80593a }
            : k === ROCK
              ? { top: 0x5b5866, face: 0x383642, speck: 0x6f6c7a }
              : k === BEDROCK
                ? { top: 0x17161c, face: 0x0c0b0f, speck: 0x211f27 }
                : k === ORE
                  ? { top: 0x4d4652, face: 0x2f2a33, speck: 0x5c5462 }
                  : { top: 0x1f2738, face: 0x131826, speck: 0x2a3550 };
        g.rect(x, y, 1, 1).fill(palette.top);
        for (let s = 0; s < 3; s++) {
          const sx = hash(c * 3 + s);
          const sy = hash(c * 5 + s + 1);
          g.rect(x + 0.1 + sx * 0.75, y + 0.1 + sy * 0.55, 0.12, 0.06).fill(palette.speck);
        }
        // Front face where the wall meets open floor below: gives walls some height.
        if (kind(x, y + 1) === FLOOR) {
          g.rect(x, y + 0.7, 1, 0.3).fill(palette.face);
          g.rect(x, y + 0.7, 1, 0.04).fill({ color: 0x000000, alpha: 0.3 });
        }
        if (kind(x, y - 1) === FLOOR) g.rect(x, y, 1, 0.06).fill({ color: 0xffffff, alpha: 0.12 });
        if (kind(x - 1, y) === FLOOR) g.rect(x, y, 0.05, 0.7).fill({ color: 0xffffff, alpha: 0.08 });
        if (kind(x + 1, y) === FLOOR) g.rect(x + 0.95, y, 0.05, 0.7).fill({ color: 0x000000, alpha: 0.2 });
        if (k === ORE) {
          // Rounded gold nuggets set in the rock, with a thin vein; fewer as the cell runs out.
          const left = world.amount[c] / RESOURCES.ore.main;
          const n = left > 0.55 ? 4 : left > 0.25 ? 3 : 2;
          g.moveTo(x + 0.1, y + 0.2 + hash(c + 3) * 0.3)
            .lineTo(x + 0.5, y + 0.35 + hash(c + 5) * 0.2)
            .lineTo(x + 0.9, y + 0.25 + hash(c + 6) * 0.35)
            .stroke({ width: 0.035, color: 0xc28a2a, alpha: 0.7 });
          for (let i = 0; i < n; i++) {
            const nx = x + 0.22 + hash(c + i * 11) * 0.56;
            const ny = y + 0.2 + hash(c + i * 13) * 0.4;
            const r = 0.085 + hash(c + i * 17) * 0.06;
            g.ellipse(nx + 0.02, ny + 0.04, r, r * 0.8).fill({ color: 0x000000, alpha: 0.35 });
            g.ellipse(nx, ny, r, r * 0.82).fill(0xd9971f);
            g.ellipse(nx - r * 0.15, ny - r * 0.15, r * 0.7, r * 0.55).fill(0xf5bd45);
            g.circle(nx - r * 0.35, ny - r * 0.35, r * 0.25).fill(0xfff0b0);
          }
        } else if (k === CRYSTAL) {
          // A cluster of chunky, faceted gems with a soft glow: a treasure, not a hazard.
          g.ellipse(x + 0.5, y + 0.62, 0.5, 0.36).fill({ color: COLORS.crystal, alpha: 0.12 });
          const gems = [
            { dx: 0.3, dy: 0.62, r: 0.16 },
            { dx: 0.66, dy: 0.6, r: 0.14 },
            { dx: 0.48, dy: 0.42, r: 0.2 },
          ];
          for (let i = 0; i < gems.length; i++) {
            const gem = gems[i];
            const gx = x + gem.dx + (hash(c + i * 5) - 0.5) * 0.08;
            const gy = y + gem.dy + (hash(c + i * 9) - 0.5) * 0.06;
            const r = gem.r * (0.9 + hash(c + i * 3) * 0.25);
            const h = r * 0.62;
            // Hexagon outline, flat-topped: wide and squat.
            const pts = [gx - r, gy, gx - r / 2, gy - h, gx + r / 2, gy - h, gx + r, gy, gx + r / 2, gy + h, gx - r / 2, gy + h];
            g.ellipse(gx + 0.03, gy + h + 0.02, r * 0.9, r * 0.25).fill({ color: 0x000000, alpha: 0.35 });
            g.poly(pts).fill(0x2aa6c4);
            // Lit top-left facets, shaded bottom-right facets, bright table in the middle.
            g.poly([gx - r, gy, gx - r / 2, gy - h, gx + r / 2, gy - h, gx + r * 0.25, gy - h * 0.3, gx - r * 0.25, gy - h * 0.3]).fill(
              0x7fe9ff,
            );
            g.poly([gx + r, gy, gx + r / 2, gy + h, gx - r / 2, gy + h, gx - r * 0.25, gy + h * 0.3, gx + r * 0.25, gy + h * 0.3]).fill(
              0x1b7290,
            );
            g.poly([
              gx - r * 0.25,
              gy - h * 0.3,
              gx + r * 0.25,
              gy - h * 0.3,
              gx + r * 0.4,
              gy,
              gx + r * 0.25,
              gy + h * 0.3,
              gx - r * 0.25,
              gy + h * 0.3,
              gx - r * 0.4,
              gy,
            ]).fill(0x56e3ff);
            g.poly(pts).stroke({ width: 0.025, color: 0xc9f8ff, alpha: 0.6 });
            g.circle(gx - r * 0.35, gy - h * 0.55, r * 0.14).fill({ color: 0xffffff, alpha: 0.9 });
          }
        } else if (k === DIRT || k === ROCK) {
          const hp = world.amount[c] / DIG_HP[k];
          if (hp < 0.67)
            g.moveTo(x + 0.2, y + 0.25)
              .lineTo(x + 0.45, y + 0.5)
              .lineTo(x + 0.35, y + 0.75)
              .stroke({ width: 0.05, color: 0x000000, alpha: 0.6 });
          if (hp < 0.34)
            g.moveTo(x + 0.8, y + 0.2)
              .lineTo(x + 0.55, y + 0.45)
              .lineTo(x + 0.75, y + 0.7)
              .stroke({ width: 0.05, color: 0x000000, alpha: 0.6 });
        }
      }
    }
  }

  private drawFog(world: World, time: number) {
    if (time - this.fogAt < 90) return;
    this.fogAt = time;
    const data = this.fogImage.data;
    for (let c = 0; c < W * H; c++) {
      const a = world.visible[c] ? 0 : world.explored[c] ? 150 : 225;
      data[c * 4] = 5;
      data[c * 4 + 1] = 4;
      data[c * 4 + 2] = 10;
      data[c * 4 + 3] = a;
    }
    this.fogCtx.putImageData(this.fogImage, 0, 0);
    this.fogTexture.source.update();
  }

  // ------------------------------------------------------------ things

  private sideColor(f: Frame, owner: number) {
    return owner === f.blueSide ? COLORS.me : COLORS.them;
  }
  private sideDark(f: Frame, owner: number) {
    return owner === f.blueSide ? COLORS.meDark : COLORS.themDark;
  }

  private drawMarks(g: Graphics, f: Frame) {
    const me = f.world.me(f.state);
    if (!me) return;
    const pulse = 0.55 + Math.sin(f.time / 250) * 0.2;
    const mark = (c: number) => {
      const x = c % W;
      const y = Math.floor(c / W);
      g.rect(x + 0.08, y + 0.08, 0.84, 0.84).stroke({ width: 0.06, color: COLORS.mark, alpha: pulse });
      g.moveTo(x + 0.3, y + 0.3)
        .lineTo(x + 0.7, y + 0.7)
        .stroke({ width: 0.05, color: COLORS.mark, alpha: pulse * 0.8 });
    };
    for (const c of me.marks) if (f.world.cells[c] === DIRT || f.world.cells[c] === ROCK) mark(c);
    for (const c of f.pendingMarks) if (f.world.cells[c] === DIRT || f.world.cells[c] === ROCK) mark(c);
  }

  private drawBuildings(g: Graphics, f: Frame) {
    const { state, world } = f;
    for (const ghost of world.ghosts.values()) {
      if (state.buildings.has(String(ghost.id)) && world.buildingVisible(state.buildings.get(String(ghost.id))!)) continue;
      const s = BUILDINGS[ghost.type].size;
      g.roundRect(ghost.x + 0.1, ghost.y + 0.1, s - 0.2, s - 0.2, 0.2).fill({ color: this.sideDark(f, ghost.owner), alpha: 0.5 });
    }
    for (const site of f.pendingSites) this.siteOutline(g, site.type, site.x, site.y, COLORS.me, f.time);
    for (const b of state.buildings.values()) {
      if (!world.buildingVisible(b)) continue;
      const type = b.type as BuildingType;
      const def = BUILDINGS[type];
      if (!b.started) {
        if (b.owner === f.blueSide || world.spectator) this.siteOutline(g, type, b.x, b.y, this.sideColor(f, b.owner), f.time);
        continue;
      }
      const s = def.size;
      const color = this.sideColor(f, b.owner);
      const dark = this.sideDark(f, b.owner);
      const selected = f.selected.has(b.id);
      const alpha = b.complete ? 1 : 0.7;
      if (selected)
        g.roundRect(b.x - 0.08, b.y - 0.08, s + 0.16, s + 0.16, 0.3).stroke({
          width: 0.08,
          color: b.owner === world.side || world.spectator ? COLORS.select : COLORS.selectEnemy,
        });
      g.roundRect(b.x + 0.06, b.y + 0.14, s - 0.12, s - 0.12, 0.22).fill({ color: 0x000000, alpha: 0.35 });
      g.roundRect(b.x + 0.06, b.y + 0.04, s - 0.12, s - 0.14, 0.22).fill({ color: 0x3a332e, alpha });
      g.roundRect(b.x + 0.06, b.y + 0.04, s - 0.12, s - 0.14, 0.22).stroke({ width: 0.08, color, alpha });
      this.buildingIcon(g, type, b.x, b.y, s, color, dark, alpha, f.time, b);
      if (!b.complete) {
        // Scaffolding stripes and a progress bar.
        for (let i = 0.3; i < s * 2; i += 0.5) {
          g.moveTo(b.x + Math.max(0, i - s), b.y + Math.min(s, i))
            .lineTo(b.x + Math.min(s, i), b.y + Math.max(0, i - s))
            .stroke({ width: 0.04, color: 0xd9b26b, alpha: 0.5 });
        }
        this.bar(g, b.x + 0.15, b.y + s - 0.32, s - 0.3, b.progress / buildTicks(type), 0x6cc4ff);
      } else if (b.queue.length && b.owner === f.blueSide) {
        this.bar(g, b.x + 0.15, b.y + s - 0.32, s - 0.3, b.training / queueTicks(b.queue[0]), b.blocked ? 0xff6655 : 0x9cff8a);
      }
      if (selected || b.hp < def.hp || f.hover === b.id) this.hpBar(g, b.x + 0.1, b.y - 0.3, s - 0.2, b.hp / def.hp);
    }
  }

  private siteOutline(g: Graphics, type: BuildingType, x: number, y: number, color: number, time: number) {
    const s = BUILDINGS[type].size;
    const a = 0.5 + Math.sin(time / 200) * 0.2;
    g.rect(x + 0.05, y + 0.05, s - 0.1, s - 0.1).fill({ color, alpha: 0.12 });
    for (let i = 0; i < s * 4; i++) {
      const t = i / 4;
      if (i % 2) continue;
      g.rect(x + t, y, 0.25, 0.05).fill({ color, alpha: a });
      g.rect(x + t, y + s - 0.05, 0.25, 0.05).fill({ color, alpha: a });
      g.rect(x, y + t, 0.05, 0.25).fill({ color, alpha: a });
      g.rect(x + s - 0.05, y + t, 0.05, 0.25).fill({ color, alpha: a });
    }
  }

  private buildingIcon(
    g: Graphics,
    type: BuildingType,
    x: number,
    y: number,
    s: number,
    color: number,
    dark: number,
    alpha: number,
    time: number,
    b: BuildingState,
  ) {
    const cx = x + s / 2;
    const cy = y + s / 2 - 0.05;
    switch (type) {
      case "hall":
        g.circle(cx, cy, 1.05).fill({ color: dark, alpha });
        g.circle(cx, cy, 1.05).stroke({ width: 0.1, color, alpha });
        g.poly([cx - 0.6, cy + 0.35, cx, cy - 0.55, cx + 0.6, cy + 0.35]).fill({ color, alpha });
        g.rect(cx - 0.18, cy + 0.05, 0.36, 0.3).fill({ color: 0x1a1410, alpha });
        if (b.complete) g.circle(cx, cy - 0.15, 0.1).fill({ color: 0xffd56b, alpha: 0.6 + Math.sin(time / 300) * 0.3 });
        break;
      case "hut":
        g.poly([cx - 0.7, cy + 0.1, cx, cy - 0.55, cx + 0.7, cy + 0.1]).fill({ color, alpha });
        g.rect(cx - 0.5, cy + 0.1, 1, 0.5).fill({ color: dark, alpha });
        g.rect(cx - 0.12, cy + 0.25, 0.24, 0.35).fill({ color: 0x1a1410, alpha });
        break;
      case "barracks":
        g.roundRect(cx - 1, cy - 0.8, 2, 1.5, 0.15).fill({ color: dark, alpha });
        g.moveTo(cx - 0.55, cy - 0.5)
          .lineTo(cx + 0.55, cy + 0.5)
          .stroke({ width: 0.16, color, alpha });
        g.moveTo(cx + 0.55, cy - 0.5)
          .lineTo(cx - 0.55, cy + 0.5)
          .stroke({ width: 0.16, color, alpha });
        break;
      case "workshop": {
        g.circle(cx, cy, 0.85).fill({ color: dark, alpha });
        const spin = b.queue.length ? time / 600 : 0;
        for (let i = 0; i < 8; i++) {
          const a = spin + (i * Math.PI) / 4;
          g.circle(cx + Math.cos(a) * 0.72, cy + Math.sin(a) * 0.72, 0.16).fill({ color, alpha });
        }
        g.circle(cx, cy, 0.6).fill({ color, alpha });
        g.circle(cx, cy, 0.25).fill({ color: dark, alpha });
        break;
      }
      case "tower":
        g.circle(cx, cy + 0.05, 0.38).fill({ color: dark, alpha });
        g.circle(cx, cy + 0.05, 0.38).stroke({ width: 0.07, color, alpha });
        g.circle(cx, cy + 0.05, 0.15).fill({ color: 0xffd56b, alpha });
        break;
      case "forge": {
        // An anvil with a glowing ember while researching.
        g.roundRect(cx - 0.55, cy - 0.15, 1.1, 0.28, 0.08).fill({ color: 0x9aa0aa, alpha });
        g.poly([cx - 0.55, cy - 0.15, cx - 0.78, cy - 0.05, cx - 0.55, cy + 0.06]).fill({ color: 0x9aa0aa, alpha });
        g.rect(cx - 0.18, cy + 0.12, 0.36, 0.25).fill({ color: 0x6d727c, alpha });
        g.rect(cx - 0.4, cy + 0.35, 0.8, 0.12).fill({ color: color, alpha });
        if (b.queue.length) g.circle(cx + 0.3, cy - 0.35, 0.1 + Math.sin(time / 150) * 0.03).fill({ color: 0xff9a3c, alpha: 0.9 });
        break;
      }
      case "assayer": {
        // Scales weighing a gem and a nugget.
        g.rect(cx - 0.04, cy - 0.45, 0.08, 0.85).fill({ color: 0xc9b48a, alpha });
        g.rect(cx - 0.3, cy + 0.38, 0.6, 0.1).fill({ color: color, alpha });
        const tilt = b.queue.length ? Math.sin(time / 400) * 0.08 : 0;
        g.moveTo(cx - 0.6, cy - 0.35 + tilt)
          .lineTo(cx + 0.6, cy - 0.35 - tilt)
          .stroke({ width: 0.06, color: 0xc9b48a, alpha });
        g.ellipse(cx - 0.6, cy - 0.12 + tilt, 0.2, 0.07).fill({ color: 0xc9b48a, alpha });
        g.ellipse(cx + 0.6, cy - 0.12 - tilt, 0.2, 0.07).fill({ color: 0xc9b48a, alpha });
        g.circle(cx - 0.6, cy - 0.2 + tilt, 0.08).fill({ color: 0xf5bd45, alpha });
        g.poly([cx + 0.52, cy - 0.2 - tilt, cx + 0.6, cy - 0.3 - tilt, cx + 0.68, cy - 0.2 - tilt, cx + 0.6, cy - 0.12 - tilt]).fill({
          color: 0x56e3ff,
          alpha,
        });
        break;
      }
    }
  }

  private drawUnits(g: Graphics, f: Frame) {
    const { world } = f;
    // Selection rings first so they sit under every unit.
    for (const u of world.units.values()) {
      if (!f.selected.has(u.id) || !world.unitVisible(u)) continue;
      const r = UNITS[u.type].radius;
      const mine = u.owner === world.side || world.spectator;
      g.ellipse(u.x, u.y + r * 0.35, r + 0.12, (r + 0.12) * 0.75).stroke({ width: 0.06, color: mine ? COLORS.select : COLORS.selectEnemy });
    }
    for (const u of world.units.values()) {
      if (!world.unitVisible(u)) continue;
      const def = UNITS[u.type];
      const r = def.radius;
      const color = this.sideColor(f, u.owner);
      const dark = this.sideDark(f, u.owner);
      const s = u.state;
      // Melee attackers lunge at their target; miners swing their pick.
      let ox = 0;
      let oy = 0;
      if (s.act === 3 && def.range < 1) {
        const lunge = Math.max(0, Math.sin((f.time / 1000 / def.cooldown) * Math.PI * 2)) * 0.12;
        ox = Math.cos(u.facing) * lunge;
        oy = Math.sin(u.facing) * lunge;
      }
      const x = u.x + ox;
      const y = u.y + oy;
      g.ellipse(x, y + r * 0.55, r * 0.95, r * 0.45).fill({ color: 0x000000, alpha: 0.35 });
      const fx = Math.cos(u.facing);
      const fy = Math.sin(u.facing);
      switch (u.type as UnitType) {
        case "worker": {
          g.circle(x, y, r).fill(color);
          g.circle(x, y, r).stroke({ width: 0.05, color: dark });
          const swing = s.act === 1 || s.act === 2 || s.act === 4 ? Math.sin(f.time / 90 + u.id) * 0.8 : 0.3;
          const a = u.facing + swing;
          const hx = x + Math.cos(a) * r * 1.5;
          const hy = y + Math.sin(a) * r * 1.5;
          g.moveTo(x, y).lineTo(hx, hy).stroke({ width: 0.06, color: 0x8b6a45 });
          g.moveTo(hx - Math.sin(a) * 0.14, hy + Math.cos(a) * 0.14)
            .lineTo(hx + Math.sin(a) * 0.14, hy - Math.cos(a) * 0.14)
            .stroke({ width: 0.06, color: 0xcfd4dc });
          if (s.carry) g.circle(x - fx * r * 0.6, y - fy * r * 0.6 - 0.05, 0.13).fill(s.carry === 1 ? COLORS.ore : COLORS.crystal);
          break;
        }
        case "grunt":
          g.circle(x, y, r).fill(color);
          g.circle(x, y, r).stroke({ width: 0.06, color: dark });
          g.roundRect(x + fx * r * 0.55 - 0.13, y + fy * r * 0.55 - 0.13, 0.26, 0.26, 0.06).fill(0xcfd4dc);
          g.circle(x, y, r * 0.35).fill(dark);
          break;
        case "slinger": {
          const px = -fy;
          const py = fx;
          g.poly([
            x + fx * r * 1.3,
            y + fy * r * 1.3,
            x - fx * r + px * r,
            y - fy * r + py * r,
            x - fx * r - px * r,
            y - fy * r - py * r,
          ]).fill(color);
          g.poly([
            x + fx * r * 1.3,
            y + fy * r * 1.3,
            x - fx * r + px * r,
            y - fy * r + py * r,
            x - fx * r - px * r,
            y - fy * r - py * r,
          ]).stroke({ width: 0.05, color: dark });
          g.circle(x, y, r * 0.3).fill(dark);
          break;
        }
        case "golem":
          g.roundRect(x - r, y - r, r * 2, r * 2, r * 0.4).fill(0x6b6672);
          g.roundRect(x - r, y - r, r * 2, r * 2, r * 0.4).stroke({ width: 0.1, color });
          g.circle(x - r * 0.4, y - r * 0.3, 0.07).fill(0x4f4b55);
          g.circle(x + r * 0.35, y + r * 0.35, 0.09).fill(0x4f4b55);
          g.circle(x + fx * r * 0.45, y + fy * r * 0.45, 0.1).fill(color);
          break;
      }
      if (f.selected.has(u.id) || s.hp < def.hp || f.hover === u.id)
        this.hpBar(g, u.x - r - 0.05, u.y - r - 0.25, r * 2 + 0.1, s.hp / def.hp);
    }
  }

  /** Rally points of selected buildings, and waypoints of selected units while Shift is held. */
  private drawOrders(g: Graphics, f: Frame) {
    for (const id of f.selected) {
      const b = f.state.buildings.get(String(id));
      if (b && b.owner === f.world.side) {
        const rally = f.rallies.get(id) ?? (b.rallyX >= 0 ? { x: b.rallyX, y: b.rallyY } : null);
        if (!rally) continue;
        const s = BUILDINGS[b.type as BuildingType].size;
        this.dashed(g, b.x + s / 2, b.y + s / 2, rally.x, rally.y, COLORS.select);
        g.moveTo(rally.x, rally.y)
          .lineTo(rally.x, rally.y - 0.7)
          .stroke({ width: 0.05, color: 0xdddddd });
        g.poly([rally.x, rally.y - 0.7, rally.x + 0.4, rally.y - 0.55, rally.x, rally.y - 0.4]).fill(COLORS.select);
      }
      if (!f.showWaypoints) continue;
      const u = f.world.units.get(id);
      const points = f.waypoints.get(id);
      if (!u || !points?.length || u.owner !== f.world.side) continue;
      let x = u.x;
      let y = u.y;
      for (const p of points) {
        this.dashed(g, x, y, p.x, p.y, COLORS.select);
        g.circle(p.x, p.y, 0.12).fill({ color: COLORS.select, alpha: 0.8 });
        x = p.x;
        y = p.y;
      }
    }
  }

  private drawGhost(g: Graphics, f: Frame) {
    const ghost = f.ghost;
    if (!ghost) return;
    const s = BUILDINGS[ghost.type].size;
    const color = ghost.ok ? 0x5dff7a : 0xff5a4a;
    for (let y = ghost.y; y < ghost.y + s; y++) {
      for (let x = ghost.x; x < ghost.x + s; x++) {
        const ok = x >= 0 && y >= 0 && x < W && y < H && f.world.cells[cellAt(x, y)] === FLOOR;
        g.rect(x + 0.04, y + 0.04, 0.92, 0.92).fill({ color: ok && ghost.ok ? 0x5dff7a : 0xff5a4a, alpha: 0.28 });
      }
    }
    g.rect(ghost.x, ghost.y, s, s).stroke({ width: 0.06, color, alpha: 0.9 });
    const range = BUILDINGS[ghost.type].range;
    if (range) g.circle(ghost.x + s / 2, ghost.y + s / 2, range + s / 2).stroke({ width: 0.05, color: 0xffffff, alpha: 0.35 });
  }

  private drawFx(g: Graphics, dt: number) {
    for (const fx of this.fx) {
      fx.age += dt;
      const t = fx.age / fx.life;
      if (t >= 1) continue;
      switch (fx.kind) {
        case "shot": {
          const x = fx.x + (fx.tx - fx.x) * t;
          const y = fx.y + (fx.ty - fx.y) * t;
          g.circle(x, y, fx.size).fill(fx.color);
          break;
        }
        case "spark":
          g.circle(fx.x, fx.y, fx.size * (1 - t * 0.5)).fill({ color: fx.color, alpha: 1 - t });
          break;
        case "death":
          g.circle(fx.x, fx.y, fx.size * (0.4 + t)).stroke({ width: 0.1 * (1 - t) + 0.02, color: fx.color, alpha: 1 - t });
          for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2 + fx.size;
            g.circle(fx.x + Math.cos(a) * t * fx.size * 1.4, fx.y + Math.sin(a) * t * fx.size * 1.4, 0.08 * (1 - t)).fill({
              color: fx.color,
              alpha: 1 - t,
            });
          }
          break;
        case "dust":
          for (let i = 0; i < 7; i++) {
            const a = (i / 7) * Math.PI * 2 + fx.tx;
            g.circle(fx.x + Math.cos(a) * t * 0.7, fx.y + Math.sin(a) * t * 0.7 + t * 0.2, 0.12 * (1 - t)).fill({
              color: fx.color,
              alpha: 0.8 * (1 - t),
            });
          }
          break;
        case "click": {
          const r = fx.size * (1 - t * 0.6);
          g.ellipse(fx.x, fx.y, r, r * 0.7).stroke({ width: 0.07, color: fx.color, alpha: 1 - t });
          g.ellipse(fx.x, fx.y, r * 0.45, r * 0.32).stroke({ width: 0.05, color: fx.color, alpha: 1 - t });
          break;
        }
        case "ping":
          g.circle(fx.x, fx.y, fx.size * (0.3 + t * 1.2)).stroke({ width: 0.15, color: fx.color, alpha: 1 - t });
          break;
        case "built":
          g.rect(fx.x - fx.size * t * 0.2, fx.y - fx.size * t * 0.2, fx.size * (1 + t * 0.4), fx.size * (1 + t * 0.4)).stroke({
            width: 0.1,
            color: fx.color,
            alpha: 1 - t,
          });
          break;
      }
    }
    this.fx = this.fx.filter((fx) => fx.age < fx.life);
  }

  private drawScreen(f: Frame) {
    const g = this.screen;
    g.clear();
    if (!f.box) return;
    const { x0, y0, x1, y1, dig } = f.box;
    const color = dig ? COLORS.mark : COLORS.select;
    g.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)).fill({ color, alpha: 0.08 });
    g.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)).stroke({ width: 1.5, color, alpha: 0.9 });
  }

  private hpBar(g: Graphics, x: number, y: number, w: number, frac: number) {
    const f = Math.max(0, Math.min(1, frac));
    const color = f > 0.6 ? 0x5dff7a : f > 0.3 ? 0xffd84a : 0xff5a4a;
    g.rect(x, y, w, 0.12).fill({ color: 0x000000, alpha: 0.7 });
    g.rect(x + 0.02, y + 0.02, (w - 0.04) * f, 0.08).fill(color);
  }

  private bar(g: Graphics, x: number, y: number, w: number, frac: number, color: number) {
    const f = Math.max(0, Math.min(1, frac));
    g.rect(x, y, w, 0.14).fill({ color: 0x000000, alpha: 0.7 });
    g.rect(x + 0.02, y + 0.02, (w - 0.04) * f, 0.1).fill(color);
  }

  private dashed(g: Graphics, x0: number, y0: number, x1: number, y1: number, color: number) {
    const d = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.floor(d / 0.4);
    for (let i = 0; i < n; i += 2) {
      const a = i / n;
      const b = Math.min(1, (i + 1) / n);
      g.moveTo(x0 + (x1 - x0) * a, y0 + (y1 - y0) * a)
        .lineTo(x0 + (x1 - x0) * b, y0 + (y1 - y0) * b)
        .stroke({ width: 0.05, color, alpha: 0.7 });
    }
  }
}
