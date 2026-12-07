import { Suspense } from "react";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { StaffShell } from "@/components/staff-shell";

// Warm mono type (Dec 7), staff pages only: next/font scopes the files to the routes that use them, so the
// landing page and the customer menu do not download them. Plex Sans is variable (weight axis); Plex Mono is
// static. Arabic words keep IBM Plex Sans Arabic from the root layout (globals.css, "Warm mono type").
const plexSans = IBM_Plex_Sans({ variable: "--font-plex-sans", subsets: ["latin", "latin-ext"] });
const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin", "latin-ext"], weight: ["400", "500", "600"] });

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
