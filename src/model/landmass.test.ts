import assert from "node:assert/strict"
import { test } from "node:test"
import { SEA_COLOR, TERRAIN_FILL, enclosedFaces, landPatches, polygonArea } from "../client/landmass.js"
import type { MapNode } from "../client/landmass.js"
import { generateRegions } from "../sim/index.js"

/** Builds nodes from coordinates and links given as [from, to] pairs. */
function graph(points: [number, number][], links: [number, number][]): MapNode[] {
  const nodes: MapNode[] = points.map(([x, y], id) => ({ id, x, y, neighbors: [] }))
  for (const [a, b] of links) {
    nodes[a]!.neighbors.push(b)
    nodes[b]!.neighbors.push(a)
  }
  return nodes
}

const totalArea = (patches: { points: { x: number; y: number }[] }[]): number => patches.reduce((sum, patch) => sum + polygonArea(patch.points), 0)

test("three regions joined all round enclose one triangle of land, shared between them", () => {
  const nodes = graph([[0, 0], [100, 0], [0, 100]], [[0, 1], [1, 2], [2, 0]])
  assert.equal(enclosedFaces(nodes).length, 1)
  const patches = landPatches(nodes)
  assert.deepEqual(patches.map((patch) => patch.regionId).sort(), [0, 1, 2])
  assert.ok(Math.abs(totalArea(patches) - 5000) < 1e-6, `covers the whole triangle (${totalArea(patches)})`)
})

test("paths that do not close up enclose nothing", () => {
  assert.deepEqual(landPatches(graph([[0, 0], [100, 0], [200, 50], [300, 0]], [[0, 1], [1, 2], [2, 3]])), [], "a chain")
  assert.deepEqual(landPatches(graph([[0, 0], [100, 0], [50, 90], [150, 90]], [[0, 1], [0, 2], [0, 3]])), [], "a star")
  assert.deepEqual(landPatches(graph([[0, 0], [100, 0]], [])), [], "regions with no paths")
  assert.deepEqual(landPatches([]), [])
})

test("two triangles that share a path make two areas, and a square with no diagonal makes one", () => {
  const diamond = graph([[0, 0], [100, 0], [100, 100], [200, 100]], [[0, 1], [1, 2], [0, 2], [1, 3], [2, 3]])
  assert.equal(enclosedFaces(diamond).length, 2)
  assert.ok(Math.abs(totalArea(landPatches(diamond)) - 10000) < 1e-6)

  const square = graph([[0, 0], [100, 0], [100, 100], [0, 100]], [[0, 1], [1, 2], [2, 3], [3, 0]])
  const faces = enclosedFaces(square)
  assert.equal(faces.length, 1)
  assert.equal(faces[0]!.length, 4)
  assert.ok(Math.abs(totalArea(landPatches(square)) - 10000) < 1e-6, "an area closed by four paths is filled as one")
})

test("a square with a region in the middle joined to every corner makes four areas, and the outside stays sea", () => {
  const nodes = graph([[0, 0], [100, 0], [100, 100], [0, 100], [50, 50]], [[0, 1], [1, 2], [2, 3], [3, 0], [4, 0], [4, 1], [4, 2], [4, 3]])
  assert.equal(enclosedFaces(nodes).length, 4)
  assert.ok(Math.abs(totalArea(landPatches(nodes)) - 10000) < 1e-6, "exactly the square, nothing beyond it")
})

test("a path that dead-ends inside an area does not change how much is filled", () => {
  const nodes = graph([[0, 0], [200, 0], [0, 200], [40, 40]], [[0, 1], [1, 2], [2, 0], [0, 3]])
  assert.equal(enclosedFaces(nodes).length, 1)
  assert.ok(Math.abs(totalArea(landPatches(nodes)) - 20000) < 1e-6)
  const outside = graph([[0, 0], [200, 0], [0, 200], [-60, -60]], [[0, 1], [1, 2], [2, 0], [0, 3]])
  assert.ok(Math.abs(totalArea(landPatches(outside)) - 20000) < 1e-6, "and a dead end outside adds nothing")
})

test("every point of an area goes to the nearest of the regions around it", () => {
  const nodes = graph([[0, 0], [300, 0], [0, 100]], [[0, 1], [1, 2], [2, 0]])
  const byId = new Map(nodes.map((node) => [node.id, node]))
  for (const patch of landPatches(nodes)) {
    const centre = {
      x: patch.points.reduce((sum, p) => sum + p.x, 0) / patch.points.length,
      y: patch.points.reduce((sum, p) => sum + p.y, 0) / patch.points.length,
    }
    const nearest = nodes.map((node) => node.id).sort((a, b) => Math.hypot(byId.get(a)!.x - centre.x, byId.get(a)!.y - centre.y) - Math.hypot(byId.get(b)!.x - centre.x, byId.get(b)!.y - centre.y))[0]
    assert.equal(patch.regionId, nearest)
  }
})

test("on generated worlds the land is exactly the enclosed areas, stays inside the map and leaves a sea around it", () => {
  for (const count of [20, 45, 100]) {
    for (let seed = 1; seed <= 12; seed++) {
      const regions = generateRegions(seed * 977, count)
      const nodes: MapNode[] = regions.map((region) => ({ id: region.id, x: region.x, y: region.y, neighbors: region.neighbors }))
      const faces = enclosedFaces(nodes)
      const patches = landPatches(nodes)
      const label = `seed ${seed * 977}, ${count} regions`
      assert.ok(faces.length >= 1, `${label}: the map has enclosed land (${faces.length} areas)`)
      // Small worlds have few closed loops, so some regions there stand on open sea; larger ones are almost entirely land.
      if (count >= 45) assert.ok(new Set(faces.flat()).size >= count * 0.9, `${label}: nearly every region stands on land`)

      const faceArea = faces.reduce((sum, ids) => sum + polygonArea(ids.map((id) => nodes[id]!)), 0)
      assert.ok(Math.abs(totalArea(patches) - faceArea) < faceArea * 1e-9 + 1e-6, `${label}: patches cover the enclosed land exactly`)

      const minX = Math.min(...nodes.map((n) => n.x))
      const maxX = Math.max(...nodes.map((n) => n.x))
      const minY = Math.min(...nodes.map((n) => n.y))
      const maxY = Math.max(...nodes.map((n) => n.y))
      for (const patch of patches) {
        for (const p of patch.points) {
          assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), label)
          assert.ok(p.x >= minX - 1e-6 && p.x <= maxX + 1e-6 && p.y >= minY - 1e-6 && p.y <= maxY + 1e-6, `${label}: no land beyond the outermost regions`)
        }
      }
      assert.ok(faceArea < (maxX - minX) * (maxY - minY), `${label}: the land is a shape inside the box, not the whole box`)
    }
  }
})

test("every terrain has its own colour, far enough apart to tell, and the sea is a deep greenish blue", () => {
  const terrains = ["mountains", "hills", "forest", "plains", "desert", "coast"]
  assert.deepEqual(Object.keys(TERRAIN_FILL).sort(), [...terrains].sort())
  const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  for (const colour of [...Object.values(TERRAIN_FILL), SEA_COLOR]) assert.match(colour, /^#[0-9a-f]{6}$/)
  assert.equal(new Set(Object.values(TERRAIN_FILL)).size, 6)
  const [r, g, b] = rgb(SEA_COLOR) as [number, number, number]
  assert.ok(b > r && g > r && Math.max(r, g, b) < 100, "dark, with more green and blue than red")
  // The named colours: dark grey mountains, dark green forest, light green plains, yellow desert, light blue coast, light grey hills.
  const [mr, mg, mb] = rgb(TERRAIN_FILL.mountains!) as [number, number, number]
  assert.ok(Math.max(mr, mg, mb) < 140 && Math.max(mr, mg, mb) - Math.min(mr, mg, mb) < 20, "mountains are dark grey")
  const [hr, hg, hb] = rgb(TERRAIN_FILL.hills!) as [number, number, number]
  assert.ok(Math.min(hr, hg, hb) > 180 && Math.max(hr, hg, hb) - Math.min(hr, hg, hb) < 20, "hills are light grey")
  const [fr, fg, fb] = rgb(TERRAIN_FILL.forest!) as [number, number, number]
  assert.ok(fg > fr && fg > fb && fg < 150, "forest is dark green")
  const [pr, pg, pb] = rgb(TERRAIN_FILL.plains!) as [number, number, number]
  assert.ok(pg > pr && pg > pb && pg > 190, "plains are light green")
  const [dr, dg, db] = rgb(TERRAIN_FILL.desert!) as [number, number, number]
  assert.ok(dr > 200 && dg > 160 && db < 120, "desert is yellow")
  const [cr, cg, cb] = rgb(TERRAIN_FILL.coast!) as [number, number, number]
  assert.ok(cb > cg && cg > cr && cb > 220, "coast is light blue")
})
