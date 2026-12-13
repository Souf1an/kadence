"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { ORG_NAME } from "@/lib/brand";
import { isValidPhone, isWhatsappEnabled, mailtoHref, whatsappHref } from "@/lib/contact";
import { composeContactMessage, CONTACT_LIMITS } from "@/lib/contact-message";

// Landing contact form (owner decision A, Dec 11; two fields as the approved mockup, Dec 13): "Your name and café"
// (optional) and "Your message" (required since Dec 13) fill a message that opens in WhatsApp ("Continue on WhatsApp",
// the primary button) or, when WhatsApp is off, in the e-mail app. An empty message shows an inline error (role alert,
// aria-invalid, focus in the field) and opens nothing. Nothing is sent to our server or stored: the form has no action
// and no method, and its button stays disabled until this script runs, so neither a click nor Enter can submit it to the
// page (fields would end up in the URL). The phone number is read here (inlined into this bundle) and the wa.me link is
// built on submit only, as in components/phone-reveal.tsx: neither is in the server-rendered HTML. The e-mail beside the
// form is a mailto link carrying the same message AND visible text with a Copy button (a machine without a mail app
// opens nothing from a mailto link): "Copied" for 2 s, announced in a polite live region.
const PHONE = process.env.NEXT_PUBLIC_CONTACT_PHONE?.trim() ?? "";
const WHATSAPP_ON = isWhatsappEnabled(process.env.NEXT_PUBLIC_CONTACT_WHATSAPP) && isValidPhone(PHONE);

export function ContactForm({ email }: { email: string | null }) {
  const t = useTranslations("Landing");
  const id = useId();
  const [ready, setReady] = useState(false);
  const [who, setWho] = useState("");
  const [message, setMessage] = useState("");
  const [missing, setMissing] = useState(false);
  const [copied, setCopied] = useState(false);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- enables Send once the submit handler exists
    setReady(true);
  }, []);

  const mode = WHATSAPP_ON ? "whatsapp" : email ? "email" : null;
  if (!mode) return null;

  const text = composeContactMessage(t, ORG_NAME, { who, message });
  const mail = email ? mailtoHref(email, t("mailSubject"), text) : null;

  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // The message is needed (owner, Dec 13): empty = an inline error, nothing opens.
    if (!message.trim()) {
      setMissing(true);
      messageRef.current?.focus();
      return;
    }
    if (mode === "whatsapp") window.open(whatsappHref(PHONE, text), "_blank", "noopener,noreferrer");
    else if (mail) window.location.href = mail;
  };

  // Copy the address (a machine without a mail app opens nothing from the mailto link). Clipboard API, else a
  // selected hidden field; "Copied" for 2 s, announced in a polite live region.
  const copy = async () => {
    if (!email) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(email);
      ok = true;
    } catch {
      const f = document.createElement("textarea");
      f.value = email;
      f.setAttribute("readonly", "");
      f.style.cssText = "position:fixed;top:0;opacity:0";
      document.body.appendChild(f);
      f.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      f.remove();
    }
    if (!ok) return;
    setCopied(true);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <>
      <form className="l-cform" onSubmit={send} noValidate aria-describedby={`${id}-note`}>
        <p className="l-cform-hint">{t("formOptional")}</p>
        <div className="l-field">
          <label htmlFor={`${id}-who`}>{t("formWho")}</label>
          <input id={`${id}-who`} name="who" type="text" autoComplete="off" maxLength={CONTACT_LIMITS.who} value={who} onChange={(e) => setWho(e.target.value)} />
        </div>
        <div className="l-field">
          <label htmlFor={`${id}-message`}>{t("formMessage")}</label>
          <textarea
            ref={messageRef}
            id={`${id}-message`}
            name="message"
            rows={4}
            required
            aria-required="true"
            aria-invalid={missing || undefined}
            aria-describedby={missing ? `${id}-error` : undefined}
            maxLength={CONTACT_LIMITS.message}
            placeholder={t("formMessageExample")}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              if (e.target.value.trim()) setMissing(false);
            }}
          />
          {missing && (
            <p className="l-field-error" id={`${id}-error`} role="alert">
              {t("formMessageRequired")}
            </p>
          )}
        </div>
        <div className="l-cform-actions">
          <button type="submit" className="l-btn l-btn-primary" disabled={!ready}>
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
          <button type="button" className="l-copy" onClick={copy} aria-label={`${t("emailCopyLabel")}`}>
            <span aria-hidden="true">{copied ? t("emailCopied") : t("emailCopy")}</span>
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {copied ? t("emailCopiedLive") : ""}
          </span>
        </p>
      )}
    </>
  );
}
