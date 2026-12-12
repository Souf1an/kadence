import { Suspense } from "react";
import { StaffShell } from "@/components/staff-shell";
// Warm mono type (Dec 7): IBM Plex Sans and Mono, shared with the sign-in and invitation pages.
import { plexMono, plexSans } from "@/components/staff-fonts";

// One shell on every staff page (slice 2). With Cache Components, runtime data in a layout (params of
// this dynamic segment, the session) must sit in its own <Suspense> (layout.md, "With Cache Components").
// The fallback is empty: the pages show their own loading text. The shell is hidden in print (the QR sheet).
// data-ui="warm" switches the palette for the whole page (globals.css, "1b. Warm mono switch").
export default function StaffLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  return (
    <div className={`staff-frame ${plexSans.variable} ${plexMono.variable}`} data-ui="warm">
      <Suspense fallback={null}>
        <StaffShell params={params} />
      </Suspense>
      <div className="staff-main">{children}</div>
    </div>
  );
}
