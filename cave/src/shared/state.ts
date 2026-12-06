import { type SchemaType, schema, t } from "@colyseus/schema";

export const PlayerState = schema(
  {
    id: t.string(),
    name: t.string(),
    side: t.uint8(),
    connected: t.boolean().default(true),
    bot: t.boolean().default(false),
    ore: t.number().default(0),
    crystal: t.number().default(0),
    supply: t.uint8().default(0),
    supplyMax: t.uint8().default(0),
    /** Last command sequence number the server applied; the client drops predictions up to it. */
    ack: t.uint32().default(0),
    /** Rock cells this player marked for digging. */
    marks: t.array("uint16"),
    /** Finished upgrades. */
    tech: t.array("string"),
    mined: t.uint32().default(0),
    killed: t.uint16().default(0),
    lost: t.uint16().default(0),
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

export const SpectatorState = schema(
  {
    id: t.string(),
    name: t.string(),
  },
  "SpectatorState",
);
export type SpectatorState = SchemaType<typeof SpectatorState>;

export const UnitState = schema(
  {
    id: t.uint32(),
    owner: t.uint8(),
    type: t.string(),
    // float32 is plenty: the client interpolates and never re-simulates from these.
    x: t.float32(),
    y: t.float32(),
    hp: t.uint16(),
    /** 0 nothing, 1 ore, 2 crystal. */
    carry: t.uint8().default(0),
    /** Current order kind ("" when idle). */
    order: t.string().default(""),
    /** Where the current order leads, for the owner's waypoint lines. */
    tx: t.float32().default(-1),
    ty: t.float32().default(-1),
    /** 0 none, 1 mine, 2 dig, 3 attack, 4 build. */
    act: t.uint8().default(0),
  },
  "UnitState",
);
export type UnitState = SchemaType<typeof UnitState>;

export const BuildingState = schema(
  {
    id: t.uint32(),
    owner: t.uint8(),
    type: t.string(),
    x: t.uint8(),
    y: t.uint8(),
    hp: t.uint16(),
    started: t.boolean().default(false),
    complete: t.boolean().default(false),
    /** Construction ticks done. */
    progress: t.uint16().default(0),
    /** Unit types being trained or upgrade ids being researched, first one in progress. */
    queue: t.array("string"),
    /** Training ticks done on the first unit in the queue. */
    training: t.uint16().default(0),
    rallyX: t.float32().default(-1),
    rallyY: t.float32().default(-1),
    blocked: t.boolean().default(false),
  },
  "BuildingState",
);
export type BuildingState = SchemaType<typeof BuildingState>;

export const CaveState = schema(
  {
    code: t.string(),
    phase: t.string().default("lobby"),
    hostId: t.string().default(""),
    tick: t.uint32().default(0),
    /** -1 while playing, then the winning side or DRAW. */
    winner: t.int8().default(-1),
    endNote: t.string().default(""),
    players: t.array(PlayerState),
    spectators: t.array(SpectatorState),
    /** Cell kinds, row by row. */
    cells: t.array("uint8"),
    /** Rock hit points or resource left, per cell. */
    amount: t.array("uint16"),
    units: t.map(UnitState),
    buildings: t.map(BuildingState),
  },
  "CaveState",
);
export type CaveState = SchemaType<typeof CaveState>;

export type Phase = "lobby" | "playing" | "finished";
