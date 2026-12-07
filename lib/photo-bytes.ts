// Dish photos: the real file type and pixel size, read from the BYTES (never the name or the MIME type
// the browser sent). Pure, no I/O: scripts/test-dish-photos.ts part A checks it directly.
//
// Accepted (what a browser canvas produces, plan section 5):
//   - WebP: "RIFF" <size> "WEBP", the RIFF size matching the file exactly (no trailing bytes), then
//     chunks from an allowlist: VP8X (extended header), ICCP (colour profile), ALPH (alpha), and one
//     image chunk "VP8 " (lossy) or "VP8L" (lossless). Refused: animation (the VP8X flag or ANIM/ANMF),
//     EXIF and XMP (the VP8X flags or the chunks), and any other chunk.
//   - JPEG: FF D8 ... FF D9, segments walked up to the start of scan. Allowed markers: APP0 (JFIF),
//     APP2 (ICC), APP14 (Adobe), DQT, DHT, DRI and one baseline/progressive SOF. Refused: APP1 (Exif
//     and XMP), every other APPn (IPTC and vendor data), COM (comments), and anything unknown.
// Everything else (PNG, GIF, SVG, HTML, a renamed file, a truncated one) is refused.

export type PhotoType = "webp" | "jpeg";
export type SniffResult =
  | { ok: true; type: PhotoType; width: number; height: number }
  | { ok: false; reason: string };

const no = (reason: string): SniffResult => ({ ok: false, reason });
const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const u16le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u24le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const u32le = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const u16be = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];

// VP8X flag bits (WebP container spec): ICC 0x20, alpha 0x10, EXIF 0x08, XMP 0x04, animation 0x02.
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;
const VP8X_ANIM = 0x02;

function sniffWebp(b: Uint8Array): SniffResult {
  if (b.length < 30) return no("truncated");
  if (u32le(b, 4) + 8 !== b.length) return no("riff size mismatch");
  let at = 12;
  let header: { width: number; height: number } | null = null;
  let image: { width: number; height: number } | null = null;
  let first = true;
  while (at < b.length) {
    if (at + 8 > b.length) return no("truncated chunk");
    const id = ascii(b, at, 4);
    const size = u32le(b, at + 4);
    const data = at + 8;
    if (data + size > b.length) return no("chunk overruns file");
    if (id === "VP8X") {
      if (!first || size < 10) return no("bad VP8X");
      const flags = b[data];
      if (flags & VP8X_ANIM) return no("animated");
      if (flags & (VP8X_EXIF | VP8X_XMP)) return no("metadata");
      header = { width: u24le(b, data + 4) + 1, height: u24le(b, data + 7) + 1 };
    } else if (id === "VP8 ") {
      if (image) return no("two image chunks");
      // Frame tag (3 bytes), start code 9D 01 2A, then 14-bit width and height (2 scale bits each).
      if (size < 10 || b[data + 3] !== 0x9d || b[data + 4] !== 0x01 || b[data + 5] !== 0x2a) return no("bad VP8");
      image = { width: u16le(b, data + 6) & 0x3fff, height: u16le(b, data + 8) & 0x3fff };
    } else if (id === "VP8L") {
      if (image) return no("two image chunks");
      if (size < 5 || b[data] !== 0x2f) return no("bad VP8L");
      const bits = u32le(b, data + 1);
      image = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    } else if (id === "ICCP" || id === "ALPH") {
      if (!header) return no(`${id} without VP8X`);
    } else {
      // EXIF, XMP, ANIM, ANMF and anything unknown.
      return no(`chunk ${JSON.stringify(id)}`);
    }
    first = false;
    at = data + size + (size & 1); // chunks are padded to an even size
  }
  if (at !== b.length) return no("trailing bytes");
  if (!image) return no("no image chunk");
  if (header && (header.width !== image.width || header.height !== image.height)) return no("size mismatch");
  return { ok: true, type: "webp", ...image };
}

// SOF markers that carry the frame size (C4 DHT, C8 JPG and CC DAC are not frames).
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const JPEG_ALLOWED = new Set([0xe0, 0xe2, 0xee, 0xdb, 0xc4, 0xdd]);

function sniffJpeg(b: Uint8Array): SniffResult {
  if (b.length < 32) return no("truncated");
  if (b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return no("no end marker");
  let at = 2;
  let frame: { width: number; height: number } | null = null;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return no("bad segment");
    const marker = b[at + 1];
    const len = u16be(b, at + 2);
    if (len < 2 || at + 2 + len > b.length) return no("segment overruns file");
    if (marker === 0xda) {
      if (!frame) return no("scan before frame");
      return { ok: true, type: "jpeg", ...frame };
    }
    if (SOF.has(marker)) {
      if (frame) return no("two frames");
      if (len < 8) return no("bad frame");
      frame = { height: u16be(b, at + 5), width: u16be(b, at + 7) };
    } else if (marker === 0xe1) {
      return no("metadata"); // APP1: Exif or XMP
    } else if (!JPEG_ALLOWED.has(marker)) {
      return no(`marker ${marker.toString(16)}`);
    }
    at += 2 + len;
  }
  return no("no scan");
}

/** The real type and size of an uploaded photo, or why it is refused. */
export function sniffPhoto(bytes: Uint8Array): SniffResult {
  if (bytes.length === 0) return no("empty");
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return sniffWebp(bytes);
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return sniffJpeg(bytes);
  return no("not WebP or JPEG");
}
