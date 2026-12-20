import { createNavigation } from "next-intl/navigation";
import { routing } from "./routing";

// The one way to write an internal link: write the path WITHOUT the language ("/kitchen/…") and these put the current one
// in front, so the address is final and the proxy has nothing to redirect. next/link and next/navigation's redirect do
// not (scripts/check-links.ts refuses them).
const navigation = createNavigation(routing);

export const { Link, usePathname, useRouter, getPathname } = navigation;
// Typed again so TypeScript knows it never returns. Server Components: redirect({ href, locale: await getLocale() }).
export const redirect: typeof navigation.redirect = navigation.redirect;
