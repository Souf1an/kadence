"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { ORG_NAME } from "@/lib/brand";
import { isValidPhone, isWhatsappEnabled, mailtoHref, whatsappHref } from "@/lib/contact";

// Landing contact form (owner decision A, Dec 11): three optional fields (name, café, message) fill a message that
// opens in WhatsApp (or, when WhatsApp is off, in the e-mail app). Nothing is sent to our server or stored:
// the form has no action and no method, and its button stays disabled until this script runs, so neither a click
// nor Enter can submit it to the page (fields would end up in the URL). The phone number is read here (inlined
// into this bundle) and the wa.me link is built on submit only, as in components/phone-reveal.tsx: neither is in
// the server-rendered HTML. The e-mail link beside the form carries the same message as it is typed.
const PHONE = process.env.NEXT_PUBLIC_CONTACT_PHONE?.trim() ?? "";
const WHATSAPP_ON = isWhatsappEnabled(process.env.NEXT_PUBLIC_CONTACT_WHATSAPP) && isValidPhone(PHONE);

const clip = (s: string, n: number) => s.trim().replace(/\s+/g, " ").slice(0, n);

export function ContactForm({ email }: { email: string | null }) {
  const t = useTranslations("Landing");
  const id = useId();
  const [ready, setReady] = useState(false);
  const [name, setName] = useState("");
  const [cafe, setCafe] = useState("");
  const [message, setMessage] = useState("");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- enables Send once the submit handler exists
    setReady(true);
  }, []);

  const mode = WHATSAPP_ON ? "whatsapp" : email ? "email" : null;
  if (!mode) return null;

  const n = clip(name, 80);
  const c = clip(cafe, 120);
  const intro = t("composeIntro", { hasName: n ? "yes" : "no", hasCafe: c ? "yes" : "no", name: n, cafe: c });
  const body = message.trim().slice(0, 1000) || t("composeDefault");
  const text = `${t("composeHello", { org: ORG_NAME })}\n\n${[intro, body].filter(Boolean).join(" ")}`;
  const mail = email ? mailtoHref(email, t("mailSubject"), text) : null;

  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (mode === "whatsapp") window.open(whatsappHref(PHONE, text), "_blank", "noopener,noreferrer");
    else if (mail) window.location.href = mail;
  };

  return (
    <>
      <form className="l-cform" onSubmit={send} noValidate aria-describedby={`${id}-note`}>
        <p className="l-cform-hint">{t("formOptional")}</p>
        <div className="l-cform-row">
          <div className="l-field">
            <label htmlFor={`${id}-name`}>{t("formName")}</label>
            <input id={`${id}-name`} name="name" type="text" autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="l-field">
            <label htmlFor={`${id}-cafe`}>{t("formCafe")}</label>
            <input id={`${id}-cafe`} name="cafe" type="text" autoComplete="organization" maxLength={120} value={cafe} onChange={(e) => setCafe(e.target.value)} />
          </div>
        </div>
        <div className="l-field">
          <label htmlFor={`${id}-message`}>{t("formMessage")}</label>
          <textarea id={`${id}-message`} name="message" rows={4} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
        </div>
        <div className="l-cform-actions">
          <button type="submit" className={`l-btn ${mode === "whatsapp" ? "l-btn-wa" : "l-btn-primary"}`} disabled={!ready}>
            {mode === "whatsapp" ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M4 20l1.3-3.9A8 8 0 1 1 8 19z" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="M3 7l9 6 9-6" />
              </svg>
            )}
            {mode === "whatsapp" ? t("formSendWhatsapp") : t("formSendEmail")}
          </button>
        </div>
        <p className="l-cform-note" id={`${id}-note`}>
          {mode === "whatsapp" ? t("formNoteWhatsapp") : t("formNoteEmail")}
        </p>
      </form>
      {email && mail && (
        <p className="l-email">
          {t("emailLead")}{" "}
          <a href={mail} dir="ltr">
            {email}
          </a>
        </p>
      )}
    </>
  );
}
