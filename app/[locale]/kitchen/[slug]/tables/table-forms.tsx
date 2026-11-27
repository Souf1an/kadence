"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import {
  addTableAction,
  addTablesAction,
  deleteTableAction,
  regenerateCodeAction,
  type TableState,
} from "@/lib/tables";

const input = "input mt-1 w-32";
const button = "btn btn-secondary btn-sm";
const submit = "btn btn-primary";

function Result({ state }: { state: TableState }) {
  const t = useTranslations("Tables");
  const tErr = useTranslations("Errors");
  if (state?.ok === false) return <p role="alert" className="text-sm text-danger">{tErr(state.error)}</p>;
  if (state?.ok) return <p className="text-sm text-success">{t("saved")}</p>;
  return null;
}

export function AddTableForm({ slug }: { slug: string }) {
  const t = useTranslations("Tables");
  const [state, action, pending] = useActionState<TableState, FormData>(
    addTableAction.bind(null, slug),
    null,
  );
  return (
    <form action={action} className="space-y-2">
      <label className="block text-sm">
        {t("numberLabel")}
        <input name="number" type="number" required min={1} max={999} dir="ltr" className={`${input} block`} />
      </label>
      <button type="submit" disabled={pending} className={submit}>
        {t("addOne")}
      </button>
      <Result state={state} />
    </form>
  );
}

export function AddTablesForm({ slug }: { slug: string }) {
  const t = useTranslations("Tables");
  const [state, action, pending] = useActionState<TableState, FormData>(
    addTablesAction.bind(null, slug),
    null,
  );
  return (
    <form action={action} className="space-y-2">
      <label className="block text-sm">
        {t("bulkCount")}
        <input name="count" type="number" required min={1} max={50} dir="ltr" className={`${input} block`} />
      </label>
      <button type="submit" disabled={pending} className={submit}>
        {t("bulkSubmit")}
      </button>
      <Result state={state} />
    </form>
  );
}

export function TableActions({ slug, tableId }: { slug: string; tableId: string }) {
  const t = useTranslations("Tables");
  const [confirming, setConfirming] = useState(false);
  const [regenState, regenerate, regenPending] = useActionState<TableState, FormData>(
    regenerateCodeAction.bind(null, slug, tableId),
    null,
  );
  const [deleteState, remove, deletePending] = useActionState<TableState, FormData>(
    deleteTableAction.bind(null, slug, tableId),
    null,
  );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {!confirming && (
          <button type="button" className={button} onClick={() => setConfirming(true)}>
            {t("regenerate")}
          </button>
        )}
        <form action={remove}>
          <button type="submit" disabled={deletePending} className={button}>
            {t("delete")}
          </button>
        </form>
      </div>

      {confirming && (
        <div className="alert alert-warning p-3 text-sm text-ink">
          <p>{t("regenerateWarn")}</p>
          <form
            action={(formData) => {
              regenerate(formData); // runs the server action; the result shows below
              setConfirming(false);
            }}
            className="mt-2"
          >
            <button type="submit" disabled={regenPending} className={button}>
              {t("regenerateConfirm")}
            </button>
          </form>
        </div>
      )}

      <Result state={regenState} />
      <Result state={deleteState} />
    </div>
  );
}

export function PrintButton() {
  const t = useTranslations("Tables");
  return (
    <button type="button" onClick={() => window.print()} className={submit}>
      {t("printNow")}
    </button>
  );
}
