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

// The WhatsApp mark (simple-icons, CC0), 24 px grid, currentColor.
function WhatsappGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
    </svg>
  );
}

export function ContactForm({ email }: { email: string | null }) {
  const t = useTranslations("Landing");
  const id = useId();
  const [ready, setReady] = useState(false);
  const [who, setWho] = useState("");
  const [message, setMessage] = useState("");
  const [missing, setMissing] = useState(false);
  const [copied, setCopied] = useState<"done" | "manual" | null>(null);
  const addressRef = useRef<HTMLAnchorElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  const [apple, setApple] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- enables Send once the submit handler exists
    setReady(true);
    // Copy shortcut shown when both copy routes fail: Cmd+C on Apple devices, else Ctrl+C. Read after hydration, so the
    // server HTML (and the first client render) say Ctrl+C and the button keeps one width.
    setApple(/mac|iphone|ipad|ipod/i.test((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || ""));
  }, []);

  const mode = WHATSAPP_ON ? "whatsapp" : email ? "email" : null;
  if (!mode) return null;

  const text = composeContactMessage(t, ORG_NAME, { who, message });
  // LTR isolate: the key name stays left-to-right inside Arabic text.
  const copyKey = `\u2066${apple ? "\u2318C" : "Ctrl+C"}\u2069`;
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
  // selected hidden field; "Copied" for 2 s, announced in a polite live region. If both fail, the address is selected in
  // the page and the button reads "Press Ctrl+C" (Cmd+C on Apple devices) in the same slot and for the same 2 s.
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
    if (!ok) {
      // Both routes refused (a page without clipboard permission): select the address in the page and say so.
      const a = addressRef.current;
      const sel = window.getSelection();
      if (a && sel) {
        const r = document.createRange();
        r.selectNodeContents(a);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    }
    setCopied(ok ? "done" : "manual");
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(null), 2000);
  };

  return (
    <>
      <form className="l-cform" onSubmit={send} noValidate aria-describedby={`${id}-note`}>
        {mode === "whatsapp" && (
          <p className="l-cform-intro" id={`${id}-note`}>
            <WhatsappGlyph size={20} />
            <span>{t("formIntroWhatsapp")}</span>
          </p>
        )}
        <p className="l-cform-hint">{t("formOptional")}</p>
        <div className="l-field">
          <label htmlFor={`${id}-who`}>{t("formWho")}</label>
          <input id={`${id}-who`} name="who" type="text" autoComplete="off" placeholder={t("formWhoExample")} maxLength={CONTACT_LIMITS.who} value={who} onChange={(e) => setWho(e.target.value)} />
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
          <button type="submit" className={`l-btn ${mode === "whatsapp" ? "l-btn-wa" : "l-btn-primary"}`} disabled={!ready}>
            {mode === "whatsapp" ? (
              <WhatsappGlyph size={22} />
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="M3 7l9 6 9-6" />
              </svg>
            )}
            {mode === "whatsapp" ? t("formSendWhatsapp") : t("formSendEmail")}
          </button>
        </div>
        {mode === "email" && (
          <p className="l-cform-note" id={`${id}-note`}>
            {t("formNoteEmail")}
          </p>
        )}
      </form>
      {email && mail && (
        <p className="l-email">
          {t("emailLead")}{" "}
          <a href={mail} dir="ltr" ref={addressRef}>
            {email}
          </a>
          <button type="button" className="l-copy" onClick={copy} aria-label={t("emailCopyLabel")} data-copied={copied === "done" ? "1" : copied === "manual" ? "m" : "0"}>
            {/* Both states are always in the layout (stacked in one grid cell), so the button never changes size. */}
            <span className="l-copy-ico" aria-hidden="true">
              <svg className="l-copy-i-copy" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path d="M5 15V6a2 2 0 0 1 2-2h9" />
              </svg>
              <svg className="l-copy-i-done" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" focusable="false">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            </span>
            <span className="l-copy-txt" aria-hidden="true">
              <span className="l-copy-t-copy">{t("emailCopy")}</span>
              <span className="l-copy-t-done">{t("emailCopied")}</span>
              <span className="l-copy-t-manual">{t("emailCopyManual", { key: copyKey })}</span>
            </span>
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {copied === "done" ? t("emailCopiedLive") : copied === "manual" ? t("emailCopyManualLive", { key: copyKey }) : ""}
          </span>
        </p>
      )}
    </>
  );
}
