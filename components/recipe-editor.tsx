"use client";

// Owner editor for a recipe: a dish's base recipe ("Recipe (stock)") or an option choice's extra
// ingredients. Every action is its OWN small form (no nested forms) with useActionState, so
// translated error codes show next to the control that caused them. Owner-only page, so
// ingredient names and quantities are fine here (never on public pages).
import { useActionState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { formatQuantity, quantityToInput, type DisplayUnit } from "@/lib/inventory-units";
import { formatPrice, formatShare } from "@/lib/format";
import {
  addChoiceRecipeLineAction,
  addDishRecipeLineAction,
  removeChoiceRecipeLineAction,
  removeDishRecipeLineAction,
  updateChoiceRecipeLineAction,
  updateDishRecipeLineAction,
  type RecipeState,
} from "@/lib/recipes";

export type RecipeIngredient = { id: string; name: string; displayUnit: DisplayUnit };
export type RecipeLineView = { id: string; ingredientId: string; name: string; displayUnit: DisplayUnit; quantity: number };
type Target = { kind: "dish" | "choice"; id: string };
// Computed on the server (owner-only page) from the CURRENT recipe and average costs.
export type RecipeCost =
  | { kind: "empty" }
  | { kind: "unknown"; names: string[] } // ingredients without a cost yet
  | { kind: "known"; costCentimes: number; priceCentimes?: number }; // price only for a dish

// Mirrors lib/recipes-core.ts (the server enforces them).
const MAX_LINES = { dish: 30, choice: 10 } as const;

const input = "w-28 rounded-md border px-2 py-1 text-sm";
const button = "rounded-md border px-2 py-1 text-xs disabled:opacity-30 focus-visible:outline-2";

function ErrorText({ state }: { state: RecipeState }) {
  const tErr = useTranslations("Errors");
  if (state?.ok !== false) return null;
  return <p role="alert" className="text-xs text-red-600">{tErr(state.error)}</p>;
}

function QuantityForm({ slug, kind, line }: { slug: string; kind: Target["kind"]; line: RecipeLineView }) {
  const t = useTranslations("Recipes");
  const tInv = useTranslations("Inventory");
  const action = (kind === "dish" ? updateDishRecipeLineAction : updateChoiceRecipeLineAction).bind(null, slug, line.id);
  const [state, formAction, pending] = useActionState<RecipeState, FormData>(action, null);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor={`q-${line.id}`}>{t("quantity", { unit: tInv(`units.${line.displayUnit}`) })}</label>
      <input
        id={`q-${line.id}`}
        name="quantity"
        required
        inputMode="decimal"
        dir="ltr"
        defaultValue={quantityToInput(line.quantity, line.displayUnit)}
        className={input}
      />
      <span className="text-xs text-gray-600">{tInv(`units.${line.displayUnit}`)}</span>
      <button disabled={pending} className={button}>{t("save")}</button>
      <ErrorText state={state} />
    </form>
  );
}

function RemoveForm({ slug, kind, line }: { slug: string; kind: Target["kind"]; line: RecipeLineView }) {
  const t = useTranslations("Recipes");
  const action = (kind === "dish" ? removeDishRecipeLineAction : removeChoiceRecipeLineAction).bind(null, slug, line.id);
  const [state, formAction, pending] = useActionState<RecipeState, FormData>(action, null);
  return (
    <form action={formAction}>
      <button disabled={pending} className={button} aria-label={t("removeLine", { name: line.name })}>{t("remove")}</button>
      <ErrorText state={state} />
    </form>
  );
}

function AddForm({ slug, target, ingredients }: { slug: string; target: Target; ingredients: RecipeIngredient[] }) {
  const t = useTranslations("Recipes");
  const tInv = useTranslations("Inventory");
  const action = (target.kind === "dish" ? addDishRecipeLineAction : addChoiceRecipeLineAction).bind(null, slug, target.id);
  const [state, formAction, pending] = useActionState<RecipeState, FormData>(action, null);
  if (ingredients.length === 0) return <p className="text-xs text-gray-500">{t("noIngredients")}</p>;
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2">
      <label className="block text-xs">
        {t("ingredient")}
        <select name="ingredientId" required className="mt-1 block rounded-md border px-2 py-1 text-sm">
          {ingredients.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name} ({tInv(`units.${i.displayUnit}`)})
            </option>
          ))}
        </select>
      </label>
      <label className="block text-xs">
        {t("perPortion")}
        <input name="quantity" required inputMode="decimal" dir="ltr" className={`mt-1 block ${input}`} />
      </label>
      <button disabled={pending} className={button}>{pending ? t("saving") : t("add")}</button>
      <ErrorText state={state} />
    </form>
  );
}

// The out-of-stock badge (naming the short ingredients) is shown on the dish or choice row.
export function OutOfStockBadge({ names }: { names: string[] }) {
  const t = useTranslations("Recipes");
  if (names.length === 0) return null;
  return (
    <span role="status" className="ms-2 inline-block rounded bg-red-100 px-2 py-0.5 text-xs text-red-800">
      {t("outOfStock", { names: names.join(", ") })}
    </span>
  );
}

export function RecipeEditor({
  slug,
  target,
  lines,
  ingredients,
  cost,
  currency,
}: {
  slug: string;
  target: Target;
  lines: RecipeLineView[];
  ingredients: RecipeIngredient[]; // ACTIVE ingredients of this restaurant
  cost: RecipeCost;
  currency: string;
}) {
  const t = useTranslations("Recipes");
  const tInv = useTranslations("Inventory");
  const locale = useLocale();
  const used = new Set(lines.map((l) => l.ingredientId));
  const max = MAX_LINES[target.kind];

  return (
    <div className="space-y-2">
      <p className="text-xs text-gray-500">{target.kind === "dish" ? t("dishHint") : t("choiceHint")}</p>
      <CostLine kind={target.kind} cost={cost} currency={currency} locale={locale} />
      {lines.length === 0 && <p className="text-xs text-gray-500">{t("empty")}</p>}
      <ul className="space-y-2">
        {lines.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-gray-50 p-2">
            <span className="text-sm">
              {l.name}: <span dir="ltr">{formatQuantity(l.quantity, l.displayUnit, locale)} {tInv(`units.${l.displayUnit}`)}</span>
            </span>
            <div className="flex flex-wrap items-start gap-2">
              <QuantityForm slug={slug} kind={target.kind} line={l} />
              <RemoveForm slug={slug} kind={target.kind} line={l} />
            </div>
          </li>
        ))}
      </ul>
      <p className="text-xs text-gray-500">{t("linesUsed", { count: lines.length, max })}</p>
      {lines.length < max && <AddForm slug={slug} target={target} ingredients={ingredients.filter((i) => !used.has(i.id))} />}
    </div>
  );
}

function CostLine({ kind, cost, currency, locale }: { kind: Target["kind"]; cost: RecipeCost; currency: string; locale: string }) {
  const t = useTranslations("Recipes");
  if (cost.kind === "empty") return null;
  if (cost.kind === "unknown") {
    return <p className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">{t("costUnknown", { names: cost.names.join(", ") })}</p>;
  }
  const money = (c: number) => formatPrice(c, currency, locale);
  if (kind === "choice" || cost.priceCentimes === undefined) {
    return <p className="text-xs text-gray-700">{t("extraCost", { cost: money(cost.costCentimes) })}</p>;
  }
  const margin = cost.priceCentimes - cost.costCentimes;
  return (
    <p className="text-xs text-gray-700">
      {t("costPerPortion", { cost: money(cost.costCentimes) })} ·{" "}
      {t("marginVsPrice", { price: money(cost.priceCentimes), margin: money(margin) })}{" "}
      {cost.priceCentimes > 0 && <span dir="ltr">({formatShare(margin / cost.priceCentimes, locale)})</span>}
    </p>
  );
}
