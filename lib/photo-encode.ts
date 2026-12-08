// Dish photos, in the BROWSER (owner dish editor): decode, square crop, resize, re-encode. Plan section 5.
//
// - Decoding: createImageBitmap(file, { imageOrientation: "from-image" }) keeps phone photos upright.
//   A format the browser cannot decode (often HEIC outside Safari) throws: PHOTO_UNSUPPORTED.
// - EXIF and GPS: the files are drawn to a canvas and re-encoded, so only fresh pixels leave the browser.
//   The server refuses any file that still carries EXIF/XMP (lib/photo-bytes.ts).
// - WebP first, JPEG fallback: Safari cannot encode WebP from a canvas (caniuse, WebKit bug 226950: it
//   returns a PNG instead), so the returned blob's TYPE is checked, not trusted. Both files of one photo use
//   the same type (the server requires it).
// - Sizes: the full file at most 1200 px and about 300 KB, the thumbnail at most 400 px and about 60 KB
//   (the server's hard limits are 400 KB and 80 KB). The quality steps down until a file fits.

export type PhotoClientError = "PHOTO_UNSUPPORTED" | "PHOTO_TOO_SMALL" | "PHOTO_ENCODE_FAILED";
export type Crop = { x: number; y: number; side: number };
export type Encoded = { full: Blob; thumb: Blob; ext: "webp" | "jpg" };

export const MIN_SIDE = 200;
const FULL = { side: 1200, maxBytes: 300 * 1024 };
const THUMB = { side: 400, maxBytes: 60 * 1024 };
const QUALITIES = [0.85, 0.8, 0.72, 0.64, 0.56, 0.48, 0.4];
const MAX_INPUT_BYTES = 40 * 1024 * 1024; // a camera original is far below this; refuse absurd files early

export class PhotoPrepError extends Error {
  constructor(readonly code: PhotoClientError) {
    super(code);
  }
}

export async function decodePhoto(file: File): Promise<ImageBitmap> {
  if (file.size > MAX_INPUT_BYTES) throw new PhotoPrepError("PHOTO_UNSUPPORTED");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoPrepError("PHOTO_UNSUPPORTED");
  }
  if (Math.min(bitmap.width, bitmap.height) < MIN_SIDE) {
    bitmap.close();
    throw new PhotoPrepError("PHOTO_TOO_SMALL");
  }
  return bitmap;
}

/** The largest centred square of an image. */
export function centreCrop(width: number, height: number): Crop {
  const side = Math.min(width, height);
  return { x: Math.round((width - side) / 2), y: Math.round((height - side) / 2), side };
}

/** Keeps a crop inside the image (after a drag or an arrow key). */
export function clampCrop(c: Crop, width: number, height: number): Crop {
  return { side: c.side, x: Math.min(Math.max(0, Math.round(c.x)), width - c.side), y: Math.min(Math.max(0, Math.round(c.y)), height - c.side) };
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function draw(bitmap: ImageBitmap, crop: Crop, side: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PhotoPrepError("PHOTO_ENCODE_FAILED");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, crop.x, crop.y, crop.side, crop.side, 0, 0, side, side);
  return canvas;
}

/** The first quality of `type` that fits, or null when the browser does not encode `type` at all. */
async function fit(canvas: HTMLCanvasElement, type: "image/webp" | "image/jpeg", maxBytes: number): Promise<Blob | null | "too-large"> {
  for (const q of QUALITIES) {
    const blob = await toBlob(canvas, type, q);
    if (!blob || blob.type !== type) return null; // not supported: Safari hands back a PNG for WebP
    if (blob.size <= maxBytes) return blob;
  }
  return "too-large";
}

export async function encodePhoto(bitmap: ImageBitmap, crop: Crop): Promise<Encoded> {
  const full = draw(bitmap, crop, Math.min(FULL.side, crop.side));
  const thumb = draw(bitmap, crop, Math.min(THUMB.side, crop.side));
  for (const [type, ext] of [["image/webp", "webp"], ["image/jpeg", "jpg"]] as const) {
    const f = await fit(full, type, FULL.maxBytes);
    if (f === null) continue; // this browser cannot encode this type: try the next one
    if (f === "too-large") throw new PhotoPrepError("PHOTO_ENCODE_FAILED");
    const t = await fit(thumb, type, THUMB.maxBytes);
    if (t === null || t === "too-large") throw new PhotoPrepError("PHOTO_ENCODE_FAILED");
    return { full: f, thumb: t, ext };
  }
  throw new PhotoPrepError("PHOTO_ENCODE_FAILED");
}
