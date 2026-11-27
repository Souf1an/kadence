"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ORG_NAME } from "@/lib/brand";
import { isValidPhone, isWhatsappEnabled, telHref, whatsappHref } from "@/lib/contact";

// Shows the contact phone number, its tel: link and (when NEXT_PUBLIC_CONTACT_WHATSAPP is exactly
// "true") a WhatsApp link, ONLY after a click. The number is read HERE (inlined into this client
// bundle at build time) and never passed as a prop, so neither the number nor the tel:/wa.me links
// are in the server-rendered HTML. This deters simple scrapers that read HTML; it does NOT make the
// number secret: anyone can read it in the JavaScript file or by clicking.
const PHONE = process.env.NEXT_PUBLIC_CONTACT_PHONE?.trim() ?? "";
const WHATSAPP = isWhatsappEnabled(process.env.NEXT_PUBLIC_CONTACT_WHATSAPP);

export function PhoneReveal() {
  const t = useTranslations("Landing");
  const [shown, setShown] = useState(false);
  if (!isValidPhone(PHONE)) return null;

  if (!shown) {
    return (
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShown(true)}>
        {t("showPhone")}
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <a className="link inline-flex min-h-11 items-center" href={telHref(PHONE)} dir="ltr">
        {PHONE}
      </a>
      {WHATSAPP && (
        <a className="btn btn-secondary btn-sm" href={whatsappHref(PHONE, t("whatsappText", { org: ORG_NAME }))} rel="noopener noreferrer" target="_blank">
          {t("whatsapp")}
        </a>
      )}
    </span>
  );
}
