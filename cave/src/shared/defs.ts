// Game constants. Balance numbers are tuning, not promises; see PLAN.md.

export const TICK_RATE = 20;
export const DT = 1 / TICK_RATE;

export const W = 72;
export const H = 48;
export const CELL_COUNT = W * H;

/** Cell kinds. Everything but FLOOR is solid; ORE and CRYSTAL are mined, DIRT and ROCK dug, BEDROCK never breaks. */
export const FLOOR = 0;
export const DIRT = 1;
export const ROCK = 2;
export const BEDROCK = 3;
export const ORE = 4;
export const CRYSTAL = 5;
export type CellKind = 0 | 1 | 2 | 3 | 4 | 5;

/** Hit points of a cell that can be dug. */
export const DIG_HP: Record<number, number> = { [DIRT]: 50, [ROCK]: 150 };

export const RESOURCES = {
  ore: { cell: ORE, carry: 5, mineSeconds: 1.4, main: 500, natural: 400, vein: 150 },
  crystal: { cell: CRYSTAL, carry: 4, mineSeconds: 2, main: 300, natural: 300, center: 400 },
} as const;
export type Resource = keyof typeof RESOURCES;

export const START = { workers: 6, ore: 100, crystal: 0 };
export const MAX_SUPPLY = 100;
export const QUEUE_LIMIT = 5;
/** Fraction of a building's cost refunded when it's cancelled while under construction (SC2 uses 75%). */
export const CANCEL_REFUND = 0.75;

export type UnitType = "worker" | "grunt" | "slinger" | "golem";
export type BuildingType = "hall" | "hut" | "barracks" | "workshop" | "tower";

export interface Cost {
  ore: number;
  crystal: number;
}

export interface UnitDef {
  name: string;
  hp: number;
  /** Cells per second. */
  speed: number;
  radius: number;
  damage: number;
  /** Extra damage against buildings. */
  vsBuilding: number;
  /** Gap between the edges of attacker and target, in cells. */
  range: number;
  cooldown: number;
  vision: number;
  cost: Cost;
  seconds: number;
  supply: number;
  /** Rock hit points removed per second, 0 if it can't dig. */
  dig: number;
  from: BuildingType;
  hotkey: string;
  blurb: string;
}

export const UNITS: Record<UnitType, UnitDef> = {
  worker: {
    name: "Miner",
    hp: 40,
    speed: 3.2,
    radius: 0.3,
    damage: 5,
    vsBuilding: 0,
    range: 0.2,
    cooldown: 1,
    vision: 7,
    cost: { ore: 50, crystal: 0 },
    seconds: 12,
    supply: 1,
    dig: 30,
    from: "hall",
    hotkey: "E",
    blurb: "Mines ore and crystal, digs tunnels and builds.",
  },
  grunt: {
    name: "Grunt",
    hp: 85,
    speed: 3,
    radius: 0.34,
    damage: 8,
    vsBuilding: 0,
    range: 0.25,
    cooldown: 0.8,
    vision: 7,
    cost: { ore: 50, crystal: 0 },
    seconds: 15,
    supply: 1,
    dig: 0,
    from: "barracks",
    hotkey: "Q",
    blurb: "Tough melee fighter. Cheap, ore only.",
  },
  slinger: {
    name: "Slinger",
    hp: 50,
    speed: 3,
    radius: 0.3,
    damage: 9,
    vsBuilding: 0,
    range: 4.5,
    cooldown: 1.2,
    vision: 8,
    cost: { ore: 50, crystal: 25 },
    seconds: 18,
    supply: 1,
    dig: 0,
    from: "barracks",
    hotkey: "W",
    blurb: "Ranged attacker. Fragile; keep it behind grunts.",
  },
  golem: {
    name: "Golem",
    hp: 320,
    speed: 2.2,
    radius: 0.46,
    damage: 24,
    vsBuilding: 24,
    range: 0.3,
    cooldown: 1.6,
    vision: 7,
    cost: { ore: 125, crystal: 100 },
    seconds: 30,
    supply: 3,
    dig: 110,
    from: "workshop",
    hotkey: "Q",
    blurb: "Heavy brute. Double damage to buildings and digs through rock fast.",
  },
};

export interface BuildingDef {
  name: string;
  size: number;
  hp: number;
  cost: Cost;
  seconds: number;
  supply: number;
  vision: number;
  trains: UnitType[];
  requires: BuildingType | null;
  hotkey: string;
  blurb: string;
  damage?: number;
  range?: number;
  cooldown?: number;
}

export const BUILDINGS: Record<BuildingType, BuildingDef> = {
  hall: {
    name: "Hall",
    size: 3,
    hp: 1500,
    cost: { ore: 400, crystal: 0 },
    seconds: 70,
    supply: 10,
    vision: 9,
    trains: ["worker"],
    requires: null,
    hotkey: "H",
    blurb: "Trains miners. Miners drop ore and crystal here. +10 supply.",
  },
  hut: {
    name: "Hut",
    size: 2,
    hp: 400,
    cost: { ore: 100, crystal: 0 },
    seconds: 20,
    supply: 8,
    vision: 6,
    trains: [],
    requires: null,
    hotkey: "U",
    blurb: "+8 supply.",
  },
  barracks: {
    name: "Barracks",
    size: 3,
    hp: 1000,
    cost: { ore: 150, crystal: 0 },
    seconds: 40,
    supply: 0,
    vision: 7,
    trains: ["grunt", "slinger"],
    requires: null,
    hotkey: "B",
    blurb: "Trains grunts and slingers.",
  },
  workshop: {
    name: "Workshop",
    size: 3,
    hp: 900,
    cost: { ore: 150, crystal: 100 },
    seconds: 45,
    supply: 0,
    vision: 7,
    trains: ["golem"],
    requires: "barracks",
    hotkey: "W",
    blurb: "Builds golems. Needs a barracks.",
  },
  tower: {
    name: "Tower",
    size: 1,
    hp: 450,
    cost: { ore: 100, crystal: 50 },
    seconds: 30,
    supply: 0,
    vision: 9,
    trains: [],
    requires: "barracks",
    hotkey: "T",
    blurb: "Shoots enemies within 6 cells. Small enough to plug a tunnel. Needs a barracks.",
    damage: 12,
    range: 6,
    cooldown: 1,
  },
};

export const UNIT_TYPES = Object.keys(UNITS) as UnitType[];
export const BUILDING_TYPES = Object.keys(BUILDINGS) as BuildingType[];

/** How far idle and attack-moving units look for something to fight, beyond their range. */
export const ACQUIRE_EXTRA = 3;
/** Cells a unit's edge may be from a cell or building to mine, dig, build or drop off there. */
export const REACH = 0.45;
