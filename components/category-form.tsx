"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { routing } from "@/i18n/routing";
import { LOCALE_LABELS } from "@/lib/locale-labels";
import { saveCategory, type CategoryState } from "@/lib/menu-categories";

type Props = {
  slug: string;
  category?: { id: string; name: string; translations: Record<string, string> };
};

export function CategoryForm({ slug, category }: Props) {
  const t = useTranslations("MenuEditor");
  const tErr = useTranslations("Errors");
  const [state, action, pending] = useActionState<CategoryState, FormData>(
    saveCategory.bind(null, slug, category?.id ?? null),
    null,
  );
  const input = "mt-1 w-full rounded-md border px-3 py-2";

  return (
    <form action={action} className="space-y-3">
      <label className="block text-sm">
        {t("defaultName")}
        <input
          name="name"
          required
          maxLength={80}
          defaultValue={category?.name ?? ""}
          className={input}
        />
      </label>

      <fieldset className="space-y-2">
        <legend className="text-sm text-gray-500">{t("translationsHint")}</legend>
        {routing.locales.map((l) => (
          <label key={l} className="block text-sm">
            {LOCALE_LABELS[l]}
            <input
              name={`tr_${l}`}
              lang={l}
              dir={l === "ar" ? "rtl" : "ltr"}
              maxLength={80}
              defaultValue={category?.translations[l] ?? ""}
              className={input}
            />
          </label>
        ))}
      </fieldset>

      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-black px-4 py-2 text-white disabled:opacity-50"
      >
        {pending ? t("saving") : category ? t("save") : t("addCategory")}
      </button>

      {state?.ok === false && <p className="text-red-600">{tErr(state.error)}</p>}
      {state?.ok && <p className="text-green-700">{t("saved")}</p>}
    </form>
  );
}