// Phase 1 of step 17c: these pages are not restyled with the design tokens yet, so they are PINNED
// to the light theme (their hard-coded light colors would be unreadable on a dark page). The wrapper
// fills the viewport with its own background and text color; globals.css also makes the html
// background light while it is present (no dark edge on short pages or overscroll). Remove in Phase 2.
export default function PinnedLightLayout({ children }: { children: React.ReactNode }) {
  return (
    <div data-theme="light" className="theme-pin">
      {children}
    </div>
  );
}
