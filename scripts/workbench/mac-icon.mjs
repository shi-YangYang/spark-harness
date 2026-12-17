import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { desktopIcon } from './desktop-icon.mjs'

export async function macIcon(work, source) {
  const image = await desktopIcon(source)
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
