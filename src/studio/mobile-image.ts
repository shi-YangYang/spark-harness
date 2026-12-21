import { validateImageFile } from '@deepseek-ai/dsh-attachment-local'
import { mobileImageBytes } from '../shared/mobile.ts'
import { MobileFailure } from './mobile-access.ts'

/** Use the native decoder, not a JPEG extension or client-supplied dimensions.
 * This admission pass does not publish a file; the accepted prompt does. */
export async function mobileImage(image: { mediaType: 'image/jpeg'; data: string }) {
  const data = Buffer.from(image.data, 'base64')
  if (data.byteLength > mobileImageBytes) throw new MobileFailure('too_large')
  if (data.toString('base64') !== image.data) throw new MobileFailure('invalid_input')
  const policy = { maxPixels: 1_440_000, maxDimension: 1600, maxBytes: mobileImageBytes }
  try {
    await validateImageFile({ data, mediaType: image.mediaType }, {
      maxImageBytes: mobileImageBytes, maxImagesPerMessage: 1, maxMessageImageBytes: mobileImageBytes,
      mediaTypes: ['image/jpeg'], maxImagePixels: policy.maxPixels, maxImageDimension: policy.maxDimension,
    }, policy)
  } catch {
    throw new MobileFailure('invalid_input')
  }
  return { type: 'image', mediaType: image.mediaType, data: image.data } as const
}
