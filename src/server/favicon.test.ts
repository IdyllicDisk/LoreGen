import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public")

test("the page names a favicon, and the files it names exist and are real images", async () => {
  const html = await readFile(path.join(publicDir, "index.html"), "utf8")
  const hrefs = [...html.matchAll(/<link rel="icon"[^>]*href="([^"]+)"/g)].map((match) => match[1]!)
  assert.deepEqual(hrefs, ["/favicon.ico", "/img/favicon.png"])

  assert.ok(html.includes('<link rel="apple-touch-icon" href="/img/apple-touch-icon.png"'))

  const ico = await readFile(path.join(publicDir, "favicon.ico"))
  assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 3], "an icon file holding three sizes")
  const sizes = [0, 1, 2].map((index) => ico[6 + index * 16]!)
  assert.deepEqual(sizes, [16, 32, 48])
  for (let index = 0; index < 3; index++) {
    const length = ico.readUInt32LE(6 + index * 16 + 8)
    const offset = ico.readUInt32LE(6 + index * 16 + 12)
    assert.ok(offset + length <= ico.length)
    assert.equal(ico.readUInt32LE(offset), 40, "each size is stored as a classic bitmap, which every browser reads")
  }

  const png = await readFile(path.join(publicDir, "img", "favicon.png"))
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512])

  const touch = await readFile(path.join(publicDir, "img", "apple-touch-icon.png"))
  assert.equal(touch.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
  assert.deepEqual([touch.readUInt32BE(16), touch.readUInt32BE(20)], [180, 180])
})
