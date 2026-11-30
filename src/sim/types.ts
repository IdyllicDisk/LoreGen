export type Terrain = "plains" | "coast" | "forest" | "hills" | "desert" | "mountains"

export type WeatherCondition = "clear" | "rain" | "storm" | "snow" | "heat"

export type OrderType = "develop" | "move" | "attack" | "alliance"

export type DevelopFocus = "farm" | "timber" | "ore" | "stone"

export type ConflictKind = "war" | "skirmish" | "bandits" | "riot"

export interface Resources {
  food: number
  timber: number
  ore: number
  stone: number
}

export interface Region {
  id: number
  name: string
  x: number
  y: number
  terrain: Terrain
  farmability: number
  temperature: number
  condition: WeatherCondition
  resources: Resources
  workers: number
  soldiers: number
  training: number
  health: number
  morale: number
  ownerId: string | null
  neighbors: number[]
}

export interface Alliance {
  nationId: string
  strength: number
}

export interface Nation {
  id: string
  name: string
  color: string
  wealth: number
  skill: number
  isBot: boolean
  alliances: Alliance[]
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
  unit: "workers" | "soldiers" | null
  lockedWorkers: number
  lockedSoldiers: number
  training: number
  health: number
  morale: number
  startedTick: number
  duration: number
  resolvesAtTick: number
}

export interface Conflict {
  id: string
  kind: ConflictKind
  regionId: number
  intensity: number
  attackerId: string | null
  defenderId: string | null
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

export interface World {
  seed: number
  tick: number
  nextId: number
  randomEvents: boolean
  botsEnabled: boolean
  /** Workers multiply slowly where land and morale allow. Absent in older saves, which count as on. */
  populationGrowth?: boolean
  /** Region ids offered to players as homelands, in order. Absent in older saves, which use PLAYER_STARTS. */
  playerStarts?: number[]
  regions: Region[]
  nations: Nation[]
  orders: GameOrder[]
  conflicts: Conflict[]
  log: LogEntry[]
}

export interface OrderDraft {
  type: OrderType
  targetRegionId: number
  fromRegionId?: number
  workers?: number
  soldiers?: number
  focus?: DevelopFocus
  allyNationId?: string
  unit?: "workers" | "soldiers"
}

export const SLOT_CAP = 6

/** Homelands on the original fixed map. New worlds choose their own (see World.playerStarts). */
export const PLAYER_STARTS = [15, 10, 19, 14]
