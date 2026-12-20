import assert from "node:assert/strict"
import { test } from "node:test"
import { acceptOrder, advanceTick, claimNation, createWorld, normalizeWorld, pathLength, populationOf, seaRoute } from "./index.js"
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
    for (const other of region.seaNeighbors ?? []) {
      assert.ok(!region.neighbors.includes(other), `${region.code} - ${world.regions[other]!.code}: water is no path for an army`)
      assert.ok(world.regions[other]!.seaNeighbors!.includes(region.id), "sea links are two-way")
    }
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

test("the world map has thirteen coast regions, and every region that touches no land is one of them", () => {
  const world = worldMap()
  const coast = world.regions.filter((region) => region.terrain === "coast").map((region) => region.code)
  assert.deepEqual(coast, ["BAH", "EMED", "AUNZ", "OCN", "GRL", "JPN", "KOR", "PHT", "WIDN", "MDG", "USNE", "USDS", "USPS"])
  // An island with no land neighbour can only be reached, and left, by boat, and only a coast region can be landed on or
  // build a boat. Were it anything else, nobody could ever reach it, and a nation that began there could never leave.
  for (const region of world.regions) {
    if (region.neighbors.length === 0) assert.equal(region.terrain, "coast", `${region.code} is an island`)
  }
})

test("regions across water are no neighbours: armies cannot attack or march over the sea, but boats can sail", () => {
  const world = worldMap()
  const claim = claimNation(world, "Islanders")
  assert.ok(claim.ok)
  const japan = world.regions.find((region) => region.code === "JPN")!
  const korea = world.regions.find((region) => region.code === "KOR")!
  const philippines = world.regions.find((region) => region.code === "PHT")!
  assert.ok(japan.seaNeighbors!.includes(korea.id) && japan.seaNeighbors!.includes(philippines.id))
  assert.deepEqual(japan.neighbors, [], "Japan touches no land")
  // Hand Japan to the realm and put a rival across the water, with soldiers to spare on both sides.
  for (const region of world.regions) if (region.ownerId === claim.nation.id) region.ownerId = null
  japan.ownerId = claim.nation.id
  japan.soldiers = 40
  japan.workers = 30
  claim.nation.max_regions = 10
  const rival = world.nations.find((nation) => nation.id !== claim.nation.id) ?? null
  korea.ownerId = rival?.id ?? null
  for (const target of [korea, philippines]) {
    const attack = acceptOrder(world, claim.nation.id, { type: "attack", targetRegionId: target.id, fromRegionId: japan.id, soldiers: 20 })
    assert.equal(attack.ok, false, `no attack on ${target.code} over water`)
    const march = acceptOrder(world, claim.nation.id, { type: "move", targetRegionId: target.id, fromRegionId: japan.id, unit: "workers", workers: 5 })
    assert.equal(march.ok, false, `no march to ${target.code} over water`)
  }
  // The boats' way is still there.
  assert.ok(seaRoute(world.regions, japan.id, korea.id), "boats can sail from Japan to Korea")
  assert.ok(seaRoute(world.regions, japan.id, philippines.id))
})

test("a world map saved while sea links also counted as neighbours loses them on load", () => {
  const world = worldMap()
  const japan = world.regions.find((region) => region.code === "JPN")!
  const korea = world.regions.find((region) => region.code === "KOR")!
  japan.neighbors = [...japan.seaNeighbors!]
  korea.neighbors = [...new Set([...korea.neighbors, japan.id])].sort((a, b) => a - b)
  const loaded = normalizeWorld(JSON.parse(JSON.stringify(world)) as World)
  const again = (code: string) => loaded.regions.find((region) => region.code === code)!
  assert.deepEqual(again("JPN").neighbors, [])
  assert.ok(!again("KOR").neighbors.includes(japan.id))
  assert.ok(again("KOR").neighbors.length > 0, "its land neighbours stay")
  assert.ok(again("JPN").seaNeighbors!.includes(korea.id), "the sea links stay for boats")
})

test("routes across the date line are short, the way round the globe", () => {
  const world = worldMap()
  const alaska = world.regions.find((region) => region.code === "ALA")!
  const farEast = world.regions.find((region) => region.code === "RFE")!
  assert.ok(alaska.seaNeighbors!.includes(farEast.id))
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
