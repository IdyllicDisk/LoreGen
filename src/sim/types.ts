export type Terrain = "plains" | "coast" | "forest" | "hills" | "desert" | "mountains"

export type WeatherCondition = "clear" | "rain" | "storm" | "snow" | "heat"

export type OrderType = "develop" | "move" | "attack" | "declare" | "enlist" | "settle" | "mine" | "train" | "expand" | "bolster" | "trade" | "assemble" | "fish" | "sail" | "land" | "quell"

export type DevelopFocus = "farm" | "timber" | "ore" | "stone"

/** Building materials. Mine produces them; train, expand and bolster spend them. */
export type Material = "timber" | "ore" | "stone"
/** Everything a region stores, and so everything a move order can carry besides people. */
export type Resource = "food" | Material
export const RESOURCE_KINDS: readonly Resource[] = ["food", "timber", "ore", "stone"]

export function isResource(value: unknown): value is Resource {
  return typeof value === "string" && (RESOURCE_KINDS as readonly string[]).includes(value)
}

/** Bandits and riots trouble a region from within. Wars between nations are kept apart, in World.wars. */
export type ConflictKind = "bandits" | "riot"

/** What a declare order declares towards another nation. */
export type Stance = "war" | "peace" | "alliance" | "surrender"

/** What a proposal to another nation offers: an alliance, peace, or the sender's surrender (it becomes the other's vassal). */
export type RequestKind = "alliance" | "peace" | "surrender"

/** Two nations at war. It lasts until they make peace (or ally); attacks on each other's land need one. */
export interface War {
  a: string
  b: string
  /** The nation that declared it. */
  declaredBy: string
  startedTick: number
}

export interface Resources {
  food: number
  timber: number
  ore: number
  stone: number
}

export interface Region {
  id: number
  name: string
  /** World map only: the region's fixed code (e.g. "CAN") and a short label for the map. */
  code?: string
  short?: string
  x: number
  y: number
  /** World map only: the map wraps round at this width, so a route across the date line is short. */
  wrapWidth?: number
  /**
   * Neighbours reached over water. On the world map these are a subset of `neighbors`. On a random map's island they are the
   * only link to the mainland: boats sail over them (see seaRoute), but no path leads that way.
   */
  seaNeighbors?: number[]
  /** Random map only: set on the regions of the island that no path connects to the mainland. */
  island?: boolean
  terrain: Terrain
  farmability: number
  temperature: number
  condition: WeatherCondition
  resources: Resources
  workers: number
  soldiers: number
  /** Settled farmers. They count towards population and stay in the region. With any farmers a region harvests food every so many ticks, fewer the more farmers it has. Made by settle. */
  farmers: number
  /** Ticks since the region last harvested. */
  farmProgress: number
  training: number
  health: number
  morale: number
  /** Fortification, 0 to 100. Raised by bolster; strengthens defenders in battle. */
  defense: number
  /** Most workers, soldiers and farmers the region supports, up to 100. Raised by expand; growth stops here. */
  popMax: number
  ownerId: string | null
  neighbors: number[]
}

/** Two nations are either allied or not; both hold an entry for the other. */
export interface Alliance {
  nationId: string
  /** The alliance ends peacefully at this tick. Both nations hold the same value. */
  endsTick: number
}

/** One nation's offer of an alliance to another. A human target answers it; bots agree on the spot. */
export interface AllianceRequest {
  id: string
  fromNationId: string
  toNationId: string
  createdTick: number
  /** The proposal lapses at this tick if nobody has answered. */
  expiresTick: number
  /**
   * What is proposed: an alliance, peace (the end of a war), or the sender's surrender, which makes it the vassal of the
   * nation that is asked. Absent in older saves, which only had alliances.
   */
  kind?: RequestKind
  /** How many ticks the alliance lasts once it is accepted. Zero for peace and surrender. */
  lengthTicks: number
  status: "pending" | "accepted" | "declined" | "expired"
  /** Tick at which it stopped being pending. Declined and lapsed proposals start a cooldown from here. */
  resolvedTick?: number
}

/** How a finished game ended and who won. The world stops ticking once this is set. */
export interface GameOver {
  tick: number
  reason: "last-standing" | "all-allied"
  winnerNationId: string
}

export interface Nation {
  id: string
  name: string
  color: string
  wealth: number
  skill: number
  isBot: boolean
  max_regions?: number
  alliances: Alliance[]
  /** Tax rate, a whole percentage from 0 to 100. Older saves have none, which counts as DEFAULT_TAX. */
  tax?: number
  /** Wealth spent on trades since the last tick, so a nation that spent its last coin is not counted as broke. */
  spent?: number
  /** True once the nation has been announced destroyed for holding no region, until it holds one again. */
  destroyed?: boolean
  /**
   * Set once the nation has surrendered: the id of the victor, whose vassal it is. A vassal keeps its land but follows its
   * victor in war, peace and alliance, pays it half of what it earns, and cannot enlist, attack or declare anything but war on
   * that victor.
   */
  vassalOf?: string
  /**
   * How many times a vassal has declared war on its victor with no peace between them since. At REVOLT_DECLARATIONS it is
   * free, and at war with the victor. Absent when it has not.
   */
  revolt?: number
  /** The tick at which this nation last declared war on each other nation, by id: it must wait before it declares war on that one again. */
  warDeclared?: Record<string, number>
  /** The commands this nation has finished, oldest first: what the nation card showed while they were in progress. */
  pastCommands?: PastCommand[]
  /** The nation's hero. Null once it is lost, which is for good. Bots have none, and older saves get one on load. */
  hero?: Hero | null
}

/** The abilities a hero can gain (see ABILITIES in abilities.ts). Not to be confused with a nation's skill, which sets its action slots. */
export type AbilityId =
  | "siege-weapons"
  | "powerful"
  | "armored"
  | "knight"
  | "duelist"
  | "wizard"
  | "merchant"
  | "scout"
  | "folk-hero"
  | "infiltrator"
  | "cavalry"
  | "archer"
  | "builder"
  | "drill-sergeant"
  | "industrial-technology"
  | "captain"
  | "military-intelligence"
  | "guerrilla-tactics"
  | "siege-tactics"
  | "medic"

/** A nation's hero (see hero.ts). */
export interface Hero {
  /** The region it stands in, or, while it is away, the one it last stood in. */
  regionId: number
  /** The move or attack order it is away on. */
  orderId?: string
  /** The boat it is aboard. */
  boatId?: number
  /** Power lost for good, one point at a time. */
  wounds: number
  abilities: AbilityId[]
  /** What dealings with other players' nations have offered it, one entry for each nation. */
  offers: AbilityOffer[]
  /** The regions it has entered, whose first visit is over. */
  visited: number[]
}

/** The two abilities another nation holds for a hero. They never change. */
export interface AbilityOffer {
  nationId: string
  options: AbilityId[]
  /** How many of them the player may still take now. */
  picks: number
}

/** How a command left the "in progress" list. */
export type PastOutcome = "finished" | "cancelled" | "interrupted"

/** A command that is no longer in progress, kept for the nation's history. */
export interface PastCommand {
  /** The order's id. */
  id: string
  /** The line the nation card showed while it was in progress, e.g. "develop farming at Fenmoor with 4 workers". */
  text: string
  startedTick: number
  endedTick: number
  outcome: PastOutcome
}

export interface GameOrder {
  id: string
  nationId: string
  status: "active" | "resolved" | "interrupted"
  type: OrderType
  targetRegionId: number
  fromRegionId: number | null
  allyNationId: string | null
  focus: DevelopFocus | null
  unit: "workers" | "soldiers" | Resource | null
  lockedWorkers: number
  lockedSoldiers: number
  training: number
  health: number
  morale: number
  /** True on a move or attack order the nation's hero is on, alone (then `lockedSoldiers` is 0) or with soldiers. */
  hero?: boolean
  /** The boat an assemble, fish, sail or land order concerns. */
  boatId?: number
  /** What a declare order declares: war, peace, alliance or surrender. */
  stance?: Stance
  startedTick: number
  duration: number
  resolvesAtTick: number
  /** Set once the nation has asked to cancel: the tick on which the order is called off and its slot freed. */
  cancelAtTick?: number
  /** True on an order that was called off (its status is then "interrupted"). */
  cancelled?: boolean
  /** The words that describe the order, written when it was given (see orderText). Orders from older saves have none. */
  line?: string
  /** Set once the order has been copied into its nation's pastCommands, so that it is only ever copied once. */
  archived?: boolean
  /** Materials committed up front by train, expand and bolster, the load of a move that carries a resource, the units a trade buys, or the length in ticks of the alliance an alliance order proposes. */
  amount?: number
}

export interface Conflict {
  id: string
  kind: ConflictKind
  /** The region the conflict is in, or -1 when it is aboard a boat (see boatId). */
  regionId: number
  /** Set when the conflict is aboard a boat. */
  boatId?: number
  intensity: number
}

/**
 * A boat floating off the shores of a region. It carries people and goods of its own, eats its own food and can be
 * troubled by bandits and riots, but its people never multiply. Only one boat can lie off a shore at a time.
 */
export interface Boat {
  /** Shown as "Boat 3". */
  id: number
  nationId: string
  /** The region whose shores the boat lies off. Any region has shores; only a coast region can be landed on. */
  regionId: number
  workers: number
  soldiers: number
  farmers: number
  resources: Resources
  training: number
  health: number
  morale: number
  /** The tick at which a boat still being assembled is finished. Absent once it is afloat. */
  readyTick?: number
  /**
   * Where the boat's people set out from, in the order they were loaded. They count towards those regions' population
   * (for taxes, population max and births) until they land. Absent in older saves, which normalizeWorld fills in.
   */
  origins?: { regionId: number; people: number }[]
}

export interface LogEntry {
  id: number
  tick: number
  audience: "public" | string
  text: string
  narration?: string
  numbers?: Record<string, number>
}

export interface Outcome {
  orderId: string
  nationId: string
  type: OrderType
  success: boolean
  interrupted: boolean
  numbers: Record<string, number>
  summary: string
}

/** Which map a world is played on: a random landmass, or the real-world map. */
export type MapKind = "random" | "world"

export interface World {
  /** What bot governments remember of recent invasions (see complex/state.ts). Added on first use. */
  botMemory?: import("./complex/state.js").BotMemory
  /** Absent in older saves, which are all random maps. */
  mapKind?: MapKind
  /** Wars now being fought. Added on load to saves from before declared wars. */
  wars: War[]
  seed: number
  tick: number
  nextId: number
  randomEvents: boolean
  botsEnabled: boolean
  /** Workers multiply slowly (each birth costs food) and everyone eats each tick. Absent in older saves, which count as on. */
  populationGrowth?: boolean
  /** Regions pay taxes and the nation pays upkeep each tick. Absent in older saves, which count as on. */
  economy?: boolean
  /** Region ids offered to players as homelands, in order. Absent in older saves, which use PLAYER_STARTS. */
  playerStarts?: number[]
  regions: Region[]
  nations: Nation[]
  orders: GameOrder[]
  conflicts: Conflict[]
  /** Boats afloat or being assembled. Absent in older saves, which normalizeWorld fills in. */
  boats: Boat[]
  /** The number the next boat gets. */
  nextBoatId: number
  log: LogEntry[]
  /** Set once the game has ended. Absent while it is still being played. */
  gameOver?: GameOver
  /** Ids of nations an admin has removed. They are never given out again, so a new nation cannot inherit an old one's mail. */
  retiredIds?: string[]
  /** Open and recently settled alliance proposals. Absent in older saves, which normalizeWorld fills in. */
  allianceRequests: AllianceRequest[]
}

export interface OrderDraft {
  type: OrderType
  targetRegionId: number
  fromRegionId?: number
  workers?: number
  soldiers?: number
  focus?: DevelopFocus
  allyNationId?: string
  /** A declare order: war, peace, an alliance or a surrender with `allyNationId`. */
  stance?: Stance
  unit?: "workers" | "soldiers" | Resource
  /** A move or attack order: the nation's hero goes too, with the soldiers named or, with none named, alone. An assemble order: it goes aboard. */
  hero?: boolean
  /** Materials to spend (ore for train, timber for expand, stone for bolster) or to carry when a move's unit is a resource. */
  amount?: number
  /** How many ticks an alliance lasts (a whole number, ALLIANCE_MIN_TICKS to ALLIANCE_MAX_TICKS). */
  ticks?: number
  /** Wealth a trade spends. Must be a multiple of 10: every 10 wealth buys 1 unit of `unit`. */
  wealth?: number
  /** The boat a fish, sail or land order is for. */
  boatId?: number
  /** Farmers an assemble order puts aboard. */
  farmers?: number
  /** Food, timber, ore and stone an assemble order puts aboard. Anything left out is 0. */
  cargo?: Partial<Record<"food" | "timber" | "ore" | "stone", number>>
}

export const SLOT_CAP = 6

/** How many players a new world has room for: each gets a homeland chosen when the world is made (see World.playerStarts). */
export const MAX_PLAYERS = 10
/** A small map cannot hold ten homelands without them crowding each other and the bot realms, so it offers one place per this many regions. */
export const REGIONS_PER_PLAYER = 6

/** Homelands on the original fixed map. New worlds choose their own (see World.playerStarts). */
export const PLAYER_STARTS = [15, 10, 19, 14]
