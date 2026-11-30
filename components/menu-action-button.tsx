"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import type { MenuActionState } from "@/lib/menu-categories";

// One small menu button = one form (move a category or a dish, delete, availability). Through
// useActionState, so every refusal (NOT_ALLOWED, NOT_FOUND, RATE_LIMITED, DEMO_RESETTING, ...) shows
// next to its button instead of being silent. Same pattern as the dish-options buttons.
// The bound server action itself (not a client wrapper), so the form keeps React's server-action
// markup (the tests post it by action id and bound arguments). Extra arguments are ignored.
type Action = (prev: MenuActionState, formData: FormData) => Promise<MenuActionState>;

export function MenuActionButton({ action, label, disabled, className, children }: {
  action: Action;
  label?: string;
  disabled?: boolean;
  className: string;
  children: React.ReactNode;
}) {
  const tErr = useTranslations("Errors");
  const [state, formAction, pending] = useActionState<MenuActionState, FormData>(action, null);
  return (
    <form action={formAction} className="inline-flex flex-col items-start">
      <button aria-label={label} disabled={disabled || pending} className={className}>
        {children}
      </button>
      {state?.ok === false && <p role="alert" className="text-sm text-danger">{tErr(state.error)}</p>}
    </form>
  );
}
