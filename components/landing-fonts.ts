import { IBM_Plex_Mono, Readex_Pro } from "next/font/google";

// Landing page type (owner's pick, Dec 11: model B). Readex Pro is one family drawn for Latin and Arabic
// together, so French and Arabic read as one voice. Variable (weight axis). next/font self-hosts it and scopes
// the files to the routes that import this module: only the landing page downloads it; staff and customer
// screens keep IBM Plex Sans / Plex Sans Arabic.
// Times and counts (the header clock, the ticket) are IBM Plex Mono, as the approved mockup (round 3, Dec 13: the landing
// had no mono face loaded and fell back to the system's). Same options as components/staff-fonts.ts, loaded here only.
export const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin", "latin-ext"], weight: ["400", "500", "600"] });
export const readex = Readex_Pro({ variable: "--font-readex", subsets: ["latin", "latin-ext", "arabic"] });
