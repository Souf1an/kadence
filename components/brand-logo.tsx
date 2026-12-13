import { useId } from "react";

// Logo C, the Λ metronome (kadence-handoff/brand/c/mark.js, approved Dec 8): the A without a crossbar is the
// body, the pendulum is a fork woven through the right leg. Master drawing for 40 px and up, the heavier
// two-tine drawing below. Colour: currentColor. Decorative: a name always sits next to it as text.
const SIZES = {
  master: { sw: 5.5, fsw: 3.6, fork: "M32 46V16.5 M28 7.5v5.5a4 4 0 0 0 8 0V7.5 M32 7.5v9.5" },
  small: { sw: 7.5, fsw: 5.5, fork: "M32 46V16.5 M26.5 8.5v4a5.5 5.5 0 0 0 11 0v-4" },
};
const GAP = 2.5;
const TURN = "rotate(36 32 46)";

// detail: the landing header draws the master at 32 px too (the approved mockup); elsewhere below 40 px the heavier drawing.
export function BrandLogo({ size = 40, className = "", detail }: { size?: number; className?: string; detail?: "master" | "small" }) {
  const id = useId();
  const s = SIZES[detail ?? (size < 40 ? "small" : "master")];
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={`shrink-0 ${className}`} aria-hidden="true" focusable="false" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <defs>
        <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
          <rect width="64" height="64" fill="white" />
          <path d={s.fork} transform={TURN} stroke="black" strokeWidth={s.fsw + GAP * 2} />
        </mask>
      </defs>
      <path mask={`url(#${id})`} d="M12 56L32 8l20 48" stroke="currentColor" strokeWidth={s.sw} />
      <path d={s.fork} transform={TURN} stroke="currentColor" strokeWidth={s.fsw} />
    </svg>
  );
}
