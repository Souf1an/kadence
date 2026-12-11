import { Readex_Pro } from "next/font/google";

// Landing page type (owner's pick, Dec 11: model B). Readex Pro is one family drawn for Latin and Arabic
// together, so French and Arabic read as one voice. Variable (weight axis). next/font self-hosts it and scopes
// the files to the routes that import this module: only the landing page downloads it; staff and customer
// screens keep IBM Plex Sans / Plex Sans Arabic.
export const readex = Readex_Pro({ variable: "--font-readex", subsets: ["latin", "latin-ext", "arabic"] });
