"use client";

import { useEffect, useRef, useState } from "react";
import { displayablePhotoSrc } from "@/lib/dish-photo-rules";

// A dish photo, or the tinted tile. Never a broken image (owner, Dec 7):
//   - no photo, or a src the display rule refuses (lib/dish-photo-rules.ts displayablePhotoSrc): the tile;
//   - a photo that fails to load (deleted, or Vercel Blob blocked after the Hobby quota): the tile. Both
//     cases of failure are caught: an error after hydration (onError) and one that happened BEFORE
//     hydration, when React was not listening yet (on mount: complete with no pixels).
// Plain <img>, no next/image optimization (plan section 2): the files are already pre-sized.

export function PhotoTile({ size, className = "" }: { size: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-photo="tile"
      className={`inline-grid flex-none place-items-center rounded-xl bg-accent-soft text-accent-ink ${className}`}
      style={{ width: size, height: size }}
    >
      {/* A plate with a cloche: the generic dish mark until categories carry their own icons. */}
      <svg viewBox="0 0 24 24" width={Math.round(size * 0.45)} height={Math.round(size * 0.45)} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
        <path d="M4 16a8 8 0 0 1 16 0" />
        <path d="M2.5 16h19M12 6.5V8M10.5 6.5h3" />
        <path d="M5 19h14" />
      </svg>
    </span>
  );
}

export function DishPhoto({ src, size, className = "" }: { src: string | null | undefined; size: number; className?: string }) {
  const safe = displayablePhotoSrc(src);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const img = ref.current;
    if (safe && img && img.complete && img.naturalWidth === 0) setFailedSrc(safe); // failed before hydration
  }, [safe]);
  if (!safe || failedSrc === safe) return <PhotoTile size={size} className={className} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- pre-sized files, no optimization (plan section 2)
    <img
      ref={ref}
      src={safe}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      data-photo="img"
      onError={() => setFailedSrc(safe)}
      className={`flex-none rounded-xl bg-accent-soft object-cover ${className}`}
      style={{ width: size, height: size }}
    />
  );
}

// The large photo at the top of the customer's dish detail: full width at a fixed 4:3 box (no layout
// shift), the tinted tile in the same box when there is no photo or it fails.
export function DishHero({ src }: { src: string | null | undefined }) {
  const safe = displayablePhotoSrc(src);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const img = ref.current;
    if (safe && img && img.complete && img.naturalWidth === 0) setFailedSrc(safe);
  }, [safe]);
  const box = "block aspect-[4/3] w-full rounded-[18px] bg-accent-soft";
  if (!safe || failedSrc === safe) {
    return (
      <span aria-hidden="true" data-photo="tile" className={`${box} grid place-items-center text-accent-ink`}>
        <svg viewBox="0 0 24 24" width={64} height={64} fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round">
          <path d="M4 16a8 8 0 0 1 16 0M2.5 16h19M12 6.5V8M10.5 6.5h3M5 19h14" />
        </svg>
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- pre-sized files, no optimization (plan section 2)
    <img ref={ref} src={safe} alt="" width={1200} height={900} loading="lazy" decoding="async" data-photo="img" onError={() => setFailedSrc(safe)} className={`${box} h-auto object-cover`} />
  );
}
