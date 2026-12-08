import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { GlassGuard } from "@/components/customer/glass-guard";

// Customer screens: warm mono palette (data-ui="warm") in liquid glass (data-surface="customer", globals.css
// "Customer glass"). The Plex files are scoped to these routes by next/font.
const plexSans = IBM_Plex_Sans({ variable: "--font-plex-sans", subsets: ["latin", "latin-ext"] });
const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin", "latin-ext"], weight: ["400", "500", "600"] });

export default function CustomerLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`${plexSans.variable} ${plexMono.variable}`} data-ui="warm" data-surface="customer">
      <GlassGuard />
      {children}
    </div>
  );
}
