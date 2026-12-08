// The round "stamp" at the end of a primary button (warm mono): the next step's icon on the on-accent colour.
// Decorative: the button's own label says what it does.
export function Stamp({ paths, mirror = false }: { paths: readonly string[]; mirror?: boolean }) {
  return (
    <span className="btn-stamp" aria-hidden="true">
      <svg viewBox="0 0 24 24" className={`h-5 w-5 ${mirror ? "rtl:-scale-x-100" : ""}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" focusable="false">
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    </span>
  );
}
