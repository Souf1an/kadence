"use client";

import { useEffect, useId, useRef } from "react";

// A confirmation pop-up for a destructive action (Team page: Remove a member, Cancel an invitation).
// The native modal <dialog> (the project's `.dialog` look): the browser keeps keyboard focus inside while
// it is open, makes the page behind inert, closes it on Esc and puts focus back on the button that opened
// it. Focus starts on Cancel. A click on the backdrop closes it too. While the action runs the red button
// is disabled and says so, and the dialog cannot be closed (the action is already on its way). A server
// refusal is shown inside the dialog. The <form> is always in the page HTML (a closed dialog keeps its
// content), so the action stays a plain server-rendered form. No animation.
export type ConfirmDialogProps = {
  openLabel: string; // the button on the page
  title: string;
  message: string;
  cancelLabel: string;
  confirmLabel: string;
  workingLabel: string;
  action: (formData: FormData) => void; // from useActionState
  pending: boolean;
  error: string | null;
  done: boolean; // the action succeeded: close
};

export function ConfirmDialog(p: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    if (p.done) dialog.current?.close();
  }, [p.done]);

  return (
    <>
      <button
        ref={opener}
        type="button"
        aria-haspopup="dialog"
        className="btn btn-danger btn-sm btn-remove"
        onClick={() => {
          dialog.current?.showModal();
          cancel.current?.focus();
        }}
      >
        {p.openLabel}
      </button>
      <dialog
        ref={dialog}
        className="dialog confirm-dialog"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        // Esc while the action runs: stay open (it is already on its way).
        onCancel={(e) => {
          if (p.pending) e.preventDefault();
        }}
        // Backdrop: a click whose target is the dialog itself (the content sits in .confirm-body).
        onClick={(e) => {
          if (e.target === e.currentTarget && !p.pending) dialog.current?.close();
        }}
        // Focus goes back to the opening button (the native behaviour, kept explicit).
        onClose={() => opener.current?.focus()}
      >
        <form action={p.action} className="confirm-body">
          <h2 id={titleId} className="confirm-title">{p.title}</h2>
          <p id={messageId} className="confirm-message">{p.message}</p>
          {p.error && <p role="alert" className="confirm-error">{p.error}</p>}
          <div className="confirm-actions">
            <button ref={cancel} type="button" disabled={p.pending} className="btn btn-secondary btn-sm" onClick={() => dialog.current?.close()}>
              {p.cancelLabel}
            </button>
            <button type="submit" disabled={p.pending} aria-busy={p.pending} className="btn btn-sm btn-danger-solid">
              {p.pending ? p.workingLabel : p.confirmLabel}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
