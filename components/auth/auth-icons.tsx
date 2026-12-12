// Small decorative icons for the sign-in and invitation pages (aria-hidden; the words carry the meaning).
// No "use client": used by server and client components alike.
const base = { fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: false } as const;

export function AlertIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" strokeWidth="2" {...base}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16.5v.01" />
    </svg>
  );
}

export function ClockIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" strokeWidth="2" {...base}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

export function CheckIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" strokeWidth="2.2" {...base}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

// The round stamp at the end of a primary button (the landing's): a play mark, mirrored in Arabic by CSS; a turning
// ring while the action runs (still under reduced motion: the button's words say it).
export function Stamp({ busy = false }: { busy?: boolean }) {
  return (
    <span className="a-stamp" aria-hidden="true">
      {busy ? (
        <span className="a-spin" />
      ) : (
        <svg className="a-flip" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
          <path d="M8 5l12 7-12 7z" />
        </svg>
      )}
    </span>
  );
}
