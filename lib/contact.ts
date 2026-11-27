// Contact details for the landing page, from NEXT_PUBLIC_ environment variables (never committed).
// NEXT_PUBLIC_ values are inlined at BUILD time, so they must exist in Vercel before the build
// (DEPLOY.md). Each variable is referenced as a literal `process.env.NEXT_PUBLIC_...` so Next can
// inline it. An invalid or missing value means that item is NOT rendered (never a placeholder).
// Client-safe module (no server imports): components/phone-reveal.tsx uses the phone helpers.
//
// NEXT_PUBLIC_CONTACT_NAME is no longer read (step 17c): the site names only the organization
// (lib/brand.ts). NEXT_PUBLIC_PORTFOLIO_URL keeps its name but is shown as the "Website" link.

export type ContactInput = {
  email?: string;
  phone?: string;
  whatsapp?: string;
  websiteUrl?: string;
  repoUrl?: string;
  legalUrl?: string;
  privacyUrl?: string;
};

export type PublicContact = {
  email: string | null;
  hasPhone: boolean; // the number itself never goes through the server-rendered page
  websiteUrl: string | null;
  repoUrl: string | null;
  legalUrl: string | null;
  privacyUrl: string | null;
};

const clean = (v: string | undefined) => (typeof v === "string" ? v.trim() : "");

export function isValidEmail(v: string | undefined): boolean {
  const s = clean(v);
  return s.length <= 254 && /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(s);
}

export function isValidPhone(v: string | undefined): boolean {
  return /^\+?[0-9 ()-]{6,20}$/.test(clean(v));
}

export function isValidHttpsUrl(v: string | undefined): boolean {
  const s = clean(v);
  if (!s || s.length > 300) return false;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password && u.hostname.includes(".");
  } catch {
    return false;
  }
}

// WhatsApp is offered only when the flag is EXACTLY "true" (and the phone is valid).
export const isWhatsappEnabled = (v: string | undefined) => v === "true";

// Phone helpers (spaces and punctuation allowed in the variable; links use digits only).
export const phoneDigits = (phone: string) => phone.replace(/\D/g, "");
export const telHref = (phone: string) => `tel:${phone.trim().startsWith("+") ? "+" : ""}${phoneDigits(phone)}`;
export const whatsappHref = (phone: string, text: string) => `https://wa.me/${phoneDigits(phone)}?text=${encodeURIComponent(text)}`;
export const mailtoHref = (email: string, subject: string, body: string) =>
  `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

// Pure: validated view of the inputs (testable without a build).
export function parseContact(input: ContactInput): PublicContact {
  return {
    email: isValidEmail(input.email) ? clean(input.email) : null,
    hasPhone: isValidPhone(input.phone),
    websiteUrl: isValidHttpsUrl(input.websiteUrl) ? clean(input.websiteUrl) : null,
    repoUrl: isValidHttpsUrl(input.repoUrl) ? clean(input.repoUrl) : null,
    legalUrl: isValidHttpsUrl(input.legalUrl) ? clean(input.legalUrl) : null,
    privacyUrl: isValidHttpsUrl(input.privacyUrl) ? clean(input.privacyUrl) : null,
  };
}

export function getPublicContact(): PublicContact {
  return parseContact({
    email: process.env.NEXT_PUBLIC_CONTACT_EMAIL,
    phone: process.env.NEXT_PUBLIC_CONTACT_PHONE,
    websiteUrl: process.env.NEXT_PUBLIC_PORTFOLIO_URL,
    repoUrl: process.env.NEXT_PUBLIC_REPO_URL,
    legalUrl: process.env.NEXT_PUBLIC_LEGAL_URL,
    privacyUrl: process.env.NEXT_PUBLIC_PRIVACY_URL,
  });
}
