/*
 * Draws the home-screen icons with no image dependency: every pixel is shaded
 * from the golden-hour palette, then written out as a PNG.
 *
 * Run with `node scripts/make-icons.mjs` after changing the artwork.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const OUT = 'public/icons'

const PAPER = [0xee, 0xed, 0xc9]
const COIN = [0xff, 0xbf, 0x00]
const COIN_EDGE = [0xcf, 0xb5, 0x3b]
const INK = [0x24, 0x1d, 0x0b]

const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
const mix = (a, b, t) =>
  a.map((channel, index) => Math.round(channel + (b[index] - channel) * t))

/** Signed distance to a circle, in unit space (negative inside). */
const circle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r

/** Signed distance to a rounded rectangle. */
function box(x, y, cx, cy, halfX, halfY, radius) {
  const dx = Math.abs(x - cx) - halfX + radius
  const dy = Math.abs(y - cy) - halfY + radius
  return (
    Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) +
    Math.min(Math.max(dx, dy), 0) -
    radius
  )
}

/**
 * The lower-case r of the logo, drawn as three rounded bars — a stem, the arm
 * across the top and the short stub that hangs off it — so no font is needed.
 */
function letterR(x, y) {
  const stem = box(x, y, 0.446, 0.515, 0.024, 0.145, 0.02)
  const arm = box(x, y, 0.484, 0.426, 0.038, 0.026, 0.024)
  const stub = box(x, y, 0.504, 0.456, 0.024, 0.03, 0.021)
  return Math.min(stem, arm, stub)
}

/** One pixel of the icon, at unit coordinates. `scale` shrinks it for maskable. */
function shade(px, py, scale = 1) {
  const x = 0.5 + (px - 0.5) / scale
  const y = 0.5 + (py - 0.5) / scale
  let color = PAPER
  const coin = circle(x, y, 0.5, 0.5, 0.335)
  const ring = Math.abs(circle(x, y, 0.5, 0.5, 0.292)) - 0.014
  const letter = letterR(x, y)
  // Alpha of each shape, one pixel wide, so edges are smooth at every size.
  const coinA = clamp(0.5 - coin * 512, 0, 1)
  const ringA = clamp(0.5 - ring * 512, 0, 1)
  const letterA = clamp(0.5 - letter * 512, 0, 1)
  color = mix(color, COIN, coinA)
  color = mix(color, COIN_EDGE, ringA * 0.85)
  color = mix(color, INK, letterA)
  return color
}

// ------------------------------------------------------------------- PNG out

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buffer) {
  let c = -1
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

function png(size, scale = 1) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let py = 0; py < size; py += 1) {
    const row = py * (size * 4 + 1)
    raw[row] = 0
    for (let px = 0; px < size; px += 1) {
      const [r, g, b] = shade((px + 0.5) / size, (py + 0.5) / size, scale)
      const at = row + 1 + px * 4
      raw[at] = r
      raw[at + 1] = g
      raw[at + 2] = b
      raw[at + 3] = 255
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

mkdirSync(OUT, { recursive: true })
const icons = [
  ['icon-192.png', 192, 1],
  ['icon-512.png', 512, 1],
  ['maskable-512.png', 512, 0.78],
  ['apple-touch-icon.png', 180, 1],
]
for (const [name, size, scale] of icons) {
  writeFileSync(`${OUT}/${name}`, png(size, scale))
  console.log(`wrote ${OUT}/${name} (${size}px)`)
}
