/**
 * @fileoverview Image thumbnails: Entry stores `temp/<2>/<2>/thumb/<name>.png` beside the original,
 * fitted in 96x96 keeping aspect. SVG gets none.
 */
import sharp from 'sharp';

const THUMB_BOX = 96;

/**
 * Thumbnail PNG for image bytes, or null for unsupported formats such as SVG.
 *
 * @param bytes - original image bytes
 * @param box - side of the square box (default 96)
 * @returns thumbnail PNG or null
 * @example
 * const thumbnailBuffer = await makeThumbnail(imageBuffer);
 * if (thumbnailBuffer) {
 *   // thumbnail ready
 * }
 */
export async function makeThumbnail(bytes: Buffer, box = THUMB_BOX): Promise<Buffer | null> {
  if (!bytes?.length) return null;
  try {
    const image = sharp(bytes, { animated: false });
    const { format, width, height } = await image.metadata();
    // SVG needs a size to render, so Entry makes no thumbnail for it either.
    if (!format || format === 'svg' || !width || !height) return null;

    return await image
      // `inside` fits keeping aspect; withoutEnlargement keeps small images unscaled.
      .resize({ width: box, height: box, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch {
    return null; // One unreadable image does not stop the build.
  }
}

export { THUMB_BOX };
