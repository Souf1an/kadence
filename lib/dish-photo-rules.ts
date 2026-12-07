// Dish photos: limits and URL rules. Pure (no I/O), shared by the server core, the sweeper, the
// display code and the tests (plan: kadence-handoff/proposals/dish-photos.md).
//
// A photo URL has one of two forms:
//   - a Vercel Blob URL (https, path /dishes/<restaurantId>/<itemId>/...), written only by the upload
//     action after the store returned it (validStoredPhotoUrl);
//   - a demo path from /public (/demo/dishes/<key>.webp), written only by the demo seed.
// There is no SQL CHECK on the URL shape (owner, Dec 7): the host is never pinned, so a Vercel domain
// change cannot break saves.

export const PHOTO_LIMITS = {
  fullMaxBytes: 400 * 1024,
  thumbMaxBytes: 80 * 1024,
  fullMaxSide: 1200,
  thumbMaxSide: 400,
  perHour: 30, // uploads per restaurant
  perDay: 200,
} as const;

/** Blob paths live under this prefix; the sweeper and check:photos only ever list it. */
export const PHOTO_PREFIX = "dishes/";
/** Demo photos ship in /public under this path (lib/demo-seed.ts). */
export const DEMO_PHOTO_PATH = "/demo/dishes/";

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The Blob pathname (before the store's random suffix) for one file of a dish photo. */
export function photoPathname(restaurantId: string, itemId: string, kind: "full" | "thumb", ext: "webp" | "jpg"): string {
  return `${PHOTO_PREFIX}${restaurantId}/${itemId}/${kind}.${ext}`;
}

/**
 * True when a URL returned by the store may be saved for this dish: https, no credentials, query or
 * fragment, a path under /dishes/<restaurantId>/<itemId>/ ending in .webp or .jpg, nothing that walks
 * out of it. The host is deliberately not checked (see the header).
 */
export function validStoredPhotoUrl(url: string, restaurantId: string, itemId: string): boolean {
  if (!ID.test(restaurantId) || !ID.test(itemId)) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || u.port) return false;
  if (u.href !== url) return false; // no normalisation surprises (dot segments, encoded slashes, case)
  const prefix = `/${PHOTO_PREFIX}${restaurantId}/${itemId}/`;
  const rest = u.pathname.slice(prefix.length);
  return u.pathname.startsWith(prefix) && /^[A-Za-z0-9_-]+\.(webp|jpg)$/.test(rest);
}

/** True for a demo photo path from /public: /demo/dishes/<key>.webp or <key>-400.webp. */
export function isDemoPhotoPath(src: string): boolean {
  return /^\/demo\/dishes\/[a-z0-9-]{1,64}\.webp$/.test(src);
}

/** True for a URL that points at the Blob store (anything https); /public paths are never Blob files. */
export function isStoredPhotoUrl(src: string): boolean {
  return src.startsWith("https://");
}

/**
 * The src the display code may render, or null (then it shows the tinted tile). Accepts both forms:
 * a /public demo path and an https Blob URL. Anything else (javascript:, data:, http:, a relative path
 * outside /demo/dishes/) is never rendered.
 */
export function displayablePhotoSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  if (isDemoPhotoPath(src)) return src;
  try {
    const u = new URL(src);
    return u.protocol === "https:" && !u.username && !u.password ? src : null;
  } catch {
    return null;
  }
}

/** The Blob pathname of a stored URL (no leading slash), or null for a /public path or garbage. */
export function storedPathname(src: string): string | null {
  if (!isStoredPhotoUrl(src)) return null;
  try {
    return new URL(src).pathname.slice(1);
  } catch {
    return null;
  }
}
