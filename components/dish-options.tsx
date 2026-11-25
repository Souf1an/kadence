"use client";

// Owner editor for a dish's options: single-choice groups (for example the pasta type) and
// their choices. Every action is its OWN small form (no nested forms), with useActionState
// so error codes are shown translated next to the button that caused them.
import { useActionState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { routing } from "@/i18n/routing";
import { LOCALE_LABELS } from "@/lib/locale-labels";
import { formatPrice } from "@/lib/format";
import { priceToInput } from "@/lib/price";
import {
  addChoiceAction,
  addGroupAction,
  deleteChoiceAction,
  deleteGroupAction,
  moveChoiceAction,
  moveGroupAction,
  setChoiceAvailabilityAction,
  updateChoiceAction,
  updateGroupAction,
  type OptionState,
} from "@/lib/menu-options";
import { OutOfStockBadge, RecipeEditor, type RecipeCost, type RecipeIngredient, type RecipeLineView } from "@/components/recipe-editor";

export type EditorChoice = {
  id: string;
  name: string;
  priceDelta: number;
  isAvailable: boolean;
  translations: Record<string, string>;
  recipe: RecipeLineView[]; // extra ingredients for this choice (inventory step 3)
  short: string[]; // names of ingredients too low for one portion (base + this choice)
  recipeCost: RecipeCost; // cost of the extras, from current average costs (owner-only page)
};
export type EditorGroup = {
  id: string;
  name: string;
  required: boolean;
  translations: Record<string, string>;
  choices: EditorChoice[];
};

// Mirrors lib/menu-options-core.ts (the server enforces them).
const MAX_GROUPS = 3;
const MAX_CHOICES = 12;
const MAX_NAME = 60;

type Action = (prev: OptionState, formData: FormData) => Promise<OptionState>;

const input = "mt-1 w-full rounded-md border px-3 py-2";
const button = "rounded-md border px-3 py-1 text-sm disabled:opacity-30 focus-visible:outline-2";
const primary = "rounded-md bg-black px-4 py-2 text-sm text-white disabled:opacity-50 focus-visible:outline-2";

function Result({ state }: { state: OptionState }) {
  const tErr = useTranslations("Errors");
  const t = useTranslations("MenuOptions");
  if (state?.ok === false) return <p role="alert" className="text-sm text-red-600">{tErr(state.error)}</p>;
  if (state?.ok) return <p className="text-sm text-green-700">{t("saved")}</p>;
  return null;
}

// One button = one form. Shows its own error (for example LAST_CHOICE).
function ActionButton({ action, label, children, disabled }: { action: Action; label?: string; children: React.ReactNode; disabled?: boolean }) {
  const [state, formAction, pending] = useActionState<OptionState, FormData>(action, null);
  return (
    <form action={formAction} className="inline-flex flex-col items-start">
      <button aria-label={label} disabled={disabled || pending} className={button}>
        {children}
      </button>
      {state?.ok === false && <Result state={state} />}
    </form>
  );
}

function TranslationFields({ prefix, values }: { prefix: string; values?: Record<string, string> }) {
  const t = useTranslations("MenuOptions");
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs text-gray-500">{t("translationsHint")}</legend>
      {routing.locales.map((l) => (
        <label key={l} className="block text-sm">
          {t("translationName", { language: LOCALE_LABELS[l] })}
          <input
            name={`${prefix}tr_name_${l}`}
            lang={l}
            dir={l === "ar" ? "rtl" : "ltr"}
            maxLength={MAX_NAME}
            defaultValue={values?.[l] ?? ""}
            className={input}
          />
        </label>
      ))}
    </fieldset>
  );
}

function PriceDeltaField({ prefix = "", currency, value }: { prefix?: string; currency: string; value?: number }) {
  const t = useTranslations("MenuOptions");
  return (
    <label className="block text-sm">
      {t("priceDelta", { currency })}
      <input
        name={`${prefix}priceDelta`}
        inputMode="decimal"
        dir="ltr"
        placeholder="0"
        defaultValue={value ? priceToInput(value) : ""}
        className={input}
      />
    </label>
  );
}

function GroupForm({ slug, dishId, currency, group }: { slug: string; dishId: string; currency: string; group?: EditorGroup }) {
  const t = useTranslations("MenuOptions");
  const action = group ? updateGroupAction.bind(null, slug, group.id) : addGroupAction.bind(null, slug, dishId);
  const [state, formAction, pending] = useActionState<OptionState, FormData>(action, null);
  return (
    <form action={formAction} className="space-y-3">
      <label className="block text-sm">
        {t("groupName")}
        <input name="name" required maxLength={MAX_NAME} defaultValue={group?.name ?? ""} className={input} />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="required" defaultChecked={group?.required ?? true} />
        {t("requiredLabel")}
      </label>
      <TranslationFields prefix="" values={group?.translations} />
      {!group && (
        <fieldset className="space-y-2 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">{t("firstChoice")}</legend>
          <label className="block text-sm">
            {t("choiceName")}
            <input name="first_name" required maxLength={MAX_NAME} className={input} />
          </label>
          <PriceDeltaField prefix="first_" currency={currency} />
        </fieldset>
      )}
      <button disabled={pending} className={primary}>
        {pending ? t("saving") : group ? t("save") : t("addGroupSubmit")}
      </button>
      <Result state={state} />
    </form>
  );
}

function ChoiceForm({ slug, groupId, currency, choice }: { slug: string; groupId: string; currency: string; choice?: EditorChoice }) {
  const t = useTranslations("MenuOptions");
  const action = choice ? updateChoiceAction.bind(null, slug, choice.id) : addChoiceAction.bind(null, slug, groupId);
  const [state, formAction, pending] = useActionState<OptionState, FormData>(action, null);
  return (
    <form action={formAction} className="space-y-3">
      <label className="block text-sm">
        {t("choiceName")}
        <input name="name" required maxLength={MAX_NAME} defaultValue={choice?.name ?? ""} className={input} />
      </label>
      <PriceDeltaField currency={currency} value={choice?.priceDelta} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="isAvailable" defaultChecked={choice?.isAvailable ?? true} />
        {t("available")}
      </label>
      <TranslationFields prefix="" values={choice?.translations} />
      <button disabled={pending} className={primary}>
        {pending ? t("saving") : choice ? t("save") : t("addChoiceSubmit")}
      </button>
      <Result state={state} />
    </form>
  );
}

export function DishOptions({ slug, dishId, currency, groups, ingredients }: { slug: string; dishId: string; currency: string; groups: EditorGroup[]; ingredients: RecipeIngredient[] }) {
  const tRecipes = useTranslations("Recipes");
  const t = useTranslations("MenuOptions");
  const locale = useLocale();

  return (
    <section className="mt-6 border-t pt-4" aria-labelledby={`options-${dishId}`}>
      <h4 id={`options-${dishId}`} className="text-sm font-semibold">{t("heading")}</h4>
      <p className="mt-1 text-xs text-gray-500">{t("hint")}</p>
      <p className="mt-1 text-xs text-gray-500">{t("groupsUsed", { count: groups.length, max: MAX_GROUPS })}</p>
      {groups.length === 0 && <p className="mt-2 text-sm text-gray-500">{t("noGroups")}</p>}

      <ul className="mt-3 space-y-3">
        {groups.map((g, gi) => {
          const blocked = g.required && !g.choices.some((c) => c.isAvailable);
          return (
            <li key={g.id} className="rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {g.name}
                  <span className="ms-2 rounded bg-gray-100 px-2 py-0.5 text-xs">{g.required ? t("required") : t("optional")}</span>
                </p>
                <div className="flex flex-wrap items-start gap-2">
                  <ActionButton action={moveGroupAction.bind(null, slug, g.id, "up")} label={t("moveUp")} disabled={gi === 0}>↑</ActionButton>
                  <ActionButton action={moveGroupAction.bind(null, slug, g.id, "down")} label={t("moveDown")} disabled={gi === groups.length - 1}>↓</ActionButton>
                  <ActionButton action={deleteGroupAction.bind(null, slug, g.id)}>{t("deleteGroup")}</ActionButton>
                </div>
              </div>
              {blocked && <p role="status" className="mt-2 rounded-md bg-amber-50 p-2 text-xs text-amber-900">{t("blockedWarning")}</p>}

              <details className="mt-2">
                <summary className="cursor-pointer text-sm underline">{t("editGroup")}</summary>
                <div className="mt-3">
                  <GroupForm slug={slug} dishId={dishId} currency={currency} group={g} />
                </div>
              </details>

              <p className="mt-3 text-xs text-gray-500">{t("choicesUsed", { count: g.choices.length, max: MAX_CHOICES })}</p>
              <ul className="mt-2 space-y-2">
                {g.choices.map((c, ci) => (
                  <li key={c.id} className="rounded-md bg-gray-50 p-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm">
                        {c.name}
                        <span className="ms-2 text-gray-600" dir="ltr">
                          {c.priceDelta > 0 ? `+${formatPrice(c.priceDelta, currency, locale)}` : t("noExtra")}
                        </span>
                        {!c.isAvailable && <span className="ms-2 rounded bg-gray-200 px-2 py-0.5 text-xs">{t("soldOut")}</span>}
                        <OutOfStockBadge names={c.short} />
                      </p>
                      <div className="flex flex-wrap items-start gap-2">
                        <ActionButton action={setChoiceAvailabilityAction.bind(null, slug, c.id, !c.isAvailable)}>
                          {c.isAvailable ? t("markSoldOut") : t("markAvailable")}
                        </ActionButton>
                        <ActionButton action={moveChoiceAction.bind(null, slug, c.id, "up")} label={t("moveUp")} disabled={ci === 0}>↑</ActionButton>
                        <ActionButton action={moveChoiceAction.bind(null, slug, c.id, "down")} label={t("moveDown")} disabled={ci === g.choices.length - 1}>↓</ActionButton>
                        <ActionButton action={deleteChoiceAction.bind(null, slug, c.id)}>{t("deleteChoice")}</ActionButton>
                      </div>
                    </div>
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs underline">{t("editChoice")}</summary>
                      <div className="mt-2">
                        <ChoiceForm slug={slug} groupId={g.id} currency={currency} choice={c} />
                      </div>
                    </details>
                    <details className="mt-2">
                      <summary className="cursor-pointer text-xs underline">
                        {tRecipes("choiceHeading")} ({c.recipe.length})
                      </summary>
                      <div className="mt-2">
                        <RecipeEditor slug={slug} target={{ kind: "choice", id: c.id }} lines={c.recipe} ingredients={ingredients} cost={c.recipeCost} currency={currency} />
                      </div>
                    </details>
                  </li>
                ))}
              </ul>

              {g.choices.length < MAX_CHOICES && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-sm underline">{t("addChoice")}</summary>
                  <div className="mt-2">
                    <ChoiceForm slug={slug} groupId={g.id} currency={currency} />
                  </div>
                </details>
              )}
            </li>
          );
        })}
      </ul>

      {groups.length < MAX_GROUPS && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm underline">{t("addGroup")}</summary>
          <div className="mt-3">
            <GroupForm slug={slug} dishId={dishId} currency={currency} />
          </div>
        </details>
      )}
    </section>
  );
}
