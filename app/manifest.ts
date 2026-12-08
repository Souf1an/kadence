import type { MetadataRoute } from "next";
import { THEME_COLORS } from "@/lib/theme";

// Web manifest: name and icons only. display stays "browser" (no installed-app behaviour).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Kadence",
    short_name: "Kadence",
    start_url: "/",
    display: "browser",
    background_color: THEME_COLORS.light,
    theme_color: THEME_COLORS.light,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
