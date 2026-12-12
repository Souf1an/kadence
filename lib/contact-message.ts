// The landing contact message (components/landing/contact-form.tsx), built in the browser from three optional
// fields: "Hello {org}," + a blank line + the intro (name and/or café, ICU select) + the message, or the default
// sentence when the message is empty. Pure: `t` is the Landing translator (useTranslations or createTranslator),
// so scripts/test-landing.ts checks the same code in every language.
export type ContactFields = { name: string; cafe: string; message: string };
type T = (key: "composeHello" | "composeIntro" | "composeDefault", values?: Record<string, string>) => string;

export const CONTACT_LIMITS = { name: 80, cafe: 120, message: 1000 } as const;

const clip = (s: string, n: number) => s.trim().replace(/\s+/g, " ").slice(0, n);

export function composeContactMessage(t: T, org: string, f: ContactFields): string {
  const name = clip(f.name, CONTACT_LIMITS.name);
  const cafe = clip(f.cafe, CONTACT_LIMITS.cafe);
  const intro = t("composeIntro", { hasName: name ? "yes" : "no", hasCafe: cafe ? "yes" : "no", name, cafe });
  const body = f.message.trim().slice(0, CONTACT_LIMITS.message) || t("composeDefault");
  return `${t("composeHello", { org })}\n\n${[intro, body].filter(Boolean).join(" ")}`;
}
