import { Buffer } from 'node:buffer'
import sharp from 'sharp'

// Only native desktop icons get a tile. Keep the transparent mark in the workbench.
const tile = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">
  <defs>
    <linearGradient id="surface" x2="0" y2="1">
      <stop stop-color="#fff"/><stop offset="1" stop-color="#f5f5f7"/>
    </linearGradient>
    <filter id="shadow"><feGaussianBlur stdDeviation="11"/></filter>
    <path id="plate" d="M392 100H632
      C752 100 814 100 869 155S924 272 924 392V632
      C924 752 924 814 869 869S752 924 632 924H392
      C272 924 210 924 155 869S100 752 100 632V392
      C100 272 100 210 155 155S272 100 392 100Z"/>
  </defs>
  <use href="#plate" y="10" filter="url(#shadow)" fill="#19191e" opacity=".19"/>
  <use href="#plate" fill="url(#surface)" stroke="#fff" stroke-width="3"/>
</svg>`)

export async function desktopIcon(source) {
  // The flame is bottom-heavy: center the visible mark rather than the PNG box.
  const flame = await sharp(source).resize(624, 624).png().toBuffer()
  return sharp(tile).composite([{ input: flame, left: 214, top: 177 }]).png().toBuffer()
}

export async function windowsIcon(source) {
  const image = await desktopIcon(source)
  const resize = size => sharp(image).resize(size, size).ensureAlpha().png()

  // ICO directory followed by self-contained 32-bit PNG frames (0 = 256px).
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const header = Buffer.alloc(6 + sizes.length * 16)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  const frames = []
  let offset = header.length
  for (const [index, size] of sizes.entries()) {
    const frame = await resize(size).toBuffer()
    const start = 6 + index * 16
    header[start] = header[start + 1] = size % 256
    header.writeUInt16LE(1, start + 4)
    header.writeUInt16LE(32, start + 6)
    header.writeUInt32LE(frame.length, start + 8)
    header.writeUInt32LE(offset, start + 12)
    frames.push(frame)
    offset += frame.length
  }
  return Buffer.concat([header, ...frames])
}
