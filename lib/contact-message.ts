// The landing contact message (components/landing/contact-form.tsx), built in the browser from two optional
// fields (owner, Dec 13, as the approved mockup): "Your name and café" and "Your message". It reads
// "Hello {org}," + a blank line + the intro ("From {who}.", ICU select, empty without a name) + the message, or the
// default sentence when the message is empty. Pure: `t` is the Landing translator (useTranslations or
// createTranslator), so scripts/test-landing.ts checks the same code in every language.
export type ContactFields = { who: string; message: string };
type T = (key: "composeHello" | "composeIntro" | "composeDefault", values?: Record<string, string>) => string;

export const CONTACT_LIMITS = { who: 160, message: 1000 } as const;

const clip = (s: string, n: number) => s.trim().replace(/\s+/g, " ").slice(0, n);

export function composeContactMessage(t: T, org: string, f: ContactFields): string {
  const who = clip(f.who, CONTACT_LIMITS.who);
  const intro = t("composeIntro", { hasWho: who ? "yes" : "no", who });
  const body = f.message.trim().slice(0, CONTACT_LIMITS.message) || t("composeDefault");
  return `${t("composeHello", { org })}\n\n${[intro, body].filter(Boolean).join(" ")}`;
}
