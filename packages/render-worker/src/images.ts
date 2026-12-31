import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp, { type OverlayOptions } from 'sharp'

export const fileHash = (value: Buffer | string) =>
  createHash('sha256').update(value).digest('hex')
export async function imageOverview(
  directory: string,
  pages: { slide: number; file: string }[],
) {
  if (!pages.length) throw new Error('Cannot create an empty contact sheet')
  const columns = Math.min(4, pages.length),
    width = 320,
    height = 218
  const overlays: OverlayOptions[] = []
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index]!
    const thumbnail = await sharp(join(directory, page.file))
      .resize(304, 180, { fit: 'contain', background: '#ffffff' })
      .png()
      .toBuffer()
    const thumbnailFile = `thumb-${String(page.slide).padStart(3, '0')}.png`
    await writeFile(join(directory, thumbnailFile), thumbnail)
    const left = (index % columns) * width + 8,
      top = Math.floor(index / columns) * height + 8
    overlays.push(
      { input: thumbnail, left, top },
      {
        input: Buffer.from(
          `<svg width="304" height="22"><text x="4" y="17" font-family="sans-serif" font-size="14" fill="#243044">${page.slide}</text></svg>`,
        ),
        left,
        top: top + 184,
      },
    )
  }
  await sharp({
    create: {
      width: columns * width,
      height: Math.ceil(pages.length / columns) * height,
      channels: 4,
      background: '#e8edf2',
    },
  })
    .composite(overlays)
    .png()
    .toFile(join(directory, 'overview.png'))
}
export async function imageDiff(
  source: string,
  application: string,
  output: string,
) {
  const sourceImage = sharp(source)
  const metadata = await sourceImage.metadata()
  const width = metadata.width!,
    height = metadata.height!
  const left = await sourceImage.removeAlpha().raw().toBuffer()
  const right = await sharp(application)
    .resize(width, height, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer()
  const difference = Buffer.alloc(left.length)
  let changed = 0,
    absolute = 0
  for (let offset = 0; offset < left.length; offset += 3) {
    const delta = Math.max(
      ...[0, 1, 2].map((channel) =>
        Math.abs(left[offset + channel]! - right[offset + channel]!),
      ),
    )
    if (delta > 24) changed++
    for (let channel = 0; channel < 3; channel++) {
      const value = Math.abs(left[offset + channel]! - right[offset + channel]!)
      difference[offset + channel] = value
      absolute += value
    }
  }
  await sharp(difference, { raw: { width, height, channels: 3 } })
    .png()
    .toFile(output)
  return {
    changedPixelRatio: changed / (width * height),
    normalizedMeanAbsoluteError: absolute / (left.length * 255),
    threshold: 24,
    interpretation:
      'Auxiliary pixel signal only; inspect page order, clipping, shifts, text and fonts separately. Application editing remains unverified.',
  }
}
export async function artifact(
  directory: string,
  file: string,
  kind: string,
  slide?: number,
) {
  return {
    kind,
    path: join(directory, file),
    sha256: fileHash(await readFile(join(directory, file))),
    ...(slide === undefined ? {} : { slide }),
  }
}
