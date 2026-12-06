import { type Client, type Delayed, Room } from "colyseus";
import { type BotMemory, botStep, createBot } from "../shared/bot";
import {
  CELL_COUNT,
  type Command,
  type Game,
  type Side,
  TICK_RATE,
  buildTicks,
  command,
  createGame,
  forfeit,
  step,
  supplyMax,
  supplyUsed,
} from "../shared/sim";
import { BuildingState, CaveState, PlayerState, SpectatorState, UnitState } from "../shared/state";

const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODES_CHANNEL = "$cave-codes";
const MAX_NAME_LENGTH = 16;
const MAX_SPECTATORS = 8;
export const RECONNECT_SECONDS = 60;
const BOT_ID = "bot";

export function normalizeName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH) : "";
  return name || "Player";
}

export class CaveRoom extends Room<{ state: CaveState }> {
  maxClients = 2 + MAX_SPECTATORS;
  state = new CaveState();
  // Patches go out every tick so movement is never more than one tick stale.
  patchRate = 1000 / TICK_RATE;
  game: Game | null = null;
  bots: BotMemory[] = [];
  private forfeitTimers = new Map<number, Delayed>();
  private fakeLag = 0;

  messages = {
    start: (client: Client) => {
      if (client.sessionId !== this.state.hostId || this.state.phase !== "lobby" || this.state.players.length !== 2) return;
      this.game = createGame(Math.floor(Math.random() * 2147483646) + 1);
      this.bots = [...this.state.players].filter((p) => p.bot).map((p) => createBot(p.side as Side));
      this.state.phase = "playing";
      this.sync(this.game, true);
      this.setSimulationInterval(() => this.tick(), 1000 / TICK_RATE);
    },

    cmd: (client: Client, message: Command & { seq?: unknown }) => {
      // Testing aid (not in production): a room created with `lag` delays commands like a distant server would.
      if (this.fakeLag > 0) this.clock.setTimeout(() => this.applyCommand(client, message), this.fakeLag);
      else this.applyCommand(client, message);
    },

    concede: (client: Client) => {
      const player = this.state.players.find((p) => p.id === client.sessionId);
      if (!this.game || !player || this.state.phase !== "playing") return;
      this.state.endNote = `${player.name} gave up`;
      forfeit(this.game, player.side as Side);
      this.finishIfOver(this.game);
    },

    /** Host action in the lobby: fill an empty seat with a bot, or remove one. Two bots make a match to watch. */
    bot: (client: Client, message: { add?: unknown; id?: unknown }) => {
      if (client.sessionId !== this.state.hostId || this.state.phase !== "lobby") return;
      if (message?.add === false) {
        const index = this.state.players.findIndex((p) => p.bot && (message.id === undefined || p.id === message.id));
        if (index !== -1) this.state.players.splice(index, 1);
        return;
      }
      if (this.state.players.length >= 2) return;
      const id = this.state.players.some((p) => p.id === BOT_ID) ? `${BOT_ID}2` : BOT_ID;
      this.addPlayer(id, id === BOT_ID ? "Cave bot" : "Cave bot 2");
      this.state.players.find((p) => p.id === id)!.bot = true;
    },

    /** Host action in the lobby: moves someone between the players and the spectators. */
    spectate: (client: Client, message: { id?: unknown; spectate?: unknown }) => {
      if (client.sessionId !== this.state.hostId || this.state.phase !== "lobby") return;
      const id = String(message?.id);
      const player = this.state.players.find((p) => p.id === id && !p.bot);
      const spectator = this.state.spectators.find((sp) => sp.id === id);
      if (message?.spectate === true && player) {
        this.state.players.splice(this.state.players.indexOf(player), 1);
        this.state.spectators.push(new SpectatorState({ id, name: player.name }));
      } else if (message?.spectate === false && spectator && this.state.players.length < 2) {
        this.state.spectators.splice(this.state.spectators.indexOf(spectator), 1);
        this.addPlayer(id, spectator.name);
      }
    },
  };

  /** Every player action. Applied as soon as it arrives, not on the next tick, to keep input latency down. */
  private applyCommand(client: Client, message: Command & { seq?: unknown }) {
    const player = this.state.players.find((p) => p.id === client.sessionId);
    if (!this.game || !player || this.state.phase !== "playing" || typeof message !== "object" || !message) return;
    let error: string | null;
    try {
      error = command(this.game, player.side as Side, message);
    } catch {
      error = "That didn't work";
    }
    const seq = Number(message.seq);
    if (Number.isInteger(seq) && seq > 0) this.game.players[player.side].ack = Math.max(this.game.players[player.side].ack, seq);
    if (error) client.send("error", error);
    this.sync(this.game);
  }

  async onCreate(options: { lag?: unknown }) {
    if (process.env.NODE_ENV !== "production") this.fakeLag = Math.max(0, Math.min(1000, Number(options?.lag) || 0));
    this.roomId = await this.generateCode();
    this.state.code = this.roomId;
  }

  async onDispose() {
    await this.presence.srem(CODES_CHANNEL, this.roomId);
  }

  onJoin(client: Client, options: { name?: unknown }) {
    const name = normalizeName(options?.name);
    const sameName = (p: { name: string }) => p.name.toLowerCase() === name.toLowerCase();
    const player = this.state.players.find(sameName);
    if (this.state.phase === "playing" && player && !player.connected && !player.bot) {
      player.id = client.sessionId;
      this.reconnected(player);
      return;
    }
    if (player || this.state.spectators.some(sameName)) throw new Error("That name is already taken in this room");
    if (this.state.phase === "lobby" && this.state.players.length < 2) this.addPlayer(client.sessionId, name);
    else this.state.spectators.push(new SpectatorState({ id: client.sessionId, name }));
    if (!this.state.hostId) this.state.hostId = client.sessionId;
  }

  private addPlayer(id: string, name: string) {
    const side = this.state.players.some((p) => p.side === 0) ? 1 : 0;
    this.state.players.push(new PlayerState({ id, name, side }));
  }

  onDrop(client: Client) {
    const player = this.state.players.find((p) => p.id === client.sessionId);
    if (!player || this.state.phase !== "playing") return;
    this.allowReconnection(client, RECONNECT_SECONDS);
    this.disconnected(player);
  }

  onReconnect(client: Client) {
    const player = this.state.players.find((p) => p.id === client.sessionId);
    if (player) this.reconnected(player);
  }

  onLeave(client: Client) {
    const index = this.state.players.findIndex((p) => p.id === client.sessionId);
    const spectator = this.state.spectators.findIndex((sp) => sp.id === client.sessionId);
    if (spectator !== -1) this.state.spectators.splice(spectator, 1);
    else if (index === -1) return;
    else if (this.state.phase === "lobby") this.state.players.splice(index, 1);
    else this.disconnected(this.state.players[index]);
    if (this.state.hostId === client.sessionId) {
      this.state.hostId =
        this.state.players.find((p) => p.connected && !p.bot && p.id !== client.sessionId)?.id ?? this.state.spectators[0]?.id ?? "";
    }
  }

  private disconnected(player: PlayerState) {
    player.connected = false;
    if (this.state.phase !== "playing" || this.forfeitTimers.has(player.side)) return;
    this.forfeitTimers.set(
      player.side,
      this.clock.setTimeout(() => {
        this.forfeitTimers.delete(player.side);
        if (player.connected || !this.game) return;
        this.state.endNote = `${player.name} left`;
        forfeit(this.game, player.side as Side);
        this.finishIfOver(this.game);
      }, RECONNECT_SECONDS * 1000),
    );
  }

  private reconnected(player: PlayerState) {
    player.connected = true;
    this.forfeitTimers.get(player.side)?.clear();
    this.forfeitTimers.delete(player.side);
  }

  private tick() {
    const game = this.game;
    if (!game || this.state.phase !== "playing") return;
    for (const bot of this.bots) botStep(game, bot);
    step(game);
    this.sync(game);
    this.finishIfOver(game);
  }

  private finishIfOver(game: Game) {
    if (game.winner === -1 || this.state.phase !== "playing") return;
    this.sync(game);
    this.state.phase = "finished";
    this.state.winner = game.winner;
    this.setSimulationInterval(undefined);
    for (const timer of this.forfeitTimers.values()) timer.clear();
    this.forfeitTimers.clear();
  }

  private sync(game: Game, full = false) {
    const s = this.state;
    s.tick = game.tick;
    if (full) {
      s.cells.clear();
      s.amount.clear();
      for (let c = 0; c < CELL_COUNT; c++) {
        s.cells.push(game.cells[c]);
        s.amount.push(game.amount[c]);
      }
      game.dirty.clear();
    }
    for (const c of game.dirty) {
      if (s.cells[c] !== game.cells[c]) s.cells[c] = game.cells[c];
      if (s.amount[c] !== game.amount[c]) s.amount[c] = game.amount[c];
    }
    game.dirty.clear();

    for (const view of s.players) {
      const side = view.side as Side;
      const p = game.players[side];
      set(view, "ore", p.ore);
      set(view, "crystal", p.crystal);
      set(view, "supply", supplyUsed(game, side));
      set(view, "supplyMax", supplyMax(game, side));
      set(view, "ack", p.ack);
      set(view, "mined", p.mined);
      set(view, "killed", p.killed);
      set(view, "lost", p.lost);
      if (view.tech.length !== p.tech.size) {
        view.tech.clear();
        for (const t of p.tech) view.tech.push(t);
      }
      const marks = [...p.marks].sort((a, b) => a - b);
      if (marks.length !== view.marks.length || marks.some((m, i) => view.marks[i] !== m)) {
        view.marks.clear();
        for (const m of marks) view.marks.push(m);
      }
    }

    for (const key of [...s.units.keys()]) if (!game.units.has(Number(key))) s.units.delete(key);
    for (const u of game.units.values()) {
      let view = s.units.get(String(u.id));
      if (!view) {
        view = new UnitState({ id: u.id, owner: u.owner, type: u.type, x: u.x, y: u.y, hp: u.hp });
        s.units.set(String(u.id), view);
      }
      const order = u.orders[0];
      let tx = -1;
      let ty = -1;
      if (order && (order.k === "move" || order.k === "amove")) [tx, ty] = [order.x, order.y];
      set(view, "x", u.x);
      set(view, "y", u.y);
      set(view, "hp", Math.max(0, Math.ceil(u.hp)));
      set(view, "carry", u.carryAmount ? (u.carry === "ore" ? 1 : 2) : 0);
      set(view, "order", order?.k ?? "");
      set(view, "tx", tx);
      set(view, "ty", ty);
      set(view, "act", u.act);
    }

    for (const key of [...s.buildings.keys()]) if (!game.buildings.has(Number(key))) s.buildings.delete(key);
    for (const b of game.buildings.values()) {
      let view = s.buildings.get(String(b.id));
      if (!view) {
        view = new BuildingState({ id: b.id, owner: b.owner, type: b.type, x: b.x, y: b.y, hp: Math.ceil(b.hp) });
        s.buildings.set(String(b.id), view);
      }
      set(view, "hp", Math.max(0, Math.ceil(b.hp)));
      set(view, "started", b.started);
      set(view, "complete", b.complete);
      set(view, "progress", Math.min(b.progress, buildTicks(b.type)));
      set(view, "training", b.queue[0]?.progress ?? 0);
      set(view, "rallyX", b.rallyX);
      set(view, "rallyY", b.rallyY);
      set(view, "blocked", b.blocked);
      if (b.queue.length !== view.queue.length || b.queue.some((q, i) => view.queue[i] !== (q.unit ?? q.tech))) {
        view.queue.clear();
        for (const q of b.queue) view.queue.push((q.unit ?? q.tech)!);
      }
    }

    if (game.events.length) this.broadcast("fx", game.events.splice(0));
  }

  private async generateCode(): Promise<string> {
    const used = await this.presence.smembers(CODES_CHANNEL);
    let code: string;
    do {
      code = Array.from({ length: 4 }, () => CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)]).join("");
    } while (used.includes(code));
    await this.presence.sadd(CODES_CHANNEL, code);
    return code;
  }
}

/** Assigns only when the value changed, so unchanged fields don't go out in the patch. */
function set<T extends object, K extends keyof T>(view: T, key: K, value: T[K]) {
  if (view[key] !== value) view[key] = value;
}
