"use client";

import { useId, useRef } from "react";
import { useTranslations } from "next-intl";

// A bottom sheet (stock on phones, warm slice 6): a round button that opens a native modal <dialog>.
// The sheet's content is rendered by the server like the rest of the page (forms, history), so it is
// in the page HTML even while the sheet is closed. Esc, the close button or a tap on the backdrop
// closes it; focus returns to the button (native dialog behaviour).
export function StockSheet({
  title,
  label,
  buttonClass,
  icon,
  children,
}: {
  title: string;
  label: string;
  buttonClass: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  const t = useTranslations("Inventory");
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  return (
    <>
      <button type="button" className={buttonClass} aria-label={label} title={label} aria-haspopup="dialog" onClick={() => {
          ref.current?.showModal();
          // Focus the first field (the restock quantity) rather than the close button; a sheet with no
          // field keeps the native choice.
          ref.current?.querySelector<HTMLElement>(".sheet-body input:not([type=hidden]), .sheet-body select, .sheet-body textarea")?.focus();
        }}>
        {icon}
      </button>
      <dialog
        ref={ref}
        className="sheet"
        aria-labelledby={id}
        onClick={(e) => {
          if (e.target === ref.current) ref.current?.close();
        }}
      >
        <span className="sheet-grab" aria-hidden="true" />
        <div className="sheet-head">
          <h2 id={id} className="sheet-title">{title}</h2>
          <button type="button" className="btn btn-round sheet-close" aria-label={t("close")} onClick={() => ref.current?.close()}>
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true" focusable="false">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="sheet-body">{children}</div>
      </dialog>
    </>
  );
}
