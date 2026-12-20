// The real-world map: 56 curated regions with real outlines, real neighbours (by land and by sea) and starting people and
// stores drawn from real 2025 population and GDP. It is one of the two maps a lobby can vote for; the other is the random
// landmass of mapgen.ts. Regions are built in the same shape as random ones, so the rest of the game treats them alike.

import { POP_MAX_CAP } from "./formulas.js"
import { hashRandom } from "./rng.js"
import type { Region, Terrain } from "./types.js"
import { LAND_RINGS, REGION_RINGS } from "./worldgeo.js"

export interface WorldRegionSpec {
  id: number
  code: string
  name: string
  terrain: Terrain
  farmability: number
  baseTemp: number
  baseResources: { timber: number; ore: number; stone: number }
  /** Approximate 2025 residents of the countries/territories represented, in millions. */
  populationMillions: number
  /** Approximate latest available nominal GDP, in billions of current US dollars. */
  gdpBillionsUsd: number
  /** Economic strength: one point represents roughly $500 billion of annual GDP. */
  economicStrength: number
  /** Neighbours over land and over water, as region ids. Derived from WORLD_LINKS, so every connection is two-way. */
  landNeighbors: number[]
  seaNeighbors: number[]
  centroid: { lon: number; lat: number }
  /** Label that fits on the map. */
  short: string
  /** Which side of the map marker the label sits on, where the default (below) would crowd a neighbour. */
  labelSide?: "above" | "left" | "right"
}

type WorldRegionSeed = Omit<WorldRegionSpec, "landNeighbors" | "seaNeighbors" | "populationMillions" | "gdpBillionsUsd" | "economicStrength">

const REGION_SEEDS: readonly WorldRegionSeed[] = [
  {
    id: 0,
    code: "CAN",
    short: "Canada",
    name: "Canada",
    terrain: "forest",
    farmability: 0.45,
    baseTemp: 3,
    baseResources: { timber: 42, ore: 34, stone: 24 },
    centroid: { lon: -102, lat: 58 },
  },
  {
    id: 1,
    code: "USHR",
    short: "Heartland & Rockies",
    name: "Heartland & Rockies",
    terrain: "plains",
    farmability: 0.74,
    baseTemp: 11,
    baseResources: { timber: 18, ore: 30, stone: 24 },
    centroid: { lon: -104.5, lat: 42.8 },
  },
  {
    id: 2,
    code: "MEX",
    short: "Mexico",
    labelSide: "left",
    name: "Mexico",
    terrain: "desert",
    farmability: 0.42,
    baseTemp: 23,
    baseResources: { timber: 10, ore: 32, stone: 25 },
    centroid: { lon: -102, lat: 23 },
  },
  {
    id: 3,
    code: "BAH",
    short: "Caribbean",
    labelSide: "right",
    name: "Caribbean Islands",
    terrain: "coast",
    farmability: 0.56,
    baseTemp: 26,
    baseResources: { timber: 4, ore: 4, stone: 8 },
    centroid: { lon: -75, lat: 23 },
  },
  {
    id: 4,
    code: "CAM",
    short: "Central America",
    name: "Central American Isthmus",
    terrain: "forest",
    farmability: 0.58,
    baseTemp: 26,
    baseResources: { timber: 24, ore: 18, stone: 18 },
    centroid: { lon: -85, lat: 13 },
  },
  {
    id: 5,
    code: "BRA",
    short: "Brazil",
    name: "Brazil",
    terrain: "forest",
    farmability: 0.68,
    baseTemp: 24,
    baseResources: { timber: 45, ore: 30, stone: 28 },
    centroid: { lon: -52, lat: -10 },
  },
  {
    id: 6,
    code: "EMED",
    short: "W. & S. Europe",
    name: "Western & Southern Europe",
    terrain: "coast",
    farmability: 0.72,
    baseTemp: 17,
    baseResources: { timber: 14, ore: 20, stone: 32 },
    centroid: { lon: 12, lat: 42 },
  },
  {
    id: 7,
    code: "NEUR",
    short: "N. & C. Europe",
    labelSide: "above",
    name: "Northern & Central Europe",
    terrain: "plains",
    farmability: 0.76,
    baseTemp: 8,
    baseResources: { timber: 20, ore: 22, stone: 24 },
    centroid: { lon: 13, lat: 52.5 },
  },
  {
    id: 8,
    code: "RUS",
    short: "Eur. Russia",
    name: "European Russia",
    terrain: "forest",
    farmability: 0.44,
    baseTemp: 1,
    baseResources: { timber: 40, ore: 42, stone: 32 },
    centroid: { lon: 45, lat: 57 },
  },
  {
    id: 9,
    code: "NCHN",
    short: "N. China & Manchuria",
    name: "North China & Manchuria",
    terrain: "plains",
    farmability: 0.66,
    baseTemp: 10,
    baseResources: { timber: 22, ore: 38, stone: 32 },
    centroid: { lon: 121.5, lat: 43.9 },
  },
  {
    id: 10,
    code: "MIDE",
    short: "W. Asia & Caucasus",
    name: "West Asia & South Caucasus",
    terrain: "desert",
    farmability: 0.24,
    baseTemp: 27,
    baseResources: { timber: 8, ore: 40, stone: 36 },
    centroid: { lon: 44.5, lat: 26 },
  },
  {
    id: 11,
    code: "IND",
    short: "Indian Subcontinent",
    name: "Indian Subcontinent",
    terrain: "plains",
    farmability: 0.82,
    baseTemp: 26,
    baseResources: { timber: 22, ore: 30, stone: 25 },
    centroid: { lon: 79, lat: 21 },
  },
  {
    id: 12,
    code: "NAFR",
    short: "Maghreb",
    name: "Maghreb & Western Sahara",
    terrain: "desert",
    farmability: 0.22,
    baseTemp: 28,
    baseResources: { timber: 8, ore: 28, stone: 34 },
    centroid: { lon: 15, lat: 28 },
  },
  {
    id: 13,
    code: "SAFR",
    short: "Southern Africa",
    name: "Southern Africa",
    terrain: "hills",
    farmability: 0.54,
    baseTemp: 20,
    baseResources: { timber: 34, ore: 48, stone: 42 },
    centroid: { lon: 24, lat: -18 },
  },
  {
    id: 14,
    code: "AUNZ",
    short: "Aus & NZ",
    name: "Australia & New Zealand",
    terrain: "coast",
    farmability: 0.42,
    baseTemp: 21,
    baseResources: { timber: 18, ore: 46, stone: 34 },
    centroid: { lon: 138, lat: -27 },
  },
  {
    id: 15,
    code: "OCN",
    short: "Island Oceania",
    name: "Island Oceania",
    terrain: "coast",
    farmability: 0.58,
    baseTemp: 27,
    baseResources: { timber: 20, ore: 12, stone: 18 },
    centroid: { lon: 162, lat: -8 },
  },
  {
    id: 16,
    code: "GRL",
    short: "Greenland",
    name: "Greenland",
    terrain: "coast",
    farmability: 0.04,
    baseTemp: -14,
    baseResources: { timber: 4, ore: 28, stone: 38 },
    centroid: { lon: -42, lat: 73 },
  },
  {
    id: 17,
    code: "EEUR",
    short: "E. Eur. Plain",
    name: "Eastern European Plain",
    terrain: "plains",
    farmability: 0.88,
    baseTemp: 8,
    baseResources: { timber: 20, ore: 28, stone: 26 },
    centroid: { lon: 31, lat: 50 },
  },
  {
    id: 18,
    code: "KAZ",
    short: "Kazakhstan",
    name: "Kazakhstan",
    terrain: "plains",
    farmability: 0.38,
    baseTemp: 6,
    baseResources: { timber: 6, ore: 46, stone: 32 },
    centroid: { lon: 67, lat: 48 },
  },
  {
    id: 19,
    code: "CASIA",
    short: "Central Asia",
    name: "Central Asia (excluding Kazakhstan)",
    terrain: "desert",
    farmability: 0.34,
    baseTemp: 14,
    baseResources: { timber: 8, ore: 32, stone: 30 },
    centroid: { lon: 64, lat: 40.5 },
  },
  {
    id: 20,
    code: "AFG",
    short: "Afghanistan",
    name: "Afghanistan",
    terrain: "mountains",
    farmability: 0.2,
    baseTemp: 13,
    baseResources: { timber: 8, ore: 38, stone: 38 },
    centroid: { lon: 66, lat: 33.5 },
  },
  {
    id: 21,
    code: "MNG",
    short: "Mongolia",
    name: "Mongolia",
    terrain: "plains",
    farmability: 0.16,
    baseTemp: 0,
    baseResources: { timber: 12, ore: 36, stone: 32 },
    centroid: { lon: 103, lat: 46.5 },
  },
  {
    id: 22,
    code: "JPN",
    short: "Japan",
    name: "Japan",
    terrain: "coast",
    farmability: 0.52,
    baseTemp: 13,
    baseResources: { timber: 22, ore: 16, stone: 28 },
    centroid: { lon: 138, lat: 36.5 },
  },
  {
    id: 23,
    code: "KOR",
    short: "Korea",
    name: "Korean Peninsula",
    terrain: "coast",
    farmability: 0.52,
    baseTemp: 11,
    baseResources: { timber: 14, ore: 32, stone: 32 },
    centroid: { lon: 127.5, lat: 38 },
  },
  {
    id: 24,
    code: "PHT",
    short: "Phil./Taiwan",
    name: "Philippines & Taiwan",
    terrain: "coast",
    farmability: 0.64,
    baseTemp: 26,
    baseResources: { timber: 24, ore: 26, stone: 18 },
    centroid: { lon: 121, lat: 16 },
  },
  {
    id: 25,
    code: "MMR",
    short: "Myanmar",
    name: "Myanmar",
    terrain: "forest",
    farmability: 0.62,
    baseTemp: 26,
    baseResources: { timber: 38, ore: 34, stone: 24 },
    centroid: { lon: 96, lat: 21 },
  },
  {
    id: 26,
    code: "THA",
    short: "Thailand",
    name: "Thailand",
    terrain: "plains",
    farmability: 0.78,
    baseTemp: 27,
    baseResources: { timber: 20, ore: 25, stone: 22 },
    centroid: { lon: 100.8, lat: 15.5 },
  },
  {
    id: 27,
    code: "INDC",
    short: "Mekong Region",
    name: "Mekong Region",
    terrain: "forest",
    farmability: 0.66,
    baseTemp: 26,
    baseResources: { timber: 36, ore: 25, stone: 22 },
    centroid: { lon: 106, lat: 17.5 },
  },
  {
    id: 28,
    code: "MYS",
    short: "Malay Peninsula",
    name: "Malay Peninsula & Northern Borneo",
    terrain: "forest",
    farmability: 0.58,
    baseTemp: 27,
    baseResources: { timber: 42, ore: 34, stone: 22 },
    centroid: { lon: 113, lat: 2.5 },
  },
  {
    id: 29,
    code: "WIDN",
    short: "W. Indonesia",
    name: "Western Indonesian Islands",
    terrain: "coast",
    farmability: 0.66,
    baseTemp: 27,
    baseResources: { timber: 40, ore: 28, stone: 20 },
    centroid: { lon: 104, lat: -3.5 },
  },
  {
    id: 30,
    code: "EIDN",
    short: "E. Indonesia",
    name: "Eastern Indonesian Archipelago",
    terrain: "forest",
    farmability: 0.5,
    baseTemp: 27,
    baseResources: { timber: 42, ore: 30, stone: 20 },
    centroid: { lon: 121, lat: -2 },
  },
  {
    id: 31,
    code: "WAFR",
    short: "Upper Guinea",
    name: "Upper Guinea Coast",
    terrain: "forest",
    farmability: 0.58,
    baseTemp: 27,
    baseResources: { timber: 32, ore: 24, stone: 18 },
    centroid: { lon: -10, lat: 10.5 },
  },
  {
    id: 32,
    code: "SAH",
    short: "W. & C. Sahel",
    name: "Western & Central Sahel",
    terrain: "desert",
    farmability: 0.2,
    baseTemp: 29,
    baseResources: { timber: 8, ore: 32, stone: 28 },
    centroid: { lon: 2, lat: 16 },
  },
  {
    id: 33,
    code: "GGUI",
    short: "Gulf of Guinea",
    name: "Gulf of Guinea States",
    terrain: "forest",
    farmability: 0.6,
    baseTemp: 27,
    baseResources: { timber: 26, ore: 24, stone: 20 },
    centroid: { lon: 6, lat: 7.5 },
  },
  {
    id: 34,
    code: "CAFR",
    short: "Congo Basin",
    name: "Congo Basin & Central Africa",
    terrain: "forest",
    farmability: 0.52,
    baseTemp: 26,
    baseResources: { timber: 48, ore: 42, stone: 30 },
    centroid: { lon: 22, lat: 0 },
  },
  {
    id: 35,
    code: "HORN",
    short: "Horn of Africa",
    name: "Horn of Africa",
    terrain: "desert",
    farmability: 0.26,
    baseTemp: 26,
    baseResources: { timber: 12, ore: 32, stone: 30 },
    centroid: { lon: 42, lat: 7.5 },
  },
  {
    id: 36,
    code: "EAFR",
    short: "E. Africa & Lakes",
    name: "East Africa & Great Lakes",
    terrain: "plains",
    farmability: 0.58,
    baseTemp: 23,
    baseResources: { timber: 36, ore: 30, stone: 28 },
    centroid: { lon: 33, lat: -2 },
  },
  {
    id: 37,
    code: "ALA",
    short: "Alaska",
    name: "Alaska",
    terrain: "mountains",
    farmability: 0.08,
    baseTemp: -3,
    baseResources: { timber: 45, ore: 35, stone: 38 },
    centroid: { lon: -152, lat: 65 },
  },
  {
    id: 38,
    code: "MDG",
    short: "Madagascar",
    name: "Madagascar",
    terrain: "coast",
    farmability: 0.52,
    baseTemp: 24,
    baseResources: { timber: 40, ore: 26, stone: 20 },
    centroid: { lon: 46.7, lat: -19.5 },
  },
  {
    id: 39,
    code: "PAK",
    short: "Pakistan",
    name: "Pakistan",
    terrain: "plains",
    farmability: 0.58,
    baseTemp: 25,
    baseResources: { timber: 10, ore: 32, stone: 30 },
    centroid: { lon: 70, lat: 29.5 },
  },
  {
    id: 40,
    code: "SIB",
    short: "Siberia",
    name: "Siberia",
    terrain: "forest",
    farmability: 0.12,
    baseTemp: -5,
    baseResources: { timber: 50, ore: 48, stone: 40 },
    centroid: { lon: 88, lat: 62 },
  },
  {
    id: 41,
    code: "RFE",
    short: "Far East",
    name: "Russian Far East",
    terrain: "forest",
    farmability: 0.1,
    baseTemp: -7,
    baseResources: { timber: 46, ore: 48, stone: 38 },
    centroid: { lon: 137, lat: 60 },
  },
  {
    id: 42,
    code: "TUR",
    short: "Türkiye",
    name: "Türkiye",
    terrain: "hills",
    farmability: 0.66,
    baseTemp: 12,
    baseResources: { timber: 16, ore: 32, stone: 34 },
    centroid: { lon: 35, lat: 39 },
  },
  {
    id: 43,
    code: "IRN",
    short: "Iran",
    name: "Iran",
    terrain: "desert",
    farmability: 0.3,
    baseTemp: 17,
    baseResources: { timber: 6, ore: 42, stone: 38 },
    centroid: { lon: 54, lat: 32.5 },
  },
  {
    id: 44,
    code: "EGY",
    short: "Egypt",
    name: "Egypt",
    terrain: "desert",
    farmability: 0.3,
    baseTemp: 26,
    baseResources: { timber: 3, ore: 22, stone: 40 },
    centroid: { lon: 30, lat: 26.5 },
  },
  {
    id: 45,
    code: "SDN",
    short: "Sudan",
    name: "Sudan",
    terrain: "desert",
    farmability: 0.28,
    baseTemp: 28,
    baseResources: { timber: 10, ore: 26, stone: 28 },
    centroid: { lon: 30, lat: 15.5 },
  },
  {
    id: 46,
    code: "GCOL",
    short: "N. Andes & Guianas",
    name: "Northern Andes & Guianas",
    terrain: "forest",
    farmability: 0.62,
    baseTemp: 25,
    baseResources: { timber: 38, ore: 42, stone: 32 },
    centroid: { lon: -67, lat: 5 },
  },
  {
    id: 47,
    code: "NWAS",
    short: "Central Andes",
    name: "Central Andes",
    terrain: "mountains",
    farmability: 0.42,
    baseTemp: 10,
    baseResources: { timber: 28, ore: 48, stone: 42 },
    centroid: { lon: -68, lat: -15 },
  },
  {
    id: 48,
    code: "SWAS",
    short: "Southern Cone",
    name: "Southern Cone & Paraguay",
    terrain: "plains",
    farmability: 0.7,
    baseTemp: 12,
    baseResources: { timber: 20, ore: 40, stone: 34 },
    centroid: { lon: -63, lat: -35 },
  },
  {
    id: 49,
    code: "USNE",
    short: "New England",
    name: "New England",
    terrain: "coast",
    farmability: 0.62,
    baseTemp: 8,
    baseResources: { timber: 16, ore: 10, stone: 16 },
    centroid: { lon: -71.5, lat: 44.2 },
  },
  {
    id: 50,
    code: "USGL",
    short: "Great Lakes & Mid-Atl.",
    name: "Great Lakes & Mid-Atlantic",
    terrain: "plains",
    farmability: 0.8,
    baseTemp: 10,
    baseResources: { timber: 18, ore: 22, stone: 20 },
    centroid: { lon: -88.6, lat: 43.2 },
  },
  {
    id: 51,
    code: "USDS",
    short: "Deep South",
    name: "Deep South",
    terrain: "coast",
    farmability: 0.78,
    baseTemp: 20,
    baseResources: { timber: 22, ore: 14, stone: 14 },
    centroid: { lon: -86.4, lat: 31.4 },
  },
  {
    id: 52,
    code: "USPS",
    short: "Pac. & Southwest",
    name: "Pacific & Southwest",
    terrain: "coast",
    farmability: 0.58,
    baseTemp: 15,
    baseResources: { timber: 20, ore: 26, stone: 18 },
    centroid: { lon: -119.2, lat: 41.0 },
  },
  {
    id: 53,
    code: "SCHN",
    short: "Yangtze & S. China",
    name: "Yangtze Basin & South China",
    terrain: "hills",
    farmability: 0.76,
    baseTemp: 18,
    baseResources: { timber: 30, ore: 34, stone: 26 },
    centroid: { lon: 115.9, lat: 28.9 },
  },
  {
    id: 54,
    code: "WCHN",
    short: "Western China",
    name: "Western China",
    terrain: "mountains",
    farmability: 0.34,
    baseTemp: 9,
    baseResources: { timber: 18, ore: 46, stone: 40 },
    centroid: { lon: 94.5, lat: 35.1 },
  },
]

/** Approximate regional aggregates: UN WPP 2024 population estimates for 2025, plus latest available World Bank nominal GDP.
 * Population is shown in millions; GDP in billions of current US dollars. Split Russian and Indonesian zones are approximate. */
const REGION_BALANCE: Record<string, { populationMillions: number; gdpBillionsUsd: number }> = {
  CAN: { populationMillions: 41.5, gdpBillionsUsd: 2239 },
  USHR: { populationMillions: 92.0, gdpBillionsUsd: 7000 },
  MEX: { populationMillions: 131.0, gdpBillionsUsd: 1862 },
  BAH: { populationMillions: 44.9, gdpBillionsUsd: 410 },
  CAM: { populationMillions: 53.8, gdpBillionsUsd: 387 },
  BRA: { populationMillions: 212.8, gdpBillionsUsd: 2185 },
  EMED: { populationMillions: 246.0, gdpBillionsUsd: 10000 },
  NEUR: { populationMillions: 284.0, gdpBillionsUsd: 20600 },
  RUS: { populationMillions: 110.0, gdpBillionsUsd: 1800 },
  NCHN: { populationMillions: 450.0, gdpBillionsUsd: 5800 },
  MIDE: { populationMillions: 230.0, gdpBillionsUsd: 3300 },
  IND: { populationMillions: 1692.0, gdpBillionsUsd: 4650 },
  NAFR: { populationMillions: 110.0, gdpBillionsUsd: 550 },
  SAFR: { populationMillions: 211.0, gdpBillionsUsd: 560 },
  AUNZ: { populationMillions: 33.0, gdpBillionsUsd: 2450 },
  OCN: { populationMillions: 14.0, gdpBillionsUsd: 60 },
  GRL: { populationMillions: 0.057, gdpBillionsUsd: 3.3 },
  EEUR: { populationMillions: 49.0, gdpBillionsUsd: 280 },
  KAZ: { populationMillions: 20.8, gdpBillionsUsd: 300 },
  CASIA: { populationMillions: 63.2, gdpBillionsUsd: 290 },
  AFG: { populationMillions: 43.8, gdpBillionsUsd: 17 },
  MNG: { populationMillions: 3.5, gdpBillionsUsd: 25 },
  JPN: { populationMillions: 123.1, gdpBillionsUsd: 4100 },
  KOR: { populationMillions: 78.0, gdpBillionsUsd: 1950 },
  PHT: { populationMillions: 140.0, gdpBillionsUsd: 1200 },
  MMR: { populationMillions: 54.0, gdpBillionsUsd: 66 },
  THA: { populationMillions: 71.7, gdpBillionsUsd: 560 },
  INDC: { populationMillions: 127.0, gdpBillionsUsd: 550 },
  MYS: { populationMillions: 42.2, gdpBillionsUsd: 1050 },
  WIDN: { populationMillions: 225.0, gdpBillionsUsd: 1370 },
  EIDN: { populationMillions: 60.0, gdpBillionsUsd: 180 },
  WAFR: { populationMillions: 85.0, gdpBillionsUsd: 260 },
  SAH: { populationMillions: 98.0, gdpBillionsUsd: 100 },
  GGUI: { populationMillions: 326.0, gdpBillionsUsd: 380 },
  CAFR: { populationMillions: 130.0, gdpBillionsUsd: 110 },
  HORN: { populationMillions: 160.0, gdpBillionsUsd: 165 },
  EAFR: { populationMillions: 218.0, gdpBillionsUsd: 320 },
  ALA: { populationMillions: 0.74, gdpBillionsUsd: 70 },
  MDG: { populationMillions: 32.7, gdpBillionsUsd: 19 },
  PAK: { populationMillions: 255.0, gdpBillionsUsd: 375 },
  SIB: { populationMillions: 30.0, gdpBillionsUsd: 550 },
  RFE: { populationMillions: 8.0, gdpBillionsUsd: 220 },
  TUR: { populationMillions: 87.0, gdpBillionsUsd: 1400 },
  IRN: { populationMillions: 92.0, gdpBillionsUsd: 450 },
  EGY: { populationMillions: 118.0, gdpBillionsUsd: 390 },
  SDN: { populationMillions: 52.0, gdpBillionsUsd: 30 },
  GCOL: { populationMillions: 101.0, gdpBillionsUsd: 700 },
  NWAS: { populationMillions: 47.0, gdpBillionsUsd: 340 },
  SWAS: { populationMillions: 76.0, gdpBillionsUsd: 1100 },
  USNE: { populationMillions: 15.4, gdpBillionsUsd: 1220 },
  USGL: { populationMillions: 108.0, gdpBillionsUsd: 8800 },
  USDS: { populationMillions: 78.0, gdpBillionsUsd: 4600 },
  USPS: { populationMillions: 53.2, gdpBillionsUsd: 8926 },
  SCHN: { populationMillions: 670.0, gdpBillionsUsd: 10000 },
  WCHN: { populationMillions: 296.0, gdpBillionsUsd: 2900 },
}

type LinkKind = "land" | "sea"

/**
 * Every connection between two regions, listed once and always two-way. Land links join regions that touch (or are joined by one
 * overland corridor); sea links are straits, gulfs and ocean lanes. Region neighbours are derived from this list.
 */
const WORLD_LINKS: readonly (readonly [string, string, LinkKind])[] = [
  // North America and the Atlantic
  ["CAN", "USNE", "land"], ["CAN", "USGL", "land"], ["CAN", "USHR", "land"], ["CAN", "USPS", "land"], ["CAN", "ALA", "land"],
  ["USNE", "USGL", "land"], ["USGL", "USDS", "land"], ["USGL", "USHR", "land"], ["USDS", "USHR", "land"], ["USHR", "USPS", "land"],
  ["USHR", "MEX", "land"], ["USPS", "MEX", "land"], ["MEX", "CAM", "land"], ["CAM", "GCOL", "land"],
  ["CAN", "NEUR", "sea"], ["CAN", "RUS", "sea"], ["CAN", "GRL", "sea"], ["GRL", "NEUR", "sea"],
  ["USNE", "NEUR", "sea"], ["USGL", "NEUR", "sea"], ["USGL", "BAH", "sea"], ["USDS", "BAH", "sea"], ["USPS", "OCN", "sea"], ["USPS", "ALA", "sea"],
  ["MEX", "BAH", "sea"], ["CAM", "BAH", "sea"], ["GCOL", "BAH", "sea"],
  ["BRA", "NAFR", "sea"], ["SWAS", "SAFR", "sea"], ["BRA", "WAFR", "sea"],
  // South America: four regions, connected along their real land borders.
  ["BRA", "GCOL", "land"], ["BRA", "NWAS", "land"], ["BRA", "SWAS", "land"],
  ["GCOL", "NWAS", "land"], ["NWAS", "SWAS", "land"],
  // Europe, Russia and the Caucasus
  ["EMED", "NEUR", "land"], ["EMED", "EEUR", "land"], ["EMED", "TUR", "land"], ["NEUR", "EEUR", "land"], ["NEUR", "RUS", "land"],
  ["EEUR", "RUS", "land"], ["RUS", "MIDE", "land"], ["RUS", "KAZ", "land"], ["RUS", "SIB", "land"],
  ["SIB", "RFE", "land"], ["SIB", "KAZ", "land"], ["SIB", "MNG", "land"], ["SIB", "WCHN", "land"], ["RFE", "NCHN", "land"], ["RFE", "MNG", "land"], ["RFE", "KOR", "land"],
  ["EMED", "NAFR", "sea"], ["EMED", "EGY", "sea"], ["EMED", "MIDE", "sea"], ["EEUR", "TUR", "sea"], ["ALA", "RFE", "sea"],
  // Asia
  ["NCHN", "MNG", "land"], ["NCHN", "KOR", "land"], ["NCHN", "SCHN", "land"], ["NCHN", "WCHN", "land"],
  ["WCHN", "MNG", "land"], ["WCHN", "KAZ", "land"], ["WCHN", "CASIA", "land"], ["WCHN", "AFG", "land"], ["WCHN", "PAK", "land"], ["WCHN", "IND", "land"], ["WCHN", "MMR", "land"], ["WCHN", "SCHN", "land"],
  ["SCHN", "MMR", "land"], ["SCHN", "INDC", "land"],
  ["KAZ", "CASIA", "land"], ["CASIA", "AFG", "land"], ["CASIA", "IRN", "land"], ["AFG", "IRN", "land"], ["AFG", "PAK", "land"],
  ["IRN", "PAK", "land"], ["IRN", "TUR", "land"], ["IRN", "MIDE", "land"], ["TUR", "MIDE", "land"],
  ["PAK", "IND", "land"], ["IND", "MMR", "land"], ["MMR", "THA", "land"], ["MMR", "INDC", "land"], ["THA", "INDC", "land"], ["THA", "MYS", "land"],
  ["MYS", "EIDN", "land"], ["EIDN", "OCN", "land"],
  ["RFE", "JPN", "sea"], ["KOR", "JPN", "sea"], ["NCHN", "JPN", "sea"], ["SCHN", "JPN", "sea"], ["SCHN", "PHT", "sea"], ["JPN", "PHT", "sea"],
  ["PHT", "INDC", "sea"], ["PHT", "MYS", "sea"], ["PHT", "EIDN", "sea"], ["PHT", "OCN", "sea"], ["INDC", "MYS", "sea"],
  ["MYS", "WIDN", "sea"], ["WIDN", "EIDN", "sea"], ["WIDN", "AUNZ", "sea"], ["WIDN", "IND", "sea"], ["EIDN", "AUNZ", "sea"],
  ["IND", "MIDE", "sea"], ["PAK", "MIDE", "sea"], ["IND", "AUNZ", "sea"], ["IND", "SAFR", "sea"], ["IND", "EAFR", "sea"],
  ["AUNZ", "OCN", "sea"], ["AUNZ", "SAFR", "sea"],
  // Africa and the Red Sea
  ["MIDE", "EGY", "land"], ["EGY", "NAFR", "land"], ["EGY", "SDN", "land"], ["NAFR", "SDN", "land"], ["NAFR", "WAFR", "land"],
  ["NAFR", "SAH", "land"], ["SDN", "SAH", "land"], ["SDN", "CAFR", "land"], ["SDN", "HORN", "land"], ["SDN", "EAFR", "land"],
  ["WAFR", "SAH", "land"], ["WAFR", "GGUI", "land"], ["SAH", "GGUI", "land"], ["SAH", "CAFR", "land"], ["GGUI", "CAFR", "land"],
  ["CAFR", "EAFR", "land"], ["CAFR", "SAFR", "land"], ["HORN", "EAFR", "land"], ["EAFR", "SAFR", "land"],
  ["MIDE", "HORN", "sea"], ["MIDE", "SDN", "sea"], ["MDG", "SAFR", "sea"], ["MDG", "EAFR", "sea"],
]

function buildRegions(): readonly WorldRegionSpec[] {
  const idOf = new Map(REGION_SEEDS.map((seed, index) => [seed.code, index]))
  if (idOf.size !== REGION_SEEDS.length) throw new Error("Region codes must be unique.")
  const land: number[][] = REGION_SEEDS.map(() => [])
  const sea: number[][] = REGION_SEEDS.map(() => [])
  const seen = new Set<string>()
  for (const [a, b, kind] of WORLD_LINKS) {
    const from = idOf.get(a)
    const to = idOf.get(b)
    if (from === undefined || to === undefined) throw new Error(`Link ${a} - ${b} names an unknown region.`)
    const pair = from < to ? `${from}-${to}` : `${to}-${from}`
    if (from === to || seen.has(pair)) throw new Error(`Link ${a} - ${b} is repeated or joins a region to itself.`)
    seen.add(pair)
    ;(kind === "land" ? land : sea)[from]!.push(to)
    ;(kind === "land" ? land : sea)[to]!.push(from)
  }
  return REGION_SEEDS.map((seed, index) => {
    if (seed.id !== index) throw new Error(`Region ${seed.code} has id ${seed.id} but sits at position ${index}.`)
    const balance = REGION_BALANCE[seed.code]
    if (!balance) throw new Error(`Region ${seed.code} has no demographic and economic baseline.`)
    return {
      ...seed,
      ...balance,
      economicStrength: Math.round((balance.gdpBillionsUsd / 500) * 10) / 10,
      landNeighbors: land[index]!.sort((x, y) => x - y),
      seaNeighbors: sea[index]!.sort((x, y) => x - y),
    }
  })
}


export const WORLD_REGIONS: readonly WorldRegionSpec[] = buildRegions()

/** Map units per degree-based unit: the world is drawn 4000 wide, so routes run about as long as on the random map. */
export const WORLD_SCALE = 4
/** The width and height of the whole equirectangular drawing space, in map units. */
export const WORLD_WIDTH = 1000 * WORLD_SCALE
export const WORLD_HEIGHT = 500 * WORLD_SCALE
/** Latitudes shown. Nothing playable lies north of the Arctic islands or south of Tierra del Fuego. */
export const LAT_TOP = 84
export const LAT_BOTTOM = -58
/** One playable person represents 20 million real residents; a region below that still holds one. */
export const POPULATION_UNIT_MILLIONS = 20

export function populationUnitsForMillions(populationMillions: number): number {
  return Math.max(1, Math.round(populationMillions / POPULATION_UNIT_MILLIONS))
}

/** Converts [lon, lat] degrees to map units. */
export function projectLonLat(lon: number, lat: number): { x: number; y: number } {
  return { x: ((lon + 180) / 360) * WORLD_WIDTH, y: ((90 - lat) / 180) * WORLD_HEIGHT }
}

/** Even-odd point-in-polygon test over rings of flat [lon, lat, ...] degrees. */
export function pointInRings(lon: number, lat: number, rings: readonly (readonly number[])[]): boolean {
  let inside = false
  for (const ring of rings) {
    const n = ring.length / 2
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = ring[2 * i]!
      const yi = ring[2 * i + 1]!
      const xj = ring[2 * j]!
      const yj = ring[2 * j + 1]!
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
    }
  }
  return inside
}

/** Signed area and area centroid of one ring of flat [lon, lat, ...] degrees. */
function ringCentroid(ring: readonly number[]): { area: number; lon: number; lat: number } {
  let area = 0
  let cx = 0
  let cy = 0
  const n = ring.length / 2
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const x0 = ring[2 * j]!
    const y0 = ring[2 * j + 1]!
    const x1 = ring[2 * i]!
    const y1 = ring[2 * i + 1]!
    const cross = x0 * y1 - x1 * y0
    area += cross
    cx += (x0 + x1) * cross
    cy += (y0 + y1) * cross
  }
  area /= 2
  return area === 0 ? { area: 0, lon: ring[0] ?? 0, lat: ring[1] ?? 0 } : { area, lon: cx / (6 * area), lat: cy / (6 * area) }
}

/**
 * Where a region's marker sits, in [lon, lat]: the area centroid of its largest piece of land when that lies inside the
 * region (most shapes), otherwise its listed centroid, otherwise a point found by scanning the largest piece.
 */
export function anchorOf(spec: WorldRegionSpec): { lon: number; lat: number } {
  const rings = REGION_RINGS[spec.code] ?? []
  if (rings.length === 0) return spec.centroid
  const pieces = rings.map(ringCentroid).map((piece, index) => ({ ...piece, index }))
  const largest = pieces.reduce((best, piece) => (Math.abs(piece.area) > Math.abs(best.area) ? piece : best))
  if (pointInRings(largest.lon, largest.lat, rings)) return { lon: largest.lon, lat: largest.lat }
  if (pointInRings(spec.centroid.lon, spec.centroid.lat, rings)) return spec.centroid
  const ring = rings[largest.index]!
  let minLon = Infinity
  let maxLon = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (let i = 0; i + 1 < ring.length; i += 2) {
    minLon = Math.min(minLon, ring[i]!)
    maxLon = Math.max(maxLon, ring[i]!)
    minLat = Math.min(minLat, ring[i + 1]!)
    maxLat = Math.max(maxLat, ring[i + 1]!)
  }
  for (let step = 1; step <= 16; step++) {
    for (let a = 0; a < step; a++) {
      for (let b = 0; b < step; b++) {
        const lon = minLon + ((a + 0.5) / step) * (maxLon - minLon)
        const lat = minLat + ((b + 0.5) / step) * (maxLat - minLat)
        if (pointInRings(lon, lat, [ring])) return { lon, lat }
      }
    }
  }
  return spec.centroid
}

/**
 * The 56 real-world regions, in the shape the game uses. Population comes from the real figures (one person per 20
 * million, at least one); a share of it are soldiers (in regions of 5 or more) and farmers (more on better land), and the
 * rest are workers. The seed only varies readiness, the soldier share and stores by a few percent.
 */
export function generateWorldRegions(seed: number): Region[] {
  const rand = (key: string): number => hashRandom(seed, 0, key)
  return WORLD_REGIONS.map((spec) => {
    const id = spec.id
    const scatter = (key: string): number => 0.95 + 0.1 * rand(`${key}:${id}`)
    const population = populationUnitsForMillions(spec.populationMillions)
    const soldiers = population >= 5 ? Math.max(1, Math.round(population * (0.12 + rand(`soldier-share:${id}`) * 0.1))) : 0
    const farmers = population >= 3 ? Math.max(1, Math.round((population - soldiers) * (0.1 + 0.25 * spec.farmability))) : 0
    const workers = population - soldiers - farmers
    const anchor = anchorOf(spec)
    const { x, y } = projectLonLat(anchor.lon, anchor.lat)
    return {
      id,
      code: spec.code,
      short: spec.short,
      name: spec.name,
      x: Math.round(x),
      y: Math.round(y),
      wrapWidth: WORLD_WIDTH,
      terrain: spec.terrain,
      farmability: spec.farmability,
      temperature: Math.round(spec.baseTemp + (rand(`temp:${id}`) - 0.5) * 3),
      condition: "clear",
      resources: {
        food: Math.min(50, Math.max(1, Math.round(population * (0.55 + spec.farmability * 0.4)))),
        timber: Math.round(spec.baseResources.timber * scatter("rtimber")),
        ore: Math.round(spec.baseResources.ore * scatter("rore")),
        stone: Math.round(spec.baseResources.stone * scatter("rstone")),
      },
      workers,
      soldiers,
      farmers,
      farmProgress: 0,
      training: 8 + Math.floor(rand(`training:${id}`) * 14),
      health: 65 + Math.floor(rand(`health:${id}`) * 18),
      morale: 55 + Math.floor(rand(`morale:${id}`) * 18),
      defense: 0,
      popMax: Math.min(POP_MAX_CAP, population),
      ownerId: null,
      // Armies walk only the land links. The sea links are for boats, which sail along seaNeighbors (see seaRoute), so one
      // region can never attack or march into another across water.
      neighbors: [...spec.landNeighbors],
      seaNeighbors: [...spec.seaNeighbors],
    }
  })
}

// ---- drawing --------------------------------------------------------------------------------------------------------

/** Static outlines for the world map, in map units. The same for every world map, so clients fetch them once. */
export interface WorldGeometry {
  width: number
  height: number
  /** The part of the drawing space to show: the polar bands are cropped. */
  view: { x: number; y: number; w: number; h: number }
  /** Land that belongs to no region, as one SVG path (even-odd fill). */
  land: string
  regions: { id: number; code: string; path: string }[]
}

function trim(n: number): string {
  return (Math.round(n * 10) / 10).toString()
}

/** SVG path data for rings of flat [lon, lat, ...] degrees. Fill it with the even-odd rule. */
export function ringsToPath(rings: readonly (readonly number[])[]): string {
  let d = ""
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const { x, y } = projectLonLat(ring[i]!, ring[i + 1]!)
      d += `${i === 0 ? "M" : "L"}${trim(x)} ${trim(y)}`
    }
    d += "Z"
  }
  return d
}

let geometryCache: WorldGeometry | null = null

export function worldGeometry(): WorldGeometry {
  if (!geometryCache) {
    const top = Math.floor(projectLonLat(0, LAT_TOP).y)
    const bottom = Math.ceil(projectLonLat(0, LAT_BOTTOM).y)
    geometryCache = {
      width: WORLD_WIDTH,
      height: WORLD_HEIGHT,
      view: { x: 0, y: top, w: WORLD_WIDTH, h: bottom - top },
      land: ringsToPath(LAND_RINGS),
      regions: WORLD_REGIONS.map((spec) => ({ id: spec.id, code: spec.code, path: ringsToPath(REGION_RINGS[spec.code] ?? []) })),
    }
  }
  return geometryCache
}
