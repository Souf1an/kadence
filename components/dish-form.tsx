"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { routing } from "@/i18n/routing";
import { LOCALE_LABELS } from "@/lib/locale-labels";
import { priceToInput } from "@/lib/price";
import { saveDish, type DishState } from "@/lib/menu-items";

type Dish = {
  id: string;
  name: string;
  price: number;
  description: string | null;
  recipeNotes: string | null;
  categoryId: string;
  isAvailable: boolean;
  translations: Record<string, { name: string; description: string }>;
};

type Props = {
  slug: string;
  currency: string;
  categories: { id: string; name: string }[];
  defaultCategoryId: string;
  dish?: Dish;
};

export function DishForm({ slug, currency, categories, defaultCategoryId, dish }: Props) {
  const t = useTranslations("MenuEditor");
  const tErr = useTranslations("Errors");
  const [state, action, pending] = useActionState<DishState, FormData>(
    saveDish.bind(null, slug, dish?.id ?? null),
    null,
  );
  const input = "mt-1 w-full rounded-md border px-3 py-2";

  return (
    <form action={action} className="space-y-3">
      <label className="block text-sm">
        {t("dishName")}
        <input name="name" required maxLength={80} defaultValue={dish?.name ?? ""} className={input} />
      </label>

      <label className="block text-sm">
        {t("price", { currency })}
        <input
          name="price"
          required
          inputMode="decimal"
          dir="ltr"
          defaultValue={dish ? priceToInput(dish.price) : ""}
          className={input}
        />
      </label>

      <label className="block text-sm">
        {t("description")}
        <textarea
          name="description"
          rows={2}
          maxLength={500}
          defaultValue={dish?.description ?? ""}
          className={input}
        />
      </label>

      <label className="block text-sm">
        {t("category")}
        <select
          name="categoryId"
          defaultValue={dish?.categoryId ?? defaultCategoryId}
          className={input}
        >
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="isAvailable" defaultChecked={dish?.isAvailable ?? true} />
        {t("available")}
      </label>

      <label className="block text-sm">
        {t("recipeNotes")}
        <textarea
          name="recipeNotes"
          rows={5}
          maxLength={4000}
          defaultValue={dish?.recipeNotes ?? ""}
          className={`${input} bg-amber-50`}
        />
        <span className="mt-1 block text-xs text-gray-500">{t("recipeHint")}</span>
      </label>

      <fieldset className="space-y-4">
        <legend className="text-sm text-gray-500">{t("translationsHint")}</legend>
        {routing.locales.map((l) => (
          <div key={l} className="space-y-2">
            <label className="block text-sm">
              {t("translationName", { language: LOCALE_LABELS[l] })}
              <input
                name={`tr_name_${l}`}
                lang={l}
                dir={l === "ar" ? "rtl" : "ltr"}
                maxLength={80}
                defaultValue={dish?.translations[l]?.name ?? ""}
                className={input}
              />
            </label>
            <label className="block text-sm">
              {t("translationDescription", { language: LOCALE_LABELS[l] })}
              <textarea
                name={`tr_desc_${l}`}
                lang={l}
                dir={l === "ar" ? "rtl" : "ltr"}
                rows={2}
                maxLength={500}
                defaultValue={dish?.translations[l]?.description ?? ""}
                className={input}
              />
            </label>
          </div>
        ))}
      </fieldset>

      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-black px-4 py-2 text-white disabled:opacity-50"
      >
        {pending ? t("saving") : dish ? t("save") : t("addDishSubmit")}
      </button>

      {state?.ok === false && <p className="text-red-600">{tErr(state.error)}</p>}
      {state?.ok && <p className="text-green-700">{t("saved")}</p>}
    </form>
  );
}