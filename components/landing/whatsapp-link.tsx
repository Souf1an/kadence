"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ORG_NAME } from "@/lib/brand";
import { isValidPhone, isWhatsappEnabled, whatsappHref } from "@/lib/contact";

// "Message us on WhatsApp" (landing contact). Shown only when NEXT_PUBLIC_CONTACT_PHONE is valid and
// NEXT_PUBLIC_CONTACT_WHATSAPP is exactly "true". As components/phone-reveal.tsx: the number is read here (inlined
// into this client bundle) and the wa.me link is set only after mount, so neither is in the server-rendered HTML.
const PHONE = process.env.NEXT_PUBLIC_CONTACT_PHONE?.trim() ?? "";
const WHATSAPP_ON = isWhatsappEnabled(process.env.NEXT_PUBLIC_CONTACT_WHATSAPP) && isValidPhone(PHONE);

export function WhatsappLink({ className = "" }: { className?: string }) {
  const t = useTranslations("Landing");
  const [href, setHref] = useState<string | undefined>(undefined);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the link must not be in the server HTML
    setHref(whatsappHref(PHONE, t("whatsappText", { org: ORG_NAME })));
  }, [t]);
  if (!WHATSAPP_ON) return null;
  return (
    <a className={className} href={href} rel="noopener noreferrer" target="_blank">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M4 20l1.3-3.9A8 8 0 1 1 8 19z" />
      </svg>
      {t("whatsapp")}
    </a>
  );
}
