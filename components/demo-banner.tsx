import { getTranslations } from "next-intl/server";

// Shown on the staff pages of a demo restaurant (Restaurant.isDemo): shared public accounts, data
// reset every day, some actions disabled. Renders nothing for normal restaurants.
export async function DemoBanner({ isDemo }: { isDemo: boolean }) {
  if (!isDemo) return null;
  const t = await getTranslations("Demo");
  return (
    <div role="note" className="alert alert-info mb-4 border-hairline text-sm text-ink">
      <p className="font-semibold">{t("bannerTitle")}</p>
      <p className="mt-1">{t("bannerBody")}</p>
    </div>
  );
}
