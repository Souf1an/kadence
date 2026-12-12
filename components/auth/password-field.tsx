"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { AlertIcon } from "@/components/auth/auth-icons";

// One labelled field of the sign-in and invitation forms (auth slices 2-3). Visible label; an optional rule stated
// up front and an inline error, both tied to the input with aria-describedby; `toggle` adds Show/Hide for a password
// (aria-pressed, focus stays on the button). Inputs sit on the solid field colour, never on glass. While the form is
// sending, `busy` makes the input read-only, not disabled: a disabled input drops keyboard focus.
export function AuthField({
  id,
  label,
  type = "text",
  autoComplete,
  rule,
  error,
  toggle = false,
  ltr = false,
  busy = false,
  maxLength,
  inputMode,
}: {
  id: string;
  label: string;
  type?: "text" | "email" | "password";
  autoComplete: string;
  rule?: string;
  error?: string | null;
  toggle?: boolean;
  ltr?: boolean;
  busy?: boolean;
  maxLength?: number;
  inputMode?: "email" | "text";
}) {
  const t = useTranslations("Auth");
  const [shown, setShown] = useState(false);
  const describedBy = [rule && `${id}-rule`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="a-field" data-invalid={error ? "" : undefined}>
      <label htmlFor={id}>{label}</label>
      {rule && (
        <p className="a-rule" id={`${id}-rule`}>
          {rule}
        </p>
      )}
      <div className={toggle ? "a-control a-has-toggle" : "a-control"}>
        <input
          id={id}
          name={id}
          type={toggle && shown ? "text" : type}
          autoComplete={autoComplete}
          dir={ltr ? "ltr" : undefined}
          required
          readOnly={busy}
          maxLength={maxLength}
          inputMode={inputMode}
          spellCheck={false}
          autoCapitalize={type === "text" && !ltr ? undefined : "none"}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
        {toggle && (
          <button
            type="button"
            className="a-toggle"
            aria-controls={id}
            aria-pressed={shown}
            aria-label={shown ? t("hideLabel") : t("showLabel")}
            onClick={() => setShown((s) => !s)}
          >
            {shown ? t("hide") : t("show")}
          </button>
        )}
      </div>
      {error && (
        <p className="a-err" id={`${id}-error`}>
          <AlertIcon />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}
