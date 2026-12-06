// The Kadence mark (Tempo): a pendulum arm from a pivot over five graduation ticks, with a cobalt bob.
// Decorative: the restaurant or product name always sits next to it as text.
export function KadenceMark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={`shrink-0 text-ink ${className}`} aria-hidden="true" focusable="false">
      <g stroke="currentColor" strokeWidth={1.6} strokeLinecap="square" fill="none">
        <path d="M5.2 25.6 6.8 24.4M9.6 28.4l1-1.6M16 29.6V27.8M22.4 28.4l-1-1.6M26.8 25.6l-1.6-1.2" />
        <path d="M16 4 21.6 24" strokeWidth={2.4} />
      </g>
      <circle cx="16" cy="4" r="2.4" fill="currentColor" />
      <rect x="18.6" y="21" width="6" height="6" transform="rotate(-15.6 21.6 24)" className="fill-tempo" />
    </svg>
  );
}
