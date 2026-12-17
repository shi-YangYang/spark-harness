import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'

// Only the app icon gets a tile. Keep the original transparent mark for the
// workbench and the Windows icon, and leave room for the macOS Dock shadow.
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

export async function macIcon(work, source) {
  // The flame is bottom-heavy: center the visible mark rather than the PNG box.
  const flame = await sharp(source).resize(624, 624).png().toBuffer()
  const image = await sharp(tile).composite([{ input: flame, left: 214, top: 177 }]).png().toBuffer()
  const set = join(work, 'spark.iconset')
  const icon = join(work, 'spark.icns')
  await mkdir(set)
  for (const size of [16, 32, 128, 256, 512]) {
    const file = join(set, 'icon_' + size + 'x' + size)
    await sharp(image).resize(size).toFile(file + '.png')
    await sharp(image).resize(2 * size).toFile(file + '@2x.png')
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', set, '-o', icon], { env: {} })
  return icon
}
