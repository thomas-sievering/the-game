import "./style.css";
import { Client, type Room } from "@colyseus/sdk";
import {
  BUILDINGS,
  BUILDING_TYPES,
  type BuildingType,
  CRYSTAL,
  type Command,
  type Cost,
  DIRT,
  DRAW,
  FLOOR,
  type Fx as SimFx,
  H,
  ORE,
  QUEUE_LIMIT,
  ROCK,
  TECH,
  TICK_RATE,
  type TechId,
  UNITS,
  type UnitType,
  W,
  buildTicks,
  cellAt,
  cellX,
  cellY,
  distToRect,
  formationTargets,
  hallSpot,
  inBounds,
  armorOf,
  damageOf,
  maxHpOf,
  queueTicks,
  rangeOf,
  speedOf,
  towerDamageOf,
  towerRangeOf,
} from "../shared/sim";
import { type BuildingState, CaveState, type PlayerState } from "../shared/state";
import { isMuted, music, sfx, toggleMute } from "./audio";
import { COLORS, Renderer } from "./render";
import { type UnitView, World } from "./world";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const serverUrl = import.meta.env.DEV ? `${location.protocol}//${location.hostname}:2571` : location.origin;
const client = new Client(serverUrl);
const renderer = new Renderer();
const world = new World();
let rendererReady: Promise<void> = Promise.resolve();

const ICON: Record<string, string> = {
  worker: "⛏️",
  grunt: "🛡️",
  slinger: "🎯",
  golem: "🗿",
  hall: "🏛️",
  hut: "🛖",
  barracks: "⚔️",
  workshop: "⚙️",
  tower: "🗼",
  forge: "⚒️",
  assayer: "⚖️",
};
const TECH_ICON: Record<TechId, string> = {
  weapons1: "🗡️",
  weapons2: "⚔️",
  armor1: "🪖",
  armor2: "🛡️",
  slings: "🏹",
  hide: "🪨",
  bolts: "💥",
  carts: "🛒",
  sieves: "💎",
  picks: "🪓",
  boots: "👢",
};
const ACT_LABEL = ["", "Mining", "Digging", "Fighting", "Building"];
const ORDER_LABEL: Record<string, string> = {
  "": "Idle",
  move: "Moving",
  amove: "Attack-moving",
  attack: "Attacking",
  gather: "Mining",
  return: "Returning cargo",
  dig: "Digging",
  marks: "Digging",
  build: "Building",
  hold: "Holding position",
};

let room: Room<any, CaveState> | null = null;
let selected = new Set<number>();
let hover = 0;
type Mode = { kind: "move" | "amove" | "gather" | "dig" | "rally" } | { kind: "build"; building: BuildingType };
let mode: Mode | null = null;
let buildMenu = false;
let buildWorker = 0;
const groups = new Map<number, number[]>();
let lastGroupKey = { key: -1, time: 0 };
let lastClick = { id: 0, time: 0 };
const waypoints = new Map<number, { x: number; y: number }[]>();
let lastAlert: { x: number; y: number } | null = null;
let centered = false;
let toastTimer = 0;
let infoKey = "";
let cardKey = "";
let tipTarget: HTMLElement | null = null;

// Pointer state.
const mouse = { x: -1, y: -1, inside: false };
let drag: { x0: number; y0: number; x1: number; y1: number; dig: boolean; unmark: boolean } | null = null;
let pan: { x: number; y: number; camX: number; camY: number } | null = null;
const keysDown = new Set<string>();
let shiftHeld = false;

function show(screen: "home" | "lobby" | "game") {
  $("home").classList.toggle("hidden", screen !== "home");
  $("lobby").classList.toggle("hidden", screen !== "lobby");
  $("hud").classList.toggle("hidden", screen !== "game");
}

function me(): PlayerState | undefined {
  return room ? [...room.state.players].find((p) => p.id === room!.sessionId) : undefined;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// ------------------------------------------------------------------ lobby

function renderLobby(s: CaveState) {
  show("lobby");
  $("lobby-code").textContent = s.code;
  const isHost = s.hostId === room!.sessionId;
  const seatFree = s.players.length < 2;
  const rowEnd = (id: string, spectate: boolean, bot = false) => {
    const tag = id === s.hostId ? '<span class="tag">host</span>' : bot ? '<span class="tag">bot</span>' : "";
    let action = "";
    if (isHost && bot) action = `<button data-bot="${escapeHtml(id)}">Remove</button>`;
    else if (isHost && (spectate || seatFree))
      action = `<button data-id="${escapeHtml(id)}" data-spectate="${spectate}">${spectate ? "Spectate" : "Play"}</button>`;
    return `<span class="row-end">${tag}${action}</span>`;
  };
  $("lobby-players-title").textContent = `Players ${s.players.length}/2`;
  setHtml(
    "lobby-players",
    [...s.players]
      .sort((a, b) => a.side - b.side)
      .map((p) => `<li class="side-${p.side}">${p.bot ? "🤖 " : ""}${escapeHtml(p.name)}${rowEnd(p.id, true, p.bot)}</li>`)
      .join(""),
  );
  setHtml("lobby-spectators", [...s.spectators].map((sp) => `<li>👁 ${escapeHtml(sp.name)}${rowEnd(sp.id, false)}</li>`).join(""));
  $("lobby-spectators-box").classList.toggle("hidden", s.spectators.length === 0);
  for (const button of document.querySelectorAll<HTMLButtonElement>("#lobby button[data-id]")) {
    button.onclick = () => room?.send("spectate", { id: button.dataset.id, spectate: button.dataset.spectate === "true" });
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("#lobby button[data-bot]")) {
    button.onclick = () => room?.send("bot", { add: false, id: button.dataset.bot });
  }
  $("add-bot").classList.toggle("hidden", !isHost || !seatFree);
  $("start").classList.toggle("hidden", !isHost || s.players.length !== 2);
  const spectating = !me() ? "You're spectating. " : "";
  $("lobby-wait").textContent =
    s.players.length < 2
      ? `${spectating}Share the code, or add a bot. Two bots make a match to watch.`
      : isHost
        ? ""
        : `${spectating}Waiting for the host to start…`;
}

/** Replaces an element's HTML only when it changed, so buttons aren't swapped out from under the mouse. */
function setHtml(id: string, html: string) {
  const el = $(id);
  if (el.dataset.html === html) return;
  el.innerHTML = html;
  el.dataset.html = html;
}

async function enter(join: () => Promise<Room<any, CaveState>>) {
  $("home-error").textContent = "";
  music.start();
  localStorage.setItem("cave.name", $<HTMLInputElement>("name").value.trim());
  try {
    await rendererReady;
    room = await join();
  } catch (err) {
    $("home-error").textContent = err instanceof Error ? err.message : String(err);
    return;
  }
  world.reset();
  selected = new Set();
  groups.clear();
  waypoints.clear();
  centered = false;
  mode = null;
  buildMenu = false;
  delete $("result").dataset.shown;
  room.onMessage("fx", onFx);
  room.onMessage("error", (message: string) => {
    sfx.error();
    toast(message);
  });
  room.onLeave(() => {
    room = null;
    music.stop();
    show("home");
  });
}

// ------------------------------------------------------------------ commands

/** Sends a command right away and records what it should change, so the UI can show it before the server confirms. */
function send(
  cmd: Command,
  extra: {
    cost?: Cost;
    train?: { building: number; unit: string };
    site?: { type: BuildingType; x: number; y: number };
    marks?: number[];
    rally?: { buildings: number[]; x: number; y: number };
  } = {},
) {
  if (!room) return 0;
  const seq = ++world.seq;
  room.send("cmd", { ...cmd, seq });
  world.pending.push({ seq, time: performance.now(), ...extra });
  return seq;
}

function myUnits(): UnitView[] {
  const out: UnitView[] = [];
  for (const id of selected) {
    const u = world.units.get(id);
    if (u && u.owner === world.side) out.push(u);
  }
  return out;
}

function myBuildings(): BuildingState[] {
  if (!room) return [];
  const out: BuildingState[] = [];
  for (const id of selected) {
    const b = room.state.buildings.get(String(id));
    if (b && b.owner === world.side) out.push(b);
  }
  return out;
}

/** Selected own buildings of the type shown on the command card (the first one's). */
function activeBuildings(): BuildingState[] {
  const all = myBuildings();
  return all.length ? all.filter((b) => b.type === all[0].type) : [];
}

const touches = (c: number, x: number, y: number, size: number) => distToRect(cellX(c) + 0.5, cellY(c) + 0.5, x, y, size, size) <= 0.75;

function marker(x: number, y: number, color: number) {
  renderer.addFx({ kind: "click", x, y, tx: 0, ty: 0, color, life: 0.45, size: 0.55 });
}

function rememberWaypoint(units: UnitView[], points: { x: number; y: number }[], queue: boolean) {
  units.forEach((u, i) => {
    const p = points[Math.min(i, points.length - 1)];
    const list = queue ? (waypoints.get(u.id) ?? []) : [];
    list.push(p);
    waypoints.set(u.id, list);
  });
}

function orderMove(units: UnitView[], x: number, y: number, queue: boolean, attack: boolean) {
  if (!units.length) return;
  const type = attack ? "amove" : "move";
  const seq = send({ type, units: units.map((u) => u.id), x, y, queue });
  const targets = formationTargets(units, x, y);
  if (!queue) {
    const byId = new Map(units.map((u, i) => [u.id, targets[i]]));
    world.predict(
      seq,
      units.map((u) => u.id),
      (u) => {
        const t = byId.get(u.id)!;
        const tc = cellAt(Math.floor(t.x), Math.floor(t.y));
        return { isGoal: (c) => c === tc, x: t.x, y: t.y, exact: true };
      },
      performance.now(),
    );
  }
  rememberWaypoint(units, targets, queue);
  marker(x, y, attack ? 0xff5a4a : COLORS.select);
  sfx.ack(attack ? "attack" : "move");
}

function orderAttack(units: UnitView[], target: { id: number; x: number; y: number; size: number }, queue: boolean) {
  if (!units.length) return;
  const seq = send({ type: "attack", units: units.map((u) => u.id), target: target.id, queue });
  if (!queue) {
    world.predict(
      seq,
      units.map((u) => u.id),
      (u) => {
        const range = UNITS[u.type].range;
        if (target.size) {
          const bx = target.x - target.size / 2;
          const by = target.y - target.size / 2;
          return {
            isGoal: (c) => distToRect(cellX(c) + 0.5, cellY(c) + 0.5, bx, by, target.size, target.size) <= Math.max(0.55, range + 0.4),
            x: target.x,
            y: target.y,
            exact: false,
          };
        }
        if (Math.hypot(u.x - target.x, u.y - target.y) <= range + 0.8) return null;
        return {
          isGoal: (c) => Math.hypot(cellX(c) + 0.5 - target.x, cellY(c) + 0.5 - target.y) <= Math.max(1, range + 0.6),
          x: target.x,
          y: target.y,
          exact: false,
        };
      },
      performance.now(),
    );
  }
  marker(target.x, target.y, 0xff5a4a);
  sfx.ack("attack");
}

/** Work at a solid cell or a rectangle: mining, digging, building. */
function predictWork(seq: number, units: UnitView[], x: number, y: number, size: number) {
  world.predict(
    seq,
    units.map((u) => u.id),
    () => ({ isGoal: (c) => touches(c, x, y, size), x: x + size / 2, y: y + size / 2, exact: false }),
    performance.now(),
  );
}

function orderGather(units: UnitView[], cell: number, queue: boolean) {
  const workers = units.filter((u) => u.type === "worker");
  if (!workers.length) return false;
  const seq = send({ type: "gather", units: workers.map((u) => u.id), cell, queue });
  if (!queue) predictWork(seq, workers, cellX(cell), cellY(cell), 1);
  marker(cellX(cell) + 0.5, cellY(cell) + 0.5, COLORS.mark);
  sfx.ack("work");
  return true;
}

function orderDig(units: UnitView[], x0: number, y0: number, x1: number, y1: number, queue: boolean, unmark: boolean) {
  const cells: number[] = [];
  for (let y = Math.max(0, Math.min(y0, y1)); y <= Math.min(H - 1, Math.max(y0, y1)); y++) {
    for (let x = Math.max(0, Math.min(x0, x1)); x <= Math.min(W - 1, Math.max(x0, x1)); x++) {
      const c = cellAt(x, y);
      if (world.cells[c] === DIRT || world.cells[c] === ROCK) cells.push(c);
    }
  }
  if (unmark) {
    send({ type: "unmark", x: x0, y: y0, x2: x1, y2: y1 });
    return;
  }
  if (!cells.length) {
    error("No rock to dig there");
    return;
  }
  const diggers = units.filter((u) => UNITS[u.type].dig > 0);
  const seq = send({ type: "mark", units: diggers.map((u) => u.id), x: x0, y: y0, x2: x1, y2: y1, queue }, { marks: cells });
  if (!queue && diggers.length) {
    const set = new Set(cells);
    const near = (c: number) => {
      const x = cellX(c);
      const y = cellY(c);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) if (inBounds(x + dx, y + dy) && set.has(cellAt(x + dx, y + dy))) return true;
      return false;
    };
    const mx = (Math.min(x0, x1) + Math.max(x0, x1) + 1) / 2;
    const my = (Math.min(y0, y1) + Math.max(y0, y1) + 1) / 2;
    world.predict(
      seq,
      diggers.map((u) => u.id),
      () => ({ isGoal: near, x: mx, y: my, exact: false }),
      performance.now(),
    );
  }
  marker((x0 + x1 + 1) / 2, (y0 + y1 + 1) / 2, COLORS.mark);
  sfx.ack("work");
}

function orderBuild(type: BuildingType, x: number, y: number, queue: boolean) {
  const workers = myUnits().filter((u) => u.type === "worker");
  if (!workers.length || !room) return;
  const def = BUILDINGS[type];
  if (def.requires && ![...room.state.buildings.values()].some((b) => b.owner === world.side && b.type === def.requires && b.complete)) {
    return error(`Needs a ${BUILDINGS[def.requires].name.toLowerCase()}`);
  }
  const placement = world.canPlace(room.state, type, x, y);
  if (placement) return error(placement);
  const cost = afford(def.cost);
  if (cost) return error(cost);
  const cx = x + def.size / 2;
  const cy = y + def.size / 2;
  let builder = queue ? workers.find((u) => u.id === buildWorker) : undefined;
  builder ??= workers.reduce((a, b) => (Math.hypot(a.x - cx, a.y - cy) <= Math.hypot(b.x - cx, b.y - cy) ? a : b));
  buildWorker = builder.id;
  const seq = send({ type: "build", units: [builder.id], building: type, x, y, queue }, { cost: def.cost, site: { type, x, y } });
  if (!queue) predictWork(seq, [builder], x, y, def.size);
  sfx.ack("work");
}

function afford(cost: Cost): string | null {
  if (!room) return "Not connected";
  const wallet = world.wallet(room.state);
  if (wallet.ore < cost.ore) return "Not enough ore";
  if (wallet.crystal < cost.crystal) return "Not enough crystal";
  return null;
}

function train(unit: UnitType) {
  const from = activeBuildings().filter((b) => b.complete && BUILDINGS[b.type as BuildingType].trains.includes(unit));
  if (!from.length) return;
  const queued = (b: BuildingState) => b.queue.length + world.pending.filter((p) => p.train?.building === b.id).length;
  const open = from.filter((b) => queued(b) < QUEUE_LIMIT);
  if (!open.length) return error("The queue is full");
  const problem = afford(UNITS[unit].cost);
  if (problem) return error(problem);
  const b = open.reduce((a, c) => (queued(c) < queued(a) ? c : a));
  send({ type: "train", buildings: from.map((x) => x.id), unit }, { cost: UNITS[unit].cost, train: { building: b.id, unit } });
  sfx.ack("work");
}

function research(tech: TechId) {
  const t = TECH[tech];
  const b = activeBuildings().find((x) => x.complete && x.type === t.building);
  if (!b) return;
  const mine = techOf(world.side);
  if (mine.has(tech)) return error("Already researched");
  if (techQueued(world.side).has(tech)) return error("Already being researched");
  if (t.after && !mine.has(t.after)) return error(`Needs ${TECH[t.after].name} first`);
  const queued = b.queue.length + world.pending.filter((p) => p.train?.building === b.id).length;
  if (queued >= QUEUE_LIMIT) return error("The queue is full");
  const problem = afford(t.cost);
  if (problem) return error(problem);
  send({ type: "research", buildings: [b.id], tech }, { cost: t.cost, train: { building: b.id, unit: tech } });
  sfx.ack("work");
}

/** What cancelling a queue entry gives back, as a negative pending cost. */
function refundOf(entry: string): Cost {
  const cost = entry in TECH ? TECH[entry as TechId].cost : UNITS[entry as UnitType].cost;
  return { ore: -cost.ore, crystal: -cost.crystal };
}

function rally(x: number, y: number) {
  const buildings = activeBuildings().filter((b) => BUILDINGS[b.type as BuildingType].trains.length);
  if (!buildings.length) return;
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  const cell = inBounds(cx, cy) && (world.cells[cellAt(cx, cy)] === ORE || world.cells[cellAt(cx, cy)] === CRYSTAL) ? cellAt(cx, cy) : -1;
  send({ type: "rally", buildings: buildings.map((b) => b.id), x, y, cell }, { rally: { buildings: buildings.map((b) => b.id), x, y } });
  marker(x, y, COLORS.select);
  sfx.ack("move");
}

function cancel() {
  const b = activeBuildings()[0];
  if (!b) return;
  if (!b.complete) send({ type: "cancel", buildings: [b.id] });
  else if (b.queue.length) {
    send({ type: "cancel", buildings: [b.id] }, { cost: refundOf(b.queue[b.queue.length - 1]) });
  }
}

function simple(type: "stop" | "hold") {
  const units = myUnits();
  if (!units.length) return;
  const seq = send({ type, units: units.map((u) => u.id), queue: shiftHeld && type === "hold" });
  world.predict(
    seq,
    units.map((u) => u.id),
    () => null,
    performance.now(),
  );
  for (const u of units) waypoints.delete(u.id);
  sfx.ack("move");
}

/** Right click: does what fits the thing under the cursor, like SC2's smart command. */
function smart(x: number, y: number, queue: boolean) {
  if (!room) return;
  const units = myUnits();
  if (!units.length) {
    if (activeBuildings().length) rally(x, y);
    return;
  }
  const target = entityAt(x, y);
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  const cell = inBounds(cx, cy) ? cellAt(cx, cy) : -1;
  const kind = cell >= 0 ? world.cells[cell] : FLOOR;
  const workers = units.filter((u) => u.type === "worker");
  const others = units.filter((u) => u.type !== "worker");
  if (target && target.owner !== world.side) {
    orderAttack(units, target, queue);
    return;
  }
  if (target && target.building && workers.length) {
    const b = room.state.buildings.get(String(target.id))!;
    if (!b.complete) {
      const seq = send({ type: "construct", units: workers.map((u) => u.id), target: b.id, queue });
      if (!queue) predictWork(seq, workers, b.x, b.y, BUILDINGS[b.type as BuildingType].size);
      marker(target.x, target.y, COLORS.mark);
      sfx.ack("work");
      orderMove(others, x, y, queue, false);
      return;
    }
    const carrying = workers.filter((u) => u.state.carry);
    if (b.type === "hall" && carrying.length) {
      const seq = send({ type: "return", units: carrying.map((u) => u.id), queue });
      if (!queue) predictWork(seq, carrying, b.x, b.y, 3);
      marker(target.x, target.y, COLORS.mark);
      sfx.ack("work");
      orderMove(
        units.filter((u) => !u.state.carry),
        x,
        y,
        queue,
        false,
      );
      return;
    }
  }
  if ((kind === ORE || kind === CRYSTAL) && workers.length) {
    orderGather(workers, cell, queue);
    orderMove(others, x, y, queue, false);
    return;
  }
  if ((kind === DIRT || kind === ROCK) && units.some((u) => UNITS[u.type].dig > 0)) {
    orderDig(
      units.filter((u) => UNITS[u.type].dig > 0),
      cx,
      cy,
      cx,
      cy,
      queue,
      false,
    );
    orderMove(
      units.filter((u) => UNITS[u.type].dig === 0),
      x,
      y,
      queue,
      false,
    );
    return;
  }
  orderMove(units, x, y, queue, false);
}

/** Left click while a targeting mode is active. */
function useMode(x: number, y: number, queue: boolean) {
  if (!mode) return;
  const units = myUnits();
  const target = entityAt(x, y);
  switch (mode.kind) {
    case "move":
      orderMove(units, x, y, queue, false);
      break;
    case "amove":
      if (target && target.owner !== world.side) orderAttack(units, target, queue);
      else orderMove(units, x, y, queue, true);
      break;
    case "gather": {
      const cx = Math.floor(x);
      const cy = Math.floor(y);
      const k = inBounds(cx, cy) ? world.cells[cellAt(cx, cy)] : FLOOR;
      if (k !== ORE && k !== CRYSTAL) return error("Pick ore or crystal");
      orderGather(units, cellAt(cx, cy), queue);
      break;
    }
    case "rally":
      rally(x, y);
      break;
    case "build": {
      const spot = buildSpot(mode.building, x, y);
      orderBuild(mode.building, spot.x, spot.y, queue);
      if (queue) return;
      break;
    }
    case "dig":
      return;
  }
  if (!queue) setMode(null);
}

function buildSpot(type: BuildingType, x: number, y: number) {
  const s = BUILDINGS[type].size;
  return { x: Math.floor(x - s / 2 + 0.5), y: Math.floor(y - s / 2 + 0.5) };
}

function setMode(next: Mode | null) {
  mode = next;
  if (next) buildMenu = false;
  renderer.app.canvas.style.cursor = next ? "crosshair" : "";
  cardKey = "";
}

function error(text: string) {
  sfx.error();
  toast(text);
}

function toast(text: string, alert = false) {
  const el = $("toast");
  el.textContent = text;
  el.classList.toggle("alert", alert);
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.add("hidden"), 2200);
}

// ------------------------------------------------------------------ selection

interface Picked {
  id: number;
  owner: number;
  x: number;
  y: number;
  /** 0 for units, footprint size for buildings. */
  size: number;
  building: boolean;
}

function entityAt(x: number, y: number): Picked | null {
  if (!room) return null;
  let best: Picked | null = null;
  let bestD = Infinity;
  for (const u of world.units.values()) {
    if (!world.unitVisible(u)) continue;
    const d = Math.hypot(u.x - x, u.y - y);
    if (d < UNITS[u.type].radius + 0.25 && d < bestD) {
      best = { id: u.id, owner: u.owner, x: u.x, y: u.y, size: 0, building: false };
      bestD = d;
    }
  }
  if (best) return best;
  for (const b of room.state.buildings.values()) {
    if (!world.buildingVisible(b) || (!b.started && b.owner !== world.side)) continue;
    const s = BUILDINGS[b.type as BuildingType].size;
    if (x >= b.x && y >= b.y && x < b.x + s && y < b.y + s)
      return { id: b.id, owner: b.owner, x: b.x + s / 2, y: b.y + s / 2, size: s, building: true };
  }
  return null;
}

function select(ids: Iterable<number>, add = false) {
  const next = add ? new Set(selected) : new Set<number>();
  for (const id of ids) if (next.size < 100) next.add(id);
  selected = next;
  buildMenu = false;
  if (mode) setMode(null);
  infoKey = "";
  cardKey = "";
  if (selected.size) sfx.select();
}

/** Own units of a type that are on screen (double click / ctrl click). */
function sameTypeOnScreen(type: string): number[] {
  const tl = renderer.toWorld(0, 0);
  const br = renderer.toWorld(renderer.width, renderer.height - renderer.hudHeight);
  const ids: number[] = [];
  for (const u of world.units.values())
    if (u.owner === world.side && u.type === type && u.x >= tl.x && u.x <= br.x && u.y >= tl.y && u.y <= br.y) ids.push(u.id);
  if (!ids.length && room) {
    for (const b of room.state.buildings.values()) {
      const s = BUILDINGS[b.type as BuildingType].size;
      if (b.owner === world.side && b.type === type && b.x + s >= tl.x && b.x <= br.x && b.y + s >= tl.y && b.y <= br.y) ids.push(b.id);
    }
  }
  return ids;
}

function typeOf(id: number): string {
  return world.units.get(id)?.type ?? room?.state.buildings.get(String(id))?.type ?? "";
}

function boxSelect(x0: number, y0: number, x1: number, y1: number, add: boolean) {
  if (!room) return;
  const a = renderer.toWorld(Math.min(x0, x1), Math.min(y0, y1));
  const b = renderer.toWorld(Math.max(x0, x1), Math.max(y0, y1));
  const units: number[] = [];
  for (const u of world.units.values()) {
    const r = UNITS[u.type].radius;
    const pickable = world.spectator ? world.unitVisible(u) : u.owner === world.side;
    if (pickable && u.x + r >= a.x && u.x - r <= b.x && u.y + r >= a.y && u.y - r <= b.y) units.push(u.id);
  }
  // Like SC2: units win over buildings in a box.
  if (units.length) return select(units, add);
  const buildings: number[] = [];
  for (const bl of room.state.buildings.values()) {
    const s = BUILDINGS[bl.type as BuildingType].size;
    if (bl.owner === world.side && bl.x + s >= a.x && bl.x <= b.x && bl.y + s >= a.y && bl.y <= b.y) buildings.push(bl.id);
  }
  if (buildings.length || !add) select(buildings, add);
}

function clickSelect(x: number, y: number, shift: boolean, ctrl: boolean) {
  const hit = entityAt(x, y);
  const now = performance.now();
  if (!hit) {
    if (!shift) select([]);
    return;
  }
  const double = lastClick.id === hit.id && now - lastClick.time < 350;
  lastClick = { id: hit.id, time: now };
  if ((ctrl || double) && hit.owner === world.side) return select(sameTypeOnScreen(typeOf(hit.id)), shift);
  if (
    shift &&
    hit.owner === world.side &&
    [...selected].every((id) => world.units.get(id)?.owner === world.side || room?.state.buildings.get(String(id))?.owner === world.side)
  ) {
    const next = new Set(selected);
    if (next.has(hit.id)) next.delete(hit.id);
    else next.add(hit.id);
    selected = next;
    infoKey = "";
    cardKey = "";
    return;
  }
  select([hit.id]);
}

// ------------------------------------------------------------------ command card

interface CardButton {
  /** Position in the 5 × 3 grid, 0 = top left. The hotkey is the key at the same place on the keyboard. */
  slot: number;
  icon: string;
  name: string;
  /** Tooltip body; the name and hotkey are added in front. */
  tip: string;
  run: () => void;
  active?: boolean;
  disabled?: boolean;
  poor?: boolean;
}

/** Physical keys of the command grid, like SC2's grid hotkeys: Q W E R T / A S D F G / Z X C V B on QWERTY. */
const GRID_CODES = ["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyZ", "KeyX", "KeyC", "KeyV", "KeyB"];
/** What the grid keys are labelled on this keyboard; QWERTZ shows Y bottom left. Filled in from the browser's layout map. */
const gridLabels = GRID_CODES.map((c) => c.slice(3));
if (/^de|^cs|^hu|^sk|^sl|^hr|^pl/i.test(navigator.language)) gridLabels[10] = "Y";
(navigator as any).keyboard
  ?.getLayoutMap?.()
  .then((map: Map<string, string>) => {
    GRID_CODES.forEach((code, i) => {
      const label = map.get(code);
      if (label) gridLabels[i] = label.toUpperCase();
    });
    cardKey = "";
  })
  .catch(() => {});

const slotKey = (slot: number) => gridLabels[slot] ?? "";

function costHtml(cost: Cost, seconds?: number) {
  const parts = [];
  if (cost.ore) parts.push(`<span><i class="gem ore"></i>${cost.ore}</span>`);
  if (cost.crystal) parts.push(`<span><i class="gem crystal"></i>${cost.crystal}</span>`);
  if (seconds) parts.push(`<span>⏱ ${seconds}s</span>`);
  return `<div class="cost">${parts.join("")}</div>`;
}

/** Finished upgrades of a side, as the server last reported them. */
function techOf(side: number): Set<TechId> {
  const p = room ? [...room.state.players].find((x) => x.side === side) : undefined;
  return new Set((p ? [...p.tech] : []) as TechId[]);
}

/** Upgrades a side is researching or has queued, including ones the server hasn't confirmed yet. */
function techQueued(side: number): Set<string> {
  const out = new Set<string>();
  if (!room) return out;
  for (const b of room.state.buildings.values()) if (b.owner === side) for (const q of b.queue) out.add(q);
  if (side === world.side) for (const p of world.pending) if (p.train) out.add(p.train.unit);
  return out;
}

function cardButtons(): CardButton[] {
  if (!room || world.side < 0) return [];
  const units = myUnits();
  const out: CardButton[] = [];
  const wallet = world.wallet(room.state);
  const poor = (cost: Cost) => wallet.ore < cost.ore || wallet.crystal < cost.crystal;
  const has = (type: BuildingType) =>
    [...room!.state.buildings.values()].some((b) => b.owner === world.side && b.type === type && b.complete);
  if (units.length) {
    if (buildMenu) {
      BUILDING_TYPES.forEach((type, slot) => {
        const def = BUILDINGS[type];
        const locked = def.requires && !has(def.requires);
        out.push({
          slot,
          icon: ICON[type],
          name: def.name,
          tip: `${costHtml(def.cost, def.seconds)}<div>${def.blurb}</div>${locked ? `<div class="warn">Needs a ${BUILDINGS[def.requires!].name.toLowerCase()}.</div>` : ""}`,
          run: () =>
            locked ? error(`Needs a ${BUILDINGS[def.requires!].name.toLowerCase()}`) : setMode({ kind: "build", building: type }),
          active: mode?.kind === "build" && mode.building === type,
          disabled: !!locked,
          poor: poor(def.cost),
        });
      });
      out.push({ slot: 14, icon: "↩", name: "Back", tip: "<div>Or Esc.</div>", run: () => ((buildMenu = false), (cardKey = "")) });
      return out;
    }
    out.push(
      {
        slot: 0,
        icon: "➜",
        name: "Move",
        tip: "<div>Walk there, ignoring enemies.</div>",
        run: () => setMode({ kind: "move" }),
        active: mode?.kind === "move",
      },
      { slot: 1, icon: "■", name: "Stop", tip: "", run: () => simple("stop") },
      {
        slot: 2,
        icon: "✋",
        name: "Hold position",
        tip: "<div>Stay put and only hit what comes in range.</div>",
        run: () => simple("hold"),
      },
      {
        slot: 5,
        icon: "⚔",
        name: "Attack",
        tip: "<div>Click ground to attack-move: walk there and fight anything met on the way. Click an enemy to attack it.</div>",
        run: () => setMode({ kind: "amove" }),
        active: mode?.kind === "amove",
      },
    );
    const workers = units.some((u) => u.type === "worker");
    const diggers = units.some((u) => UNITS[u.type].dig > 0);
    if (workers) {
      out.push(
        {
          slot: 6,
          icon: "⛏",
          name: "Mine",
          tip: "<div>Mine ore or crystal and carry it to the nearest hall. Right-clicking ore does the same.</div>",
          run: () => setMode({ kind: "gather" }),
          active: mode?.kind === "gather",
        },
        {
          slot: 7,
          icon: "⤺",
          name: "Return cargo",
          tip: "",
          run: () => send({ type: "return", units: units.map((u) => u.id), queue: shiftHeld }),
        },
        {
          slot: 10,
          icon: "🔨",
          name: "Build",
          tip: "<div>Pick a building, then click where it goes. Shift-click to place several.</div>",
          run: () => ((buildMenu = true), (cardKey = "")),
        },
      );
    }
    if (diggers) {
      out.push({
        slot: 8,
        icon: "⛰",
        name: "Dig",
        tip: "<div>Drag over rock to mark it; miners and golems dig marked rock nearest first, and others can join later. Dirt is quick, grey rock slow, black bedrock never breaks. Ctrl+drag removes marks.</div>",
        run: () => setMode({ kind: "dig" }),
        active: mode?.kind === "dig",
      });
    }
    return out;
  }
  const buildings = activeBuildings();
  const b = buildings[0];
  if (!b) return out;
  const def = BUILDINGS[b.type as BuildingType];
  const tech = techOf(world.side);
  if (b.complete) {
    def.trains.forEach((unit, slot) => {
      const u = UNITS[unit];
      out.push({
        slot,
        icon: ICON[unit],
        name: u.name,
        tip: `${costHtml(u.cost, u.seconds)}<div>${u.blurb}</div><div class="muted">${maxHpOf(tech, unit)} hp · ${damageOf(tech, unit)} damage${u.range >= 1 ? ` · range ${rangeOf(tech, unit)}` : ""} · ${u.supply} supply</div>`,
        run: () => train(unit),
        poor: poor(u.cost),
      });
    });
    // One button per research slot: the next level not yet finished.
    const queued = techQueued(world.side);
    const slots = new Map<number, TechId>();
    for (const id of def.research) if (!tech.has(id) && !slots.has(TECH[id].slot)) slots.set(TECH[id].slot, id);
    for (const [slot, id] of slots) {
      const t = TECH[id];
      const busy = queued.has(id);
      const blocked = (t.after && !tech.has(t.after)) || (t.needs && !has(t.needs));
      const why = busy
        ? "Being researched."
        : t.after && !tech.has(t.after)
          ? `Needs ${TECH[t.after].name} first.`
          : t.needs && !has(t.needs)
            ? `Needs a ${BUILDINGS[t.needs].name.toLowerCase()}.`
            : "";
      out.push({
        slot,
        icon: TECH_ICON[id],
        name: t.name,
        tip: `${costHtml(t.cost, t.seconds)}<div>${t.blurb}</div>${why ? `<div class="warn">${why}</div>` : ""}`,
        run: () => research(id),
        disabled: busy || !!blocked,
        poor: poor(t.cost),
      });
    }
    if (def.trains.length)
      out.push({
        slot: 9,
        icon: "⚑",
        name: "Set rally point",
        tip: "<div>New units walk there. Rally a hall onto ore or crystal and new miners start mining. Right-click does the same.</div>",
        run: () => setMode({ kind: "rally" }),
        active: mode?.kind === "rally",
      });
  }
  if (!b.complete || b.queue.length) {
    out.push({
      slot: 14,
      icon: "✕",
      name: "Cancel",
      tip: b.complete
        ? "<div>Cancel the last entry in the queue for a full refund. Or Esc, or click it in the queue.</div>"
        : "<div>Stop construction and get 75% back. Or Esc.</div>",
      run: cancel,
    });
  }
  return out;
}

function renderCard() {
  const buttons = cardButtons();
  const key = buttons.map((b) => `${b.slot}${b.name}${b.active}${b.disabled}${b.poor}`).join("|") + selected.size + gridLabels.join("");
  if (key === cardKey) return;
  cardKey = key;
  const cells: string[] = [];
  for (let slot = 0; slot < 15; slot++) {
    const b = buttons.find((x) => x.slot === slot);
    if (!b) {
      cells.push("<div></div>");
      continue;
    }
    const cls = ["cmd", b.active ? "active" : "", b.disabled ? "disabled" : "", b.poor ? "poor" : ""].join(" ");
    const tip = `<b>${b.name}</b> (${slotKey(slot)})${b.tip}`;
    cells.push(
      `<button class="${cls}" data-slot="${slot}" data-tip="${escapeHtml(tip)}"><span class="key">${slotKey(slot)}</span>${b.icon}</button>`,
    );
  }
  $("card").innerHTML = cells.join("");
  for (const el of $("card").querySelectorAll<HTMLButtonElement>("button[data-slot]")) {
    el.onclick = () => buttons.find((b) => b.slot === Number(el.dataset.slot))?.run();
  }
  refreshTip();
}

// ------------------------------------------------------------------ info panel

function hpColor(frac: number) {
  return frac > 0.6 ? "#5dff7a" : frac > 0.3 ? "#ffd84a" : "#ff5a4a";
}

/** Name and icon of a queue entry: a unit type or an upgrade. */
function entryInfo(entry: string) {
  if (entry in TECH) return { name: TECH[entry as TechId].name, icon: TECH_ICON[entry as TechId] };
  return { name: UNITS[entry as UnitType].name, icon: ICON[entry] };
}

function renderInfo() {
  if (!room) return;
  const s = room.state;
  for (const id of [...selected]) if (!world.units.has(id) && !s.buildings.has(String(id))) selected.delete(id);
  // Hide enemies that went into the fog.
  for (const id of [...selected]) {
    const u = world.units.get(id);
    if (u && !world.unitVisible(u)) selected.delete(id);
  }
  const ids = [...selected];
  let html = "";
  if (ids.length === 1) {
    const id = ids[0];
    const u = world.units.get(id);
    const b = s.buildings.get(String(id));
    if (u) {
      const def = UNITS[u.type];
      const tech = techOf(u.owner);
      const hpMax = maxHpOf(tech, u.type);
      const armor = armorOf(tech, u.type);
      const range = rangeOf(tech, u.type);
      const enemy = u.owner !== world.side && !world.spectator;
      const status = u.state.act ? ACT_LABEL[u.state.act] : (ORDER_LABEL[u.state.order] ?? "");
      const carry = u.state.carry ? ` · carrying ${u.state.carry === 1 ? "ore" : "crystal"}` : "";
      html = `<div class="portrait ${u.owner === (world.spectator ? 0 : world.side) ? "" : "enemy"}">${ICON[u.type]}</div>
        <div class="details"><div class="title">${def.name}</div>
        <div class="hp-text" style="color:${hpColor(u.state.hp / hpMax)}">${u.state.hp} / ${hpMax}</div>
        <div class="stats">${damageOf(tech, u.type)} damage${def.vsBuilding ? ` (+${def.vsBuilding} vs buildings)` : ""} · ${range >= 1 ? `range ${range}` : "melee"}${armor ? ` · ${armor} armor` : ""} · speed ${+speedOf(tech, u.type).toFixed(1)}${def.dig ? " · digs" : ""}</div>
        ${enemy ? "" : `<div class="status">${status}${carry}</div>`}
        <div class="stats">${def.blurb}</div></div>`;
    } else if (b) {
      const type = b.type as BuildingType;
      const def = BUILDINGS[type];
      const tech = techOf(b.owner);
      let extra = "";
      if (!b.started) extra = `<div class="status">Waiting for a miner</div>`;
      else if (!b.complete) {
        const frac = b.progress / buildTicks(type);
        extra = `<div class="status">Under construction · ${Math.floor(frac * 100)}%</div><div class="progress"><div style="width:${frac * 100}%"></div></div>`;
      } else if (b.owner === world.side || world.spectator) {
        const pending = world.pending.filter((p) => p.train?.building === b.id).map((p) => p.train!.unit);
        const slots: string[] = [];
        const queue = [...b.queue, ...pending];
        for (let i = 0; i < QUEUE_LIMIT; i++) {
          const entry = queue[i];
          if (!entry) {
            slots.push(`<button class="slot" disabled></button>`);
            continue;
          }
          const info = entryInfo(entry);
          const isPending = i >= b.queue.length;
          const bar =
            i === 0 && !isPending
              ? `<span class="bar"><div style="width:${(b.training / queueTicks(entry)) * 100}%;${b.blocked ? "background:#ff5a4a" : ""}"></div></span>`
              : "";
          slots.push(
            `<button class="slot ${isPending ? "pending" : ""}" data-index="${i}" title="Cancel ${info.name}">${info.icon}${bar}</button>`,
          );
        }
        if (def.trains.length || def.research.length)
          extra = `<div class="queue">${slots.join("")}</div>${b.blocked ? `<div class="status" style="color:#ff5a4a">Supply blocked: build a hut</div>` : ""}`;
        if (def.research.length) {
          const done = def.research.filter((t) => tech.has(t)).map((t) => TECH[t].name);
          extra += `<div class="stats">${done.length ? `Done: ${done.join(", ")}` : "No upgrades yet"}</div>`;
        }
        if (def.supply) extra += `<div class="stats">+${def.supply} supply</div>`;
        if (def.damage) extra += `<div class="stats">${towerDamageOf(tech)} damage · range ${towerRangeOf(tech)}</div>`;
      }
      html = `<div class="portrait ${b.owner === (world.spectator ? 0 : world.side) ? "" : "enemy"}">${ICON[type]}</div>
        <div class="details"><div class="title">${def.name}</div>
        <div class="hp-text" style="color:${hpColor(b.hp / def.hp)}">${Math.ceil(b.hp)} / ${def.hp}</div>${extra}
        <div class="stats">${def.blurb}</div></div>`;
    }
  } else if (ids.length > 1) {
    const chips = ids.slice(0, 48).map((id) => {
      const u = world.units.get(id);
      const b = s.buildings.get(String(id));
      const type = u?.type ?? b?.type ?? "";
      const frac = u ? Math.min(1, u.state.hp / maxHpOf(techOf(u.owner), u.type)) : b ? b.hp / BUILDINGS[b.type as BuildingType].hp : 1;
      return `<button class="chip" data-id="${id}" title="${type}">${ICON[type]}<span class="hp" style="background:${hpColor(frac)};right:${3 + (1 - frac) * 30}px"></span></button>`;
    });
    html = `<div class="group-grid">${chips.join("")}</div>`;
  } else {
    const p = world.me(s);
    html = p
      ? `<div class="details"><div class="stats">Drag to select. Right-click to move, mine, dig or attack. With miners selected, press ${slotKey(8)} and drag over rock to tunnel. The buttons on the right match your keyboard: top-left button is ${slotKey(0)}. Hover them for details.</div></div>`
      : "";
  }
  const key = html.replace(/style="width:[^"]*"/g, "");
  if (key === infoKey && ids.length === 1 && !html.includes("progress")) {
    // Only bars changed: patch them without rebuilding the buttons under the mouse.
    $("info").innerHTML = html;
    bindInfo();
    return;
  }
  if (html !== $("info").dataset.html) {
    $("info").innerHTML = html;
    $("info").dataset.html = html;
    bindInfo();
  }
  infoKey = key;
}

function bindInfo() {
  for (const el of $("info").querySelectorAll<HTMLButtonElement>(".slot[data-index]")) {
    el.onclick = () => {
      const b = activeBuildings()[0];
      const index = Number(el.dataset.index);
      if (!b || index >= b.queue.length) return;
      send({ type: "cancel", buildings: [b.id], index }, { cost: refundOf(b.queue[index]) });
    };
  }
  for (const el of $("info").querySelectorAll<HTMLButtonElement>(".chip[data-id]")) {
    el.onclick = (e) => {
      const id = Number(el.dataset.id);
      if (e.shiftKey) {
        selected.delete(id);
        selected = new Set(selected);
        infoKey = "";
        cardKey = "";
      } else if (e.ctrlKey) select([...selected].filter((x) => typeOf(x) === typeOf(id)));
      else select([id]);
    };
  }
}

// ------------------------------------------------------------------ HUD

function renderTop() {
  if (!room) return;
  const s = room.state;
  const p = world.me(s);
  const wallet = world.wallet(s);
  for (const id of ["res-ore", "res-crystal", "res-supply"]) $(id).classList.toggle("hidden", !p);
  $("res-ore").querySelector("span")!.textContent = String(wallet.ore);
  $("res-crystal").querySelector("span")!.textContent = String(wallet.crystal);
  const supply = $("res-supply");
  supply.querySelector("span")!.textContent = `${p?.supply ?? 0}/${p?.supplyMax ?? 0}`;
  supply.classList.toggle("short", !!p && p.supply >= p.supplyMax && p.supplyMax < 100);
  const idle = p
    ? [...world.units.values()].filter((u) => u.owner === world.side && u.type === "worker" && !u.state.order && !world.isPredicted(u.id))
        .length
    : 0;
  $("idle").classList.toggle("hidden", !idle);
  $("idle").textContent = `⛏ ${idle} idle`;
  const secs = Math.floor(s.tick / TICK_RATE);
  $("clock").textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  $("spectating").classList.toggle("hidden", !!p);
  $("concede").classList.toggle("hidden", !p || s.phase !== "playing");
  const players = [...s.players].sort((a, b) => a.side - b.side);
  if (p) {
    $("versus").innerHTML = players
      .map((x) => `<b class="side-${x.side}">${escapeHtml(x.name)}</b>${x.connected ? "" : " (away)"}`)
      .join(" vs ");
  } else {
    // Observer bar: everyone's economy and army at a glance.
    $("versus").innerHTML = players
      .map((x) => {
        const units = [...world.units.values()].filter((u) => u.owner === x.side);
        const miners = units.filter((u) => u.type === "worker").length;
        const army = units.filter((u) => u.type !== "worker").reduce((n, u) => n + UNITS[u.type].supply, 0);
        return `<span class="obs" data-side="${x.side}"><b class="side-${x.side}">${escapeHtml(x.name)}</b>${x.connected || x.bot ? "" : " (away)"}
          <i class="gem ore"></i>${x.ore} <i class="gem crystal"></i>${x.crystal} ⌂ ${x.supply}/${x.supplyMax} ⛏ ${miners} ⚔ ${army}</span>`;
      })
      .join("");
  }
  const watch = $("watch");
  watch.classList.toggle("hidden", !!p);
  if (!p) {
    const html = [`<button data-watch="-1" class="${world.watch < 0 ? "on" : ""}" title="See everything (0)">All</button>`]
      .concat(
        players.map(
          (x) =>
            `<button data-watch="${x.side}" class="${world.watch === x.side ? "on" : ""}" title="See what ${escapeHtml(x.name)} sees (${x.side + 1})">${escapeHtml(x.name)}'s view</button>`,
        ),
      )
      .join("");
    if (watch.dataset.html !== html) {
      watch.innerHTML = html;
      watch.dataset.html = html;
      for (const b of watch.querySelectorAll<HTMLButtonElement>("button")) b.onclick = () => setWatch(Number(b.dataset.watch));
    }
  }
  $("mute").textContent = isMuted() ? "🔇" : "🔊";
  $("music").textContent = "🎵";
  $("music").classList.toggle("off", !music.isOn());
}

function setWatch(side: number) {
  world.setWatch(side);
  renderTop();
}

function renderResult() {
  if (!room) return;
  const s = room.state;
  const box = $("result");
  if (s.phase !== "finished") {
    box.classList.add("hidden");
    return;
  }
  if (box.dataset.shown) return;
  box.dataset.shown = "1";
  const mine = world.me(s);
  const title =
    s.winner === DRAW
      ? "Draw"
      : mine
        ? s.winner === mine.side
          ? "Victory"
          : "Defeat"
        : `${[...s.players].find((p) => p.side === s.winner)?.name ?? "?"} wins`;
  if (mine) (s.winner === mine.side ? sfx.win : sfx.lose)();
  const rows = [...s.players]
    .sort((a, b) => a.side - b.side)
    .map(
      (p) =>
        `<tr><td><b class="side-${p.side}">${escapeHtml(p.name)}</b></td><td>${p.mined}</td><td>${p.killed}</td><td>${p.lost}</td></tr>`,
    )
    .join("");
  box.innerHTML = `<h2>${title}</h2>${s.endNote ? `<p class="muted">${escapeHtml(s.endNote)}</p>` : ""}
    <table><tr><th></th><th>Mined</th><th>Killed</th><th>Lost</th></tr>${rows}</table>
    <p class="muted">${Math.floor(s.tick / TICK_RATE / 60)} min ${Math.floor(s.tick / TICK_RATE) % 60} s</p>
    <button id="leave" class="primary">Leave</button>`;
  box.classList.remove("hidden");
  $("leave").onclick = () => {
    void room?.leave();
    room = null;
    show("home");
  };
}

// ------------------------------------------------------------------ minimap

const minimap = () => $<HTMLCanvasElement>("minimap");
const miniImage = new ImageData(W, H);
const miniCanvas = document.createElement("canvas");
miniCanvas.width = W;
miniCanvas.height = H;
let miniAt = 0;
const pings: { x: number; y: number; time: number }[] = [];

function drawMinimap(now: number) {
  if (now - miniAt < 120 || !room) return;
  miniAt = now;
  const canvas = minimap();
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(rect.width * dpr)) {
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
  }
  const d = miniImage.data;
  const colors: Record<number, [number, number, number]> = {
    0: [52, 46, 40],
    1: [96, 66, 42],
    2: [82, 80, 92],
    3: [16, 15, 20],
    4: [214, 160, 50],
    5: [70, 200, 235],
  };
  for (let c = 0; c < W * H; c++) {
    const [r, g, b] = colors[world.cells[c]] ?? [0, 0, 0];
    const k = world.visible[c] ? 1 : world.explored[c] ? 0.55 : 0.3;
    d[c * 4] = r * k;
    d[c * 4 + 1] = g * k;
    d[c * 4 + 2] = b * k;
    d[c * 4 + 3] = 255;
  }
  miniCanvas.getContext("2d")!.putImageData(miniImage, 0, 0);
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(miniCanvas, 0, 0, canvas.width, canvas.height);
  const sx = canvas.width / W;
  const sy = canvas.height / H;
  const blue = world.spectator ? 0 : world.side;
  const color = (owner: number) => (owner === blue ? "#3d9bff" : "#ff5340");
  for (const g of world.ghosts.values()) {
    const s = BUILDINGS[g.type].size;
    ctx.fillStyle = "#8c2318";
    ctx.fillRect(g.x * sx, g.y * sy, s * sx, s * sy);
  }
  for (const b of room.state.buildings.values()) {
    if (!b.started || !world.buildingVisible(b)) continue;
    const s = BUILDINGS[b.type as BuildingType].size;
    ctx.fillStyle = color(b.owner);
    ctx.fillRect(b.x * sx, b.y * sy, s * sx, s * sy);
  }
  for (const u of world.units.values()) {
    if (!world.unitVisible(u)) continue;
    ctx.fillStyle = selected.has(u.id) ? "#ffffff" : color(u.owner);
    const r = Math.max(2, sx * 0.9);
    ctx.fillRect(u.x * sx - r / 2, u.y * sy - r / 2, r, r);
  }
  for (const p of pings) {
    const t = (now - p.time) / 2500;
    if (t > 1) continue;
    ctx.strokeStyle = `rgba(255,80,60,${1 - t})`;
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.arc(p.x * sx, p.y * sy, (4 + t * 14) * dpr, 0, Math.PI * 2);
    ctx.stroke();
  }
  const tl = renderer.toWorld(0, 0);
  const br = renderer.toWorld(renderer.width, renderer.height - renderer.hudHeight);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5 * dpr;
  ctx.strokeRect(tl.x * sx, tl.y * sy, (br.x - tl.x) * sx, (br.y - tl.y) * sy);
}

function minimapPoint(e: PointerEvent) {
  const rect = minimap().getBoundingClientRect();
  return { x: ((e.clientX - rect.left) / rect.width) * W, y: ((e.clientY - rect.top) / rect.height) * H };
}

// ------------------------------------------------------------------ effects from the server

function onFx(events: SimFx[]) {
  const now = performance.now();
  for (const e of events) {
    switch (e.k) {
      case "hit": {
        const attacker = world.units.get(e.from);
        if (attacker) {
          attacker.facing = Math.atan2(e.ty - e.y, e.tx - e.x);
          attacker.swing = 0;
        }
        const seen = world.spectator || isVisibleAt(e.x, e.y) || isVisibleAt(e.tx, e.ty);
        if (!seen) break;
        if (e.kind === "slinger" || e.kind === "tower") {
          renderer.addFx({
            kind: "shot",
            x: e.x,
            y: e.y,
            tx: e.tx,
            ty: e.ty,
            color: e.kind === "tower" ? 0xffd56b : 0xd9c9a8,
            life: 0.16,
            size: 0.08,
          });
          if (onScreen(e.x, e.y)) sfx.shot();
        } else {
          renderer.addFx({
            kind: "spark",
            x: e.tx + (Math.random() - 0.5) * 0.3,
            y: e.ty + (Math.random() - 0.5) * 0.3,
            tx: 0,
            ty: 0,
            color: 0xfff0c0,
            life: 0.18,
            size: 0.14,
          });
          if (onScreen(e.tx, e.ty)) sfx.melee();
        }
        break;
      }
      case "die":
        selected.delete(e.id);
        waypoints.delete(e.id);
        if (world.spectator || e.owner === world.side || isVisibleAt(e.x, e.y)) {
          const color = e.owner === (world.spectator ? 0 : world.side) ? COLORS.me : COLORS.them;
          renderer.addFx({
            kind: "death",
            x: e.x,
            y: e.y,
            tx: 0,
            ty: 0,
            color,
            life: e.building ? 0.9 : 0.5,
            size: e.building ? 1.6 : 0.5,
          });
          if (onScreen(e.x, e.y)) sfx.death();
        }
        break;
      case "dug": {
        const x = cellX(e.cell) + 0.5;
        const y = cellY(e.cell) + 0.5;
        if (world.spectator || isVisibleAt(x, y)) {
          renderer.addFx({ kind: "dust", x, y, tx: Math.random() * 6, ty: 0, color: 0x8a6a4a, life: 0.6, size: 1 });
          if (onScreen(x, y)) sfx.crumble();
        }
        break;
      }
      case "built":
        if (e.owner === world.side) {
          const b = room?.state.buildings.get(String(e.id));
          if (b)
            renderer.addFx({
              kind: "built",
              x: b.x,
              y: b.y,
              tx: 0,
              ty: 0,
              color: COLORS.select,
              life: 0.6,
              size: BUILDINGS[b.type as BuildingType].size,
            });
          sfx.built();
          toast(`${BUILDINGS[e.kind as BuildingType].name} finished`);
        }
        break;
      case "trained":
        if (e.owner === world.side) sfx.trained();
        break;
      case "researched":
        if (e.owner === world.side) {
          sfx.built();
          toast(`${TECH[e.tech as TechId].name} researched`);
        }
        break;
      case "alert":
        if (e.owner === world.side) {
          lastAlert = { x: e.x, y: e.y };
          pings.push({ x: e.x, y: e.y, time: now });
          renderer.addFx({ kind: "ping", x: e.x, y: e.y, tx: 0, ty: 0, color: 0xff5a4a, life: 1.5, size: 3 });
          if (!onScreen(e.x, e.y)) {
            sfx.alert();
            toast("You're under attack! (Space to look)", true);
          }
        }
        break;
      case "error":
        if (e.owner === world.side) error(e.text);
        break;
    }
  }
}

function isVisibleAt(x: number, y: number) {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  return inBounds(cx, cy) && world.visible[cellAt(cx, cy)] === 1;
}

function onScreen(x: number, y: number) {
  const p = renderer.toScreen(x, y);
  return p.x > -40 && p.y > -40 && p.x < renderer.width + 40 && p.y < renderer.height - renderer.hudHeight + 40;
}

// ------------------------------------------------------------------ tooltips

function refreshTip() {
  const tip = $("tip");
  if (!tipTarget || !document.body.contains(tipTarget) || !tipTarget.dataset.tip) {
    tip.classList.add("hidden");
    return;
  }
  tip.innerHTML = tipTarget.dataset.tip;
  tip.classList.remove("hidden");
  const r = tipTarget.getBoundingClientRect();
  const tr = tip.getBoundingClientRect();
  tip.style.left = `${Math.max(6, Math.min(window.innerWidth - tr.width - 6, r.left + r.width / 2 - tr.width / 2))}px`;
  tip.style.top = `${Math.max(6, r.top - tr.height - 8)}px`;
}

// ------------------------------------------------------------------ main loop

let lastFrame = performance.now();
let hudAt = 0;

function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  const s = room?.state;
  if (!s || !s.phase) return;
  if (s.phase === "lobby") {
    renderLobby(s);
    return;
  }
  show("game");
  const p = me();
  world.side = p?.side ?? -1;
  world.spectator = !p;
  world.update(s, now, dt);
  renderer.hudHeight = 184;
  if (!centered && world.units.size) {
    const spot = hallSpot(p?.side ?? 0);
    renderer.centerOn(spot.x + 1.5, spot.y + 1.5);
    centered = true;
  }
  panCamera(dt);

  // Waypoints: drop ones the unit has reached or that the server no longer has.
  for (const [id, list] of waypoints) {
    const u = world.units.get(id);
    if (!u || (!u.state.order && !world.isPredicted(id))) {
      waypoints.delete(id);
      continue;
    }
    while (list.length > 1 && Math.hypot(u.x - list[0].x, u.y - list[0].y) < 0.6) list.shift();
  }

  const pendingMarks: number[] = [];
  const pendingSites: { type: BuildingType; x: number; y: number }[] = [];
  const rallies = new Map<number, { x: number; y: number }>();
  for (const pend of world.pending) {
    if (pend.marks) pendingMarks.push(...pend.marks);
    if (pend.site) pendingSites.push(pend.site);
    if (pend.rally) for (const id of pend.rally.buildings) rallies.set(id, { x: pend.rally.x, y: pend.rally.y });
  }
  let ghost = null;
  if (mode?.kind === "build" && mouse.inside) {
    const w = renderer.toWorld(mouse.x, mouse.y);
    const spot = buildSpot(mode.building, w.x, w.y);
    ghost = { type: mode.building, ...spot, ok: !world.canPlace(s, mode.building, spot.x, spot.y) };
  }
  renderer.draw(
    {
      state: s,
      world,
      blueSide: world.spectator ? 0 : world.side,
      selected,
      hover,
      ghost,
      pendingMarks,
      pendingSites,
      rallies,
      waypoints,
      showWaypoints: shiftHeld,
      box: drag && (Math.abs(drag.x1 - drag.x0) > 5 || Math.abs(drag.y1 - drag.y0) > 5) ? { ...drag } : null,
      time: now,
    },
    dt,
  );
  drawMinimap(now);
  if (now - hudAt > 100) {
    hudAt = now;
    renderTop();
    renderInfo();
    renderResult();
  }
  renderCard();
}

function panCamera(dt: number) {
  const speed = (1100 / renderer.zoom) * dt;
  let dx = 0;
  let dy = 0;
  if (keysDown.has("ArrowLeft")) dx -= speed;
  if (keysDown.has("ArrowRight")) dx += speed;
  if (keysDown.has("ArrowUp")) dy -= speed;
  if (keysDown.has("ArrowDown")) dy += speed;
  if (mouse.inside && mouse.x >= 0 && !pan && document.hasFocus()) {
    const edge = 6;
    if (mouse.x <= edge) dx -= speed;
    if (mouse.x >= renderer.width - edge) dx += speed;
    if (mouse.y <= edge) dy -= speed;
    if (mouse.y >= renderer.height - edge) dy += speed;
  }
  if (dx || dy) {
    renderer.camX += dx;
    renderer.camY += dy;
    renderer.clampCamera();
  }
}

// ------------------------------------------------------------------ input

function bindCanvas() {
  const canvas = renderer.app.canvas;
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  canvas.addEventListener("pointerdown", (e) => {
    if (!room || room.state.phase === "lobby") return;
    canvas.setPointerCapture(e.pointerId);
    const w = renderer.toWorld(e.offsetX, e.offsetY);
    if (e.button === 1) {
      pan = { x: e.clientX, y: e.clientY, camX: renderer.camX, camY: renderer.camY };
      e.preventDefault();
      return;
    }
    if (e.button === 2) {
      if (mode) return setMode(null);
      if (world.side >= 0) smart(w.x, w.y, e.shiftKey);
      return;
    }
    if (e.button !== 0) return;
    if (mode && mode.kind !== "dig") return useMode(w.x, w.y, e.shiftKey);
    drag = { x0: e.offsetX, y0: e.offsetY, x1: e.offsetX, y1: e.offsetY, dig: mode?.kind === "dig", unmark: e.ctrlKey };
  });
  canvas.addEventListener("pointermove", (e) => {
    mouse.x = e.offsetX;
    mouse.y = e.offsetY;
    mouse.inside = true;
    if (pan) {
      renderer.camX = pan.camX - (e.clientX - pan.x) / renderer.zoom;
      renderer.camY = pan.camY - (e.clientY - pan.y) / renderer.zoom;
      renderer.clampCamera();
    }
    if (drag) {
      drag.x1 = e.offsetX;
      drag.y1 = e.offsetY;
    }
    const w = renderer.toWorld(e.offsetX, e.offsetY);
    hover = entityAt(w.x, w.y)?.id ?? 0;
  });
  canvas.addEventListener("pointerup", (e) => {
    if (e.button === 1) pan = null;
    if (e.button !== 0 || !drag) return;
    const d = drag;
    drag = null;
    const moved = Math.abs(d.x1 - d.x0) > 5 || Math.abs(d.y1 - d.y0) > 5;
    if (d.dig) {
      const a = renderer.toWorld(d.x0, d.y0);
      const b = renderer.toWorld(d.x1, d.y1);
      orderDig(myUnits(), Math.floor(a.x), Math.floor(a.y), Math.floor(b.x), Math.floor(b.y), e.shiftKey, d.unmark || e.ctrlKey);
      if (!e.shiftKey) setMode(null);
      return;
    }
    if (moved) boxSelect(d.x0, d.y0, d.x1, d.y1, e.shiftKey);
    else {
      const w = renderer.toWorld(d.x0, d.y0);
      clickSelect(w.x, w.y, e.shiftKey, e.ctrlKey);
    }
  });
  canvas.addEventListener("pointerleave", () => {
    mouse.inside = false;
  });
  canvas.addEventListener("pointerenter", (e) => {
    mouse.x = e.offsetX;
    mouse.y = e.offsetY;
    mouse.inside = true;
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      renderer.zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.offsetX, e.offsetY);
    },
    { passive: false },
  );

  const mini = minimap();
  mini.addEventListener("contextmenu", (e) => e.preventDefault());
  let miniDrag = false;
  mini.addEventListener("pointerdown", (e) => {
    const p = minimapPoint(e);
    if (e.button === 2) {
      if (world.side >= 0) smart(p.x, p.y, e.shiftKey);
      return;
    }
    if (mode && mode.kind !== "dig" && mode.kind !== "build") return useMode(p.x, p.y, e.shiftKey);
    miniDrag = true;
    mini.setPointerCapture(e.pointerId);
    renderer.centerOn(p.x, p.y);
  });
  mini.addEventListener("pointermove", (e) => {
    if (!miniDrag) return;
    const p = minimapPoint(e);
    renderer.centerOn(p.x, p.y);
  });
  mini.addEventListener("pointerup", () => {
    miniDrag = false;
  });

  document.addEventListener("mouseover", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-tip]");
    if (el !== tipTarget) {
      tipTarget = el;
      refreshTip();
    }
  });
}

function bindKeys() {
  window.addEventListener("keydown", (e) => {
    shiftHeld = e.shiftKey;
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if (!room || room.state.phase === "lobby") return;
    if (e.key.startsWith("Arrow")) {
      keysDown.add(e.key);
      e.preventDefault();
      return;
    }
    const digit = /^Digit([0-9])$/.exec(e.code);
    if (digit && world.spectator) {
      const n = Number(digit[1]);
      if (n <= 2) setWatch(n - 1);
      return;
    }
    if (digit) {
      e.preventDefault();
      controlGroup(Number(digit[1]), e.ctrlKey || e.metaKey, e.shiftKey);
      return;
    }
    if (e.key === "F1") {
      e.preventDefault();
      return selectIdleWorker();
    }
    if (e.key === "F2") {
      e.preventDefault();
      return select([...world.units.values()].filter((u) => u.owner === world.side && u.type !== "worker").map((u) => u.id));
    }
    if (e.key === "Backspace") {
      e.preventDefault();
      return jumpToHall();
    }
    if (e.key === " ") {
      e.preventDefault();
      if (lastAlert) renderer.centerOn(lastAlert.x, lastAlert.y);
      return;
    }
    if (e.key === "Escape") {
      if (mode) return setMode(null);
      if (buildMenu) {
        buildMenu = false;
        cardKey = "";
        return;
      }
      cardButtons()
        .find((b) => b.slot === 14)
        ?.run();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Grid hotkeys: the key's position on the keyboard picks the button at the same place on the card.
    const slot = GRID_CODES.indexOf(e.code);
    const button = slot >= 0 ? cardButtons().find((b) => b.slot === slot) : undefined;
    if (button) {
      e.preventDefault();
      button.run();
    }
  });
  window.addEventListener("keyup", (e) => {
    shiftHeld = e.shiftKey;
    keysDown.delete(e.key);
  });
  window.addEventListener("blur", () => {
    keysDown.clear();
    shiftHeld = false;
  });
}

function controlGroup(n: number, set: boolean, add: boolean) {
  const ids = [...selected].filter(
    (id) => world.units.get(id)?.owner === world.side || room?.state.buildings.get(String(id))?.owner === world.side,
  );
  if (set) {
    groups.set(n, ids);
    toast(`Group ${n} set`);
    return;
  }
  if (add) {
    groups.set(n, [...new Set([...(groups.get(n) ?? []), ...ids])]);
    return;
  }
  const alive = (groups.get(n) ?? []).filter((id) => world.units.has(id) || room?.state.buildings.has(String(id)));
  groups.set(n, alive);
  if (!alive.length) return;
  const now = performance.now();
  if (lastGroupKey.key === n && now - lastGroupKey.time < 350) {
    // Second tap: jump to the group.
    let x = 0;
    let y = 0;
    let count = 0;
    for (const id of alive) {
      const u = world.units.get(id);
      const b = room?.state.buildings.get(String(id));
      if (u) [x, y, count] = [x + u.x, y + u.y, count + 1];
      else if (b) [x, y, count] = [x + b.x + 1, y + b.y + 1, count + 1];
    }
    if (count) renderer.centerOn(x / count, y / count);
  }
  lastGroupKey = { key: n, time: now };
  select(alive);
}

let idleCursor = 0;
function selectIdleWorker() {
  const idle = [...world.units.values()].filter(
    (u) => u.owner === world.side && u.type === "worker" && !u.state.order && !world.isPredicted(u.id),
  );
  if (!idle.length) return;
  const u = idle[idleCursor++ % idle.length];
  select([u.id]);
  renderer.centerOn(u.x, u.y);
}

let hallCursor = 0;
function jumpToHall() {
  if (!room) return;
  const halls = [...room.state.buildings.values()].filter((b) => b.owner === world.side && b.type === "hall");
  if (!halls.length) return;
  const h = halls[hallCursor++ % halls.length];
  renderer.centerOn(h.x + 1.5, h.y + 1.5);
}

// ------------------------------------------------------------------ start

function main() {
  rendererReady = renderer.init($("stage")).then(() => {
    bindCanvas();
    requestAnimationFrame(frame);
  });
  bindKeys();
  const name = () => ({ name: $<HTMLInputElement>("name").value.trim() });
  $<HTMLInputElement>("name").value = localStorage.getItem("cave.name") ?? "";
  // ?lag=200 asks a development server to delay commands, to try the game as if the server were far away.
  const lag = Number(new URLSearchParams(location.search).get("lag")) || 0;
  $("create").onclick = () => enter(() => client.create("cave", { ...name(), lag }, CaveState));
  $("join").onclick = () => {
    const code = $<HTMLInputElement>("code").value.trim().toUpperCase();
    void enter(() => client.joinById(code, name(), CaveState));
  };
  $<HTMLInputElement>("code").onkeydown = (e) => {
    if (e.key === "Enter") $("join").click();
  };
  $("start").onclick = () => room?.send("start");
  $("add-bot").onclick = () => room?.send("bot", { add: true });
  $("idle").onclick = () => selectIdleWorker();
  $("mute").onclick = () => {
    toggleMute();
    renderTop();
  };
  $("music").onclick = () => {
    music.toggle();
    renderTop();
  };
  $("fullscreen").onclick = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => toast("Fullscreen isn't available here"));
  };
  $("concede").onclick = () => {
    const button = $("concede");
    if (button.classList.contains("confirm")) {
      room?.send("concede");
      return;
    }
    button.classList.add("confirm");
    button.textContent = "Click again to give up";
  };
  $("concede").onmouseleave = () => {
    $("concede").classList.remove("confirm");
    $("concede").textContent = "Give up";
  };
  show("home");
}

main();

// Hooks for the end-to-end tests.
(window as any).__cave = {
  get phase() {
    return room?.state.phase ?? null;
  },
  get side() {
    return world.side;
  },
  get winner() {
    return room?.state.winner ?? -1;
  },
  get spectating() {
    return world.spectator;
  },
  get watch() {
    return world.watch;
  },
  /** Units drawn on screen right now (fog applied). */
  visibleUnits() {
    return [...world.units.values()].filter((u) => world.unitVisible(u)).map((u) => ({ id: u.id, owner: u.owner }));
  },
  player() {
    const p = room ? world.me(room.state) : undefined;
    return p ? { ore: p.ore, crystal: p.crystal, supply: p.supply, supplyMax: p.supplyMax, marks: [...p.marks], ack: p.ack } : null;
  },
  units() {
    return [...world.units.values()].map((u) => ({
      id: u.id,
      owner: u.owner,
      type: u.type,
      x: u.x,
      y: u.y,
      sx: u.sx,
      sy: u.sy,
      hp: u.state.hp,
      order: u.state.order,
      carry: u.state.carry,
    }));
  },
  buildings() {
    return room
      ? [...room.state.buildings.values()].map((b) => ({
          id: b.id,
          owner: b.owner,
          type: b.type,
          x: b.x,
          y: b.y,
          hp: b.hp,
          started: b.started,
          complete: b.complete,
          queue: [...b.queue],
        }))
      : [];
  },
  cell(x: number, y: number) {
    return world.live[cellAt(x, y)];
  },
  selected() {
    return [...selected];
  },
  select(ids: number[]) {
    select(ids);
  },
  /** Page coordinates of a world point, centring the camera on it first if it's off screen. */
  toScreen(x: number, y: number, center = false) {
    if (center) renderer.centerOn(x, y);
    const p = renderer.toScreen(x, y);
    const r = renderer.app.canvas.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  },
  center(x: number, y: number) {
    renderer.centerOn(x, y);
  },
  get camera() {
    return { x: renderer.camX, y: renderer.camY, zoom: renderer.zoom, width: renderer.width, height: renderer.height };
  },
};
