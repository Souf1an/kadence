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
  const input = "input mt-1";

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
        <legend className="text-sm text-muted">{t("translationsHint")}</legend>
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
        className="btn btn-primary"
      >
        {pending ? t("saving") : category ? t("save") : t("addCategory")}
      </button>

      {state?.ok === false && <p className="text-danger">{tErr(state.error)}</p>}
      {state?.ok && <p className="text-success">{t("saved")}</p>}
    </form>
  );
}