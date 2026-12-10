"use client";

import { useActionState, useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import {
  addIngredientAction,
  archiveIngredientAction,
  restockAction,
  stocktakeAction,
  unarchiveIngredientAction,
  updateIngredientAction,
  wasteAction,
} from "@/lib/inventory";
import type { InventoryState } from "@/lib/inventory-run";
import { setAutoHideOutOfStockAction, type RecipeState } from "@/lib/recipes";
import { Stamp } from "@/components/stamp";

const input = "input mt-1";
const small = "btn btn-secondary btn-sm";
const submit = "btn btn-primary btn-sm";
const UNIT_GROUPS = [
  ["MASS", ["G", "KG"]],
  ["VOLUME", ["ML", "L"]],
  ["COUNT", ["PC"]],
] as const;

function Result({ state }: { state: InventoryState }) {
  const t = useTranslations("Inventory");
  const tErr = useTranslations("Errors");
  if (state?.ok === false) return <p role="alert" className="text-sm text-danger">{tErr(state.error)}</p>;
  if (state?.ok) return <p className="text-sm text-success">{t("saved")}</p>;
  return null;
}

// 32 hex characters from the browser's CSPRNG (works on plain http too, unlike randomUUID).
function newKey() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Idempotency key per submission: created at submit time, reused if the same submission is
// sent again (double click, retry after a lost response), and replaced after a success.
function useIdempotentAction(action: (formData: FormData) => void, state: InventoryState) {
  const key = useRef<string | null>(null);
  useEffect(() => {
    if (state?.ok) key.current = null;
  }, [state]);
  return (formData: FormData) => {
    key.current ??= newKey();
    formData.set("idempotencyKey", key.current);
    action(formData);
  };
}

function UnitSelect({ name, value, units }: { name: string; value?: string; units: readonly string[] }) {
  const t = useTranslations("Inventory");
  return (
    <select name={name} defaultValue={value ?? units[0]} className={input} required>
      {UNIT_GROUPS.filter(([, us]) => us.some((u) => units.includes(u))).map(([kind, us]) => (
        <optgroup key={kind} label={t(`kinds.${kind}`)}>
          {us.filter((u) => units.includes(u)).map((u) => (
            <option key={u} value={u}>
              {t(`unitNames.${u}`)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

export function AddIngredientForm({ slug }: { slug: string }) {
  const t = useTranslations("Inventory");
  const [state, action, pending] = useActionState<InventoryState, FormData>(addIngredientAction.bind(null, slug), null);
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-3">
      <label className="block text-sm">
        {t("name")}
        <input name="name" required maxLength={80} className={input} />
      </label>
      <label className="block text-sm">
        {t("unit")}
        <UnitSelect name="displayUnit" units={["G", "KG", "ML", "L", "PC"]} />
      </label>
      <label className="block text-sm">
        {t("threshold")}
        <input name="lowStockThreshold" inputMode="decimal" dir="ltr" className={input} placeholder="0" />
      </label>
      <p className="text-xs text-muted sm:col-span-3">{t("thresholdHint")}</p>
      <div className="flex items-center gap-3 sm:col-span-3">
        <button type="submit" disabled={pending} className={submit}>
          {pending ? t("saving") : t("addSubmit")}
        </button>
        <Result state={state} />
      </div>
    </form>
  );
}

export function EditIngredientForm(props: {
  slug: string;
  ingredientId: string;
  name: string;
  displayUnit: string;
  units: readonly string[];
  threshold: string;
  kindLocked: boolean;
}) {
  const t = useTranslations("Inventory");
  const [state, action, pending] = useActionState<InventoryState, FormData>(
    updateIngredientAction.bind(null, props.slug, props.ingredientId),
    null,
  );
  return (
    <form action={action} className="mt-2 grid gap-2 sm:grid-cols-2">
      <label className="block text-sm sm:col-span-2">
        {t("name")}
        <input name="name" required maxLength={80} defaultValue={props.name} className={input} />
      </label>
      <label className="block text-sm">
        {t("unit")}
        <UnitSelect name="displayUnit" value={props.displayUnit} units={props.units} />
      </label>
      {props.kindLocked && <p className="text-xs text-muted sm:order-last sm:col-span-2">{t("kindLocked")}</p>}
      <label className="block text-sm">
        {t("threshold")}
        <input name="lowStockThreshold" inputMode="decimal" dir="ltr" defaultValue={props.threshold} className={input} placeholder="0" />
      </label>
      <div className="flex items-center gap-3 sm:col-span-2">
        <button type="submit" disabled={pending} className={small}>
          {pending ? t("saving") : t("save")}
        </button>
        <Result state={state} />
      </div>
    </form>
  );
}

const MOVEMENT_ACTIONS = { restock: restockAction, waste: wasteAction, stocktake: stocktakeAction } as const;

export function MovementForm(props: {
  slug: string;
  ingredientId: string;
  kind: "restock" | "waste" | "stocktake";
  unitLabel: string;
  currency: string;
  prominent?: boolean; // the restock sheet: one column, a full-width primary button with its stamp
}) {
  const t = useTranslations("Inventory");
  const [state, action, pending] = useActionState<InventoryState, FormData>(
    MOVEMENT_ACTIONS[props.kind].bind(null, props.slug, props.ingredientId),
    null,
  );
  const submitWithKey = useIdempotentAction(action, state);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={submitWithKey} className={props.prominent ? "mt-2 grid gap-3" : "mt-2 grid gap-2 sm:grid-cols-2"}>
      <label className="block text-sm">
        {props.kind === "stocktake" ? t("counted", { unit: props.unitLabel }) : t("quantity", { unit: props.unitLabel })}
        <input name={props.kind === "stocktake" ? "counted" : "quantity"} required inputMode="decimal" dir="ltr" className={input} />
      </label>
      {props.kind === "stocktake" && <p className="text-xs text-muted sm:col-span-2">{t("stocktakeHint")}</p>}
      {props.kind === "restock" && (
        <label className="block text-sm">
          {t("cost", { currency: props.currency })}
          <input name="cost" inputMode="decimal" dir="ltr" className={input} />
        </label>
      )}
      <label className="block text-sm sm:col-span-2">
        {t("note")}
        <input name="note" maxLength={200} className={input} />
      </label>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <button type="submit" disabled={pending} className={props.prominent ? "btn btn-primary w-full" : small}>
          {pending ? t("saving") : t(`submit.${props.kind}`)}
          {props.prominent && <Stamp paths={["M12 5v14", "M5 12h14"]} />}
        </button>
        <Result state={state} />
      </div>
    </form>
  );
}

export function ArchiveToggle({ slug, ingredientId, archived }: { slug: string; ingredientId: string; archived: boolean }) {
  const t = useTranslations("Inventory");
  const [state, action, pending] = useActionState<InventoryState, FormData>(
    (archived ? unarchiveIngredientAction : archiveIngredientAction).bind(null, slug, ingredientId),
    null,
  );
  return (
    <form action={action} className="flex items-center gap-2">
      <button type="submit" disabled={pending} className={small}>
        {archived ? t("unarchive") : t("archive")}
      </button>
      {state?.ok === false && <Result state={state} />}
    </form>
  );
}

// Owner setting: hide dishes and choices whose ingredients are short. Deduction happens either way.
export function AutoHideToggle({ slug, enabled }: { slug: string; enabled: boolean }) {
  const t = useTranslations("Inventory");
  const tErr = useTranslations("Errors");
  const [state, action, pending] = useActionState<RecipeState, FormData>(
    setAutoHideOutOfStockAction.bind(null, slug, !enabled),
    null,
  );
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <span className="text-sm font-medium" aria-live="polite">{enabled ? t("autoHideOn") : t("autoHideOff")}</span>
      <button type="submit" disabled={pending} className={small} aria-pressed={enabled}>
        {enabled ? t("autoHideTurnOff") : t("autoHideTurnOn")}
      </button>
      {state?.ok === false && <p role="alert" className="text-sm text-danger">{tErr(state.error)}</p>}
    </form>
  );
}
