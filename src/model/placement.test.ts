import assert from "node:assert/strict"
import { test } from "node:test"
import { landPatches } from "../client/landmass.js"
import { SHORE_MARGIN, fits, findSpot, placeAll, polygonMask, rectsOverlap } from "../client/placement.js"
import type { Mask, Rect, Request } from "../client/placement.js"
import { MARK_MIN, markHover } from "../client/tips.js"
import { CASTLE_MIN_SOLDIERS, FARMHOUSE_MIN_FARMERS, VILLAGE_MIN_WORKERS, generateRegions } from "../sim/index.js"

const square = (x1: number, y1: number, x2: number, y2: number) => [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }]
const rect = (x1: number, y1: number, x2: number, y2: number): Rect => ({ x1, y1, x2, y2 })

test("a polygon mask knows land from water, including across bucket borders", () => {
  const mask = polygonMask([square(100, 100, 400, 300)])
  assert.equal(mask.cover(200, 200), 1)
  assert.equal(mask.cover(50, 200), 0)
  assert.equal(mask.cover(399, 299), 1)
  assert.equal(mask.cover(401, 200), 0)
  assert.equal(mask.cover(-5000, 9000), 0)
})

test("land pictures need all of their area on land, boats none of theirs, and neither may touch a taken box", () => {
  const mask = polygonMask([square(0, 0, 200, 200)])
  assert.ok(fits(rect(50, 50, 100, 100), false, mask, null, []))
  assert.ok(!fits(rect(180, 50, 230, 100), false, mask, null, []), "half in the sea")
  assert.ok(fits(rect(300, 50, 340, 100), true, mask, null, []))
  assert.ok(!fits(rect(190, 50, 240, 100), true, mask, null, []), "a boat reaching onto land")
  assert.ok(!fits(rect(200 + SHORE_MARGIN - 1, 50, 260, 100), true, mask, null, []), "a boat hard against the shore")
  assert.ok(!fits(rect(50, 50, 100, 100), false, mask, null, [rect(90, 90, 120, 120)]), "overlapping another picture")
  assert.ok(!fits(rect(50, 50, 100, 100), false, mask, rect(60, 0, 300, 300), []), "outside the bounds")
})

test("only the bottom quarter of a picture needs the right ground", () => {
  // Land fills y 100 to 300. A castle 50 tall may have most of its height over the sea above the coast.
  const land = polygonMask([square(0, 100, 200, 300)])
  assert.ok(fits(rect(50, 65, 90, 115), false, land, null, []), "top three quarters over the sea, bottom quarter on land")
  assert.ok(!fits(rect(50, 60, 90, 110), false, land, null, []), "bottom quarter partly in the sea")
  assert.ok(!fits(rect(190, 120, 230, 170), false, land, null, []), "bottom quarter running off the side of the land")
  // Land from y 85: the old half-height rule would have refused this 60-tall picture, the quarter rule accepts it.
  const shelf = polygonMask([square(0, 85, 200, 300)])
  assert.ok(fits(rect(50, 45, 90, 105), false, shelf, null, []), "only the lowest quarter is on land")
  // The same coast seen by a boat: sea above y 100. Its upper part may reach over land, its bottom quarter may not touch it.
  assert.ok(!fits(rect(50, 60, 90, 120), true, land, null, []), "boat bottom quarter touching land")
  assert.ok(fits(rect(50, 40, 90, 80), true, land, null, []), "boat wholly on water")
  assert.ok(fits(rect(50, 70, 90, 110), true, { cover: (_x, y) => (y > 80 ? 0 : 1) }, null, []), "boat top over land, bottom quarter on water")
  assert.ok(!fits(rect(50, 70, 90, 110), true, { cover: (_x, y) => (y > 95 ? 1 : 0) }, null, []), "boat bottom quarter over land")
})

test("a narrow strip of sea inside a picture is noticed", () => {
  const mask = polygonMask([square(0, 0, 100, 100), square(103, 0, 200, 100)])
  assert.ok(!fits(rect(60, 20, 140, 60), false, mask, null, []))
})

test("the search stays as near the region as it can and starts in the preferred direction", () => {
  const free: Mask = { cover: () => 1 }
  const request: Request = { key: "village:1", ax: 500, ay: 500, w: 40, h: 20, water: false, angle: -Math.PI / 2 }
  const spot = findSpot(request, free, null, [rect(480, 480, 520, 520)], 300)!
  assert.ok(spot, "found")
  assert.ok(spot.y2 <= 480 - 2 + 1e-6, "above the taken box, the preferred side")
  assert.ok(Math.abs((spot.x1 + spot.x2) / 2 - 500) < 1e-6)
  const none = findSpot(request, { cover: () => 0 }, null, [], 120)
  assert.equal(none, null, "no land at all")
})

test("kept pictures stay where they are and the others work round them", () => {
  const mask: Mask = { cover: () => 1 }
  const request = (key: string): Request => ({ key, ax: 100, ay: 100, w: 30, h: 30, water: false, angle: 0 })
  const kept = new Map([["a", rect(100, 100, 130, 130)]])
  const placed = placeAll([request("a"), request("b")], mask, null, [], kept)
  assert.deepEqual(placed.rects.get("a"), kept.get("a"))
  assert.ok(!rectsOverlap(placed.rects.get("a")!, placed.rects.get("b")!))
})

/** A whole generated map with every region showing all its pictures and a boat off every region. */
function crowdedMap(seed: number) {
  const regions = generateRegions(seed)
  const NODE_W = 104
  const NODE_H = 60
  const GAP = 5
  const sizes = { village: { w: 120, h: 27 }, farmhouse: { w: 68, h: 37 }, castle: { w: 48, h: 57 } }
  const patches = landPatches(regions.map((region) => ({ id: region.id, x: region.x, y: region.y, neighbors: region.neighbors })))
  const mask = polygonMask(patches.map((patch) => patch.points))
  const bodies = regions.map((region) => rect(region.x - NODE_W / 2 - GAP, region.y - NODE_H / 2 - GAP, region.x + NODE_W / 2 + GAP, region.y + NODE_H / 2 + GAP))
  const requests: Request[] = []
  for (const kind of ["village", "farmhouse", "castle"] as const) {
    for (const region of regions) {
      requests.push({ key: `${kind}:${region.id}`, ax: region.x, ay: region.y, w: sizes[kind].w, h: sizes[kind].h, water: false, angle: kind === "village" ? -Math.PI / 2 : kind === "farmhouse" ? Math.PI : 0 })
    }
  }
  // Boats only lie off regions on the coast; here every region with fewer than four paths counts.
  for (const region of regions) {
    if (region.neighbors.length >= 4) continue
    requests.push({ key: `boat:${region.id}`, ax: region.x, ay: region.y, w: 49, h: 49, water: true, angle: Math.PI / 2 })
  }
  const xs = regions.map((region) => region.x)
  const ys = regions.map((region) => region.y)
  const bounds = rect(Math.min(...xs) - 100, Math.min(...ys) - 100, Math.max(...xs) + 100, Math.max(...ys) + 100)
  return { regions, mask, bodies, requests, bounds }
}

test("on generated maps every picture finds a place: on land or water, near its region, overlapping nothing", () => {
  let near = 0
  let total = 0
  for (const seed of [1, 7, 23, 99, 2024]) {
    const { regions, mask, bodies, requests, bounds } = crowdedMap(seed)
    const placed = placeAll(requests, mask, bounds, bodies)
    assert.deepEqual(placed.unplaced, [], `seed ${seed}: all placed`)
    const all = [...placed.rects.entries()]
    for (const [key, spot] of all) {
      const request = requests.find((item) => item.key === key)!
      assert.ok(fits(spot, request.water, mask, bounds, []), `${key} (seed ${seed}) stands on the right ground`)
      for (const body of bodies) assert.ok(!rectsOverlap(spot, body), `${key} (seed ${seed}) clear of the region boxes`)
      const distance = Math.hypot((spot.x1 + spot.x2) / 2 - request.ax, (spot.y1 + spot.y2) / 2 - request.ay)
      total++
      if (distance <= 200) near++
      assert.ok(distance <= 1080 + 1e-6, `${key} (seed ${seed}) within reach`)
    }
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.ok(!rectsOverlap(all[i]![1], all[j]![1]), `${all[i]![0]} and ${all[j]![0]} overlap (seed ${seed})`)
    assert.ok(regions.length > 0)
  }
  assert.ok(near / total > 0.85, `most pictures stay close even on a map where every region shows everything (${near}/${total})`)
})

test("the hover text names the picture, the region and how many people it stands for", () => {
  assert.equal(markHover("village", "Deepfold"), "Town of Deepfold. This indicates that at least 20 workers live in the region.")
  assert.equal(markHover("castle", "Ash"), "Castle of Ash. This indicates that at least 20 soldiers live in the region.")
  assert.equal(markHover("farmhouse", "Ash"), "Farm of Ash. This indicates that at least 20 farmers live in the region.")
  assert.deepEqual([VILLAGE_MIN_WORKERS, CASTLE_MIN_SOLDIERS, FARMHOUSE_MIN_FARMERS], [MARK_MIN, MARK_MIN, MARK_MIN], "matches the rule that shows the pictures")
})
