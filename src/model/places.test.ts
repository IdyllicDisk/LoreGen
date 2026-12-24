import assert from "node:assert/strict"
import { test } from "node:test"
import { splitPlaces } from "../client/places.js"

const regions = [
  { id: 0, name: "Fenmoor" },
  { id: 4, name: "Saltwaste" },
  { id: 7, name: "Kazakhstan" },
  { id: 8, name: "Central Asia (excluding Kazakhstan)" },
  { id: 9, name: "Türkiye" },
]

test("every region an event names becomes a place, and the words around it are kept", () => {
  assert.deepEqual(splitPlaces("Ithaca holds Fenmoor, Saltwaste.", regions), ["Ithaca holds ", { name: "Fenmoor", regionId: 0 }, ", ", { name: "Saltwaste", regionId: 4 }, "."])
  assert.deepEqual(splitPlaces("Türkiye's harvest", regions), [{ name: "Türkiye", regionId: 9 }, "'s harvest"])
  assert.deepEqual(splitPlaces("Nothing here.", regions), ["Nothing here."])
  assert.deepEqual(splitPlaces("Nothing here.", []), ["Nothing here."])
})

test("a longer name is never mistaken for a shorter one inside it", () => {
  assert.deepEqual(splitPlaces("Rain in Central Asia (excluding Kazakhstan).", regions), ["Rain in ", { name: "Central Asia (excluding Kazakhstan)", regionId: 8 }, "."])
  assert.deepEqual(splitPlaces("Fenmoorland", regions), ["Fenmoorland"])
  assert.deepEqual(splitPlaces("New Fenmoor takes Fenmoor.", regions, [{ name: "New Fenmoor" }]), ["New Fenmoor takes ", { name: "Fenmoor", regionId: 0 }, "."])
})
