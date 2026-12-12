import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";

// Warm mono type (Dec 7): IBM Plex Sans (variable, weight axis) and Plex Mono (static). Used by the staff layout and
// the sign-in and invitation pages (Dec 12). next/font scopes the files to the routes that import this module, so
// the landing page and the customer menu do not download them. Arabic words keep IBM Plex Sans Arabic from the root
// layout on staff pages; the sign-in and invitation pages use the landing's Readex Pro for Arabic.
export const plexSans = IBM_Plex_Sans({ variable: "--font-plex-sans", subsets: ["latin", "latin-ext"] });
export const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin", "latin-ext"], weight: ["400", "500", "600"] });
