"use client";

// Inline script that runs during HTML parsing (before first paint) on the SERVER-rendered page, without
// React's dev warning "Encountered a script tag while rendering React component" when React renders
// it on the client (client-side navigation, Strict Mode remount, HMR). Pattern from the Next.js guide
// "How to prevent flash before hydration" (section "Extracting a reusable component"):
// type text/javascript on the server (executes while parsing), text/plain on the client (inert);
// suppressHydrationWarning accepts the type mismatch. "use client" is required here because the
// helper is used from a Server Component layout: it must also render on the client.
export function InlineScript({ html }: { html: string }) {
  return (
    <script
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
