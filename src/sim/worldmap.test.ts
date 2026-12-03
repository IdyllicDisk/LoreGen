import assert from "node:assert/strict"
import { test } from "node:test"
import { advanceTick, claimNation, createWorld, normalizeWorld, pathLength, populationOf } from "./index.js"
import { WORLD_REGIONS, WORLD_WIDTH, anchorOf, populationUnitsForMillions, worldGeometry, pointInRings } from "./worldmap.js"
import { REGION_RINGS } from "./worldgeo.js"
import type { World } from "./index.js"

const worldMap = (seed = 7): World => createWorld({ seed, map: "world", randomEvents: false, botsEnabled: false, populationGrowth: false })

test("the world map has its 55 fixed regions, in order, with two-way neighbours", () => {
  const world = worldMap()
  assert.equal(world.mapKind, "world")
  assert.equal(world.regions.length, 55)
  assert.equal(WORLD_REGIONS.length, 55)
  world.regions.forEach((region, index) => {
    assert.equal(region.id, index)
    assert.equal(region.code, WORLD_REGIONS[index]!.code)
    for (const other of region.neighbors) assert.ok(world.regions[other]!.neighbors.includes(region.id), `${region.code} - ${world.regions[other]!.code}`)
    for (const other of region.seaNeighbors ?? []) assert.ok(region.neighbors.includes(other))
  })
  assert.equal(createWorld({ seed: 7, map: "world" }).regions.map((region) => region.code).join(), world.regions.map((region) => region.code).join(), "every seed gives the same map")
  assert.equal(createWorld({ seed: 7 }).mapKind, "random", "random is the default")
})

test("world regions start with their real population: one person per 20 million, split into soldiers, farmers and workers", () => {
  const world = worldMap()
  for (const region of world.regions) {
    const spec = WORLD_REGIONS[region.id]!
    const people = populationUnitsForMillions(spec.populationMillions)
    if (region.ownerId) continue // bot realms keep their people too, checked below
    assert.equal(populationOf(region), people, String(region.code))
    assert.equal(region.popMax, Math.min(100, people))
    if (people < 5) assert.equal(region.soldiers, 0, `${region.code}: too few for a garrison`)
    if (people >= 3) assert.ok(region.farmers >= 1, `${region.code}: farms`)
  }
  const india = world.regions.find((region) => region.code === "IND")!
  assert.equal(populationOf(india), 85)
  assert.equal(populationOf(world.regions.find((region) => region.code === "GRL")!), 1)
})

test("on the world map, homelands and bot realms keep their real people, and real economies fill the treasury", () => {
  const world = worldMap()
  for (const bot of world.nations.filter((nation) => nation.isBot)) {
    const lands = world.regions.filter((region) => region.ownerId === bot.id)
    assert.equal(lands.length, 3)
    for (const region of lands) assert.equal(populationOf(region), populationUnitsForMillions(WORLD_REGIONS[region.id]!.populationMillions), String(region.code))
  }
  const china = world.regions.find((region) => region.code === "SCHN")!
  if (china.ownerId === null) {
    const claimed = claimNation(world, "Middle Realm", china.id)
    assert.ok(claimed.ok)
    assert.equal(populationOf(china), populationUnitsForMillions(WORLD_REGIONS[china.id]!.populationMillions))
    assert.equal(claimed.nation.wealth, 120 + Math.round(WORLD_REGIONS[china.id]!.economicStrength))
    assert.equal(china.training, 45, "a homeland is still ready for war")
  }
  // The random map is unchanged: a homeland there gets the usual 40 workers and 28 soldiers.
  const random = createWorld({ seed: 7, randomEvents: false, botsEnabled: false })
  const claimed = claimNation(random, "Old Realm")
  assert.ok(claimed.ok)
  assert.deepEqual([claimed.region.workers, claimed.region.soldiers, claimed.nation.wealth], [40, 28, 120])
})

test("routes across the date line are short, the way round the globe", () => {
  const world = worldMap()
  const alaska = world.regions.find((region) => region.code === "ALA")!
  const farEast = world.regions.find((region) => region.code === "RFE")!
  assert.ok(alaska.neighbors.includes(farEast.id))
  const straight = Math.abs(alaska.x - farEast.x)
  assert.ok(straight > WORLD_WIDTH / 2, "drawn far apart")
  assert.ok(pathLength(alaska, farEast) < WORLD_WIDTH / 3, `but close by sea (${Math.round(pathLength(alaska, farEast))})`)
  assert.equal(pathLength({ x: 0, y: 0 }, { x: 3000, y: 0 }), 3000, "random maps do not wrap")
})

test("every region's marker lies inside its own outline, and every outline is drawn", () => {
  for (const spec of WORLD_REGIONS) {
    const anchor = anchorOf(spec)
    assert.ok(pointInRings(anchor.lon, anchor.lat, REGION_RINGS[spec.code] ?? []), spec.code)
  }
  const geometry = worldGeometry()
  assert.equal(geometry.regions.length, 55)
  for (const region of geometry.regions) assert.ok(region.path.startsWith("M") && region.path.length > 20, String(region.code))
  assert.equal(geometry.width, WORLD_WIDTH)
  assert.ok(geometry.view.y > 0 && geometry.view.y + geometry.view.h < geometry.height, "the poles are cropped")
})

test("a world-map save loads as a world map, and plays on with bots, weather and growth", () => {
  const world = createWorld({ seed: 99, map: "world" })
  claimNation(world, "Some Realm")
  for (let i = 0; i < 200 && !world.gameOver; i++) advanceTick(world)
  const loaded = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  assert.equal(loaded.mapKind, "world")
  assert.equal(loaded.regions[0]!.wrapWidth, WORLD_WIDTH)
  for (const region of loaded.regions) {
    for (const value of [region.workers, region.soldiers, region.farmers, ...Object.values(region.resources)]) assert.ok(Number.isInteger(value) && value >= 0, String(region.code))
  }
})
