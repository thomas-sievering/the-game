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
export type BuildingType = "hall" | "hut" | "barracks" | "workshop" | "tower" | "forge" | "assayer";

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
  /** Upgrades researched here. */
  research: TechId[];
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
    research: [],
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
    research: [],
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
    research: [],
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
    research: [],
    requires: "barracks",
    hotkey: "W",
    blurb: "Builds golems. Needs a barracks.",
  },
  tower: {
    name: "Tower",
    size: 1,
    hp: 650,
    cost: { ore: 100, crystal: 50 },
    seconds: 30,
    supply: 0,
    vision: 9,
    trains: [],
    research: [],
    requires: "barracks",
    hotkey: "T",
    blurb: "Shoots enemies within 6.5 cells. Small enough to plug a tunnel. Needs a barracks.",
    damage: 20,
    range: 6.5,
    cooldown: 0.9,
  },
  forge: {
    name: "Forge",
    size: 2,
    hp: 750,
    cost: { ore: 150, crystal: 0 },
    seconds: 35,
    supply: 0,
    vision: 6,
    trains: [],
    research: ["weapons1", "weapons2", "armor1", "armor2", "slings", "hide", "bolts"],
    requires: "barracks",
    hotkey: "F",
    blurb: "Researches upgrades for your army and towers. Needs a barracks.",
  },
  assayer: {
    name: "Assayer",
    size: 2,
    hp: 600,
    cost: { ore: 125, crystal: 0 },
    seconds: 30,
    supply: 0,
    vision: 6,
    trains: [],
    research: ["carts", "sieves", "picks", "boots"],
    requires: null,
    hotkey: "Y",
    blurb: "Researches upgrades for mining, digging and your miners.",
  },
};

export type TechId = "weapons1" | "weapons2" | "armor1" | "armor2" | "slings" | "hide" | "bolts" | "carts" | "sieves" | "picks" | "boots";

export interface TechDef {
  name: string;
  building: BuildingType;
  cost: Cost;
  seconds: number;
  /** Needs this upgrade finished first, and/or this building. */
  after?: TechId;
  needs?: BuildingType;
  /** Command card slot (0–14); a level 2 upgrade takes its level 1's slot once that is done. */
  slot: number;
  blurb: string;
}

export const TECH: Record<TechId, TechDef> = {
  weapons1: {
    name: "Weapons 1",
    building: "forge",
    cost: { ore: 100, crystal: 50 },
    seconds: 45,
    slot: 0,
    blurb: "Grunts, slingers and golems deal +1 damage.",
  },
  weapons2: {
    name: "Weapons 2",
    building: "forge",
    cost: { ore: 175, crystal: 125 },
    seconds: 60,
    after: "weapons1",
    slot: 0,
    blurb: "Another +1 damage for grunts, slingers and golems.",
  },
  armor1: {
    name: "Armor 1",
    building: "forge",
    cost: { ore: 100, crystal: 50 },
    seconds: 45,
    slot: 1,
    blurb: "Grunts, slingers and golems take 1 less damage from every hit.",
  },
  armor2: {
    name: "Armor 2",
    building: "forge",
    cost: { ore: 175, crystal: 125 },
    seconds: 60,
    after: "armor1",
    slot: 1,
    blurb: "Another 1 less damage taken per hit.",
  },
  slings: {
    name: "Long slings",
    building: "forge",
    cost: { ore: 100, crystal: 100 },
    seconds: 50,
    slot: 2,
    blurb: "Slingers reach 1 cell further.",
  },
  hide: {
    name: "Stone hide",
    building: "forge",
    cost: { ore: 150, crystal: 150 },
    seconds: 60,
    needs: "workshop",
    slot: 3,
    blurb: "Golems get +100 hit points. Needs a workshop.",
  },
  bolts: {
    name: "Bolt throwers",
    building: "forge",
    cost: { ore: 100, crystal: 75 },
    seconds: 45,
    slot: 4,
    blurb: "Towers deal +8 damage and reach 1 cell further.",
  },
  carts: {
    name: "Ore carts",
    building: "assayer",
    cost: { ore: 100, crystal: 0 },
    seconds: 40,
    slot: 0,
    blurb: "Miners carry 6 ore per trip instead of 5.",
  },
  sieves: {
    name: "Crystal sieves",
    building: "assayer",
    cost: { ore: 75, crystal: 75 },
    seconds: 45,
    slot: 1,
    blurb: "Miners carry 5 crystal per trip instead of 4.",
  },
  picks: {
    name: "Steel picks",
    building: "assayer",
    cost: { ore: 75, crystal: 25 },
    seconds: 35,
    slot: 2,
    blurb: "Miners and golems dig 60% faster.",
  },
  boots: {
    name: "Miner boots",
    building: "assayer",
    cost: { ore: 100, crystal: 50 },
    seconds: 40,
    slot: 3,
    blurb: "Miners walk 20% faster.",
  },
};
export const TECH_IDS = Object.keys(TECH) as TechId[];

export const UNIT_TYPES = Object.keys(UNITS) as UnitType[];
export const BUILDING_TYPES = Object.keys(BUILDINGS) as BuildingType[];

/** How far idle and attack-moving units look for something to fight, beyond their range. */
export const ACQUIRE_EXTRA = 3;
/** Cells a unit's edge may be from a cell or building to mine, dig, build or drop off there. */
export const REACH = 0.45;
