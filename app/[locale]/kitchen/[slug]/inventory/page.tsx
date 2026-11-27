import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { getStaffContext } from "@/lib/staff";
import { listInventory, type IngredientRow } from "@/lib/inventory-core";
import { formatQuantity, quantityToInput, UNITS_BY_KIND } from "@/lib/inventory-units";
import { formatDate, formatPrice, formatTime } from "@/lib/format";
import { getLocalOffsets } from "@/lib/local-time";
import { StaffTools } from "@/components/staff-tools";
import { isolate } from "@/lib/bidi";
import { prisma } from "@/lib/prisma";
import { loadStockDetails } from "@/lib/stock-availability";
import { AddIngredientForm, ArchiveToggle, AutoHideToggle, EditIngredientForm, MovementForm } from "./inventory-forms";
import { DemoBanner } from "@/components/demo-banner";

type Params = Promise<{ slug: string }>;

export default async function InventoryPage({ params }: { params: Params }) {
  const t = await getTranslations("Inventory");
  return (
    <main className="mx-auto max-w-3xl p-6">
      <Suspense fallback={<p className="text-muted">{t("loading")}</p>}>
        <Inventory params={params} />
      </Suspense>
    </main>
  );
}

async function Inventory({ params }: { params: Params }) {
  const { slug } = await params;
  const [t, locale] = await Promise.all([getTranslations("Inventory"), getLocale()]);

  const staff = await getStaffContext(slug);
  if (staff.status === "anonymous") redirect("/sign-in");
  if (staff.status === "forbidden" || staff.role !== "OWNER") notFound();

  const all = await listInventory(staff.restaurant.id);
  const active = all.filter((i) => !i.archived);
  const archived = all.filter((i) => i.archived);
  const low = active.filter((i) => i.low);
  // Movement times: offsets from the database (lib/local-time.ts), formatted by the shared helpers.
  const offsetOf = await getLocalOffsets(all.flatMap((i) => i.movements.map((m) => m.createdAt)));
  const currency = staff.restaurant.currency;

  // Auto-hide preview: what customers would currently not be able to order if the setting is on
  // (computed whatever the setting is). Dishes already switched off by hand are left out.
  const [stock, dishes, settings] = await Promise.all([
    loadStockDetails(staff.restaurant.id),
    prisma.menuItem.findMany({
      where: { restaurantId: staff.restaurant.id, isAvailable: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, optionGroups: { select: { required: true, choices: { select: { id: true, isAvailable: true } } } } },
    }),
    prisma.restaurant.findUniqueOrThrow({ where: { id: staff.restaurant.id }, select: { autoHideOutOfStock: true } }),
  ]);
  const wouldHide = dishes.filter((d) => (stock.dishShort[d.id] ?? []).length > 0);
  const wouldBlock = dishes.filter(
    (d) =>
      (stock.dishShort[d.id] ?? []).length === 0 &&
      d.optionGroups.some((g) => g.required && !g.choices.some((c) => c.isAvailable && (stock.choiceShort[c.id] ?? []).length === 0)) &&
      // only when stock is the reason (not the manual switches alone)
      d.optionGroups.every((g) => !g.required || g.choices.some((c) => c.isAvailable)),
  );

  const qty = (i: IngredientRow, v: number, signed = false) =>
    `${formatQuantity(v, i.displayUnit, locale, signed)} ${t(`units.${i.displayUnit}`)}`;

  const card = (i: IngredientRow) => (
    <li key={i.id} className="surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{i.name}</p>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className={i.onHand < 0 ? "font-semibold text-danger" : ""}>
            {t("onHand")}: <span dir="ltr">{qty(i, i.onHand)}</span>
          </span>
          {i.onHand < 0 && <span className="badge badge-danger">{t("negative")}</span>}
          {i.low && <span className="badge badge-warning">{t("low")}</span>}
        </div>
      </div>
      <p className="mt-1 text-xs text-muted">
        {i.avgCostPerDisplayUnit === null
          ? t("noCostYet")
          : t("avgCost", { price: isolate(formatPrice(i.avgCostPerDisplayUnit, currency, locale)), unit: t(`units.${i.displayUnit}`) })}
      </p>
      {(i.usedInDishes > 0 || i.usedInChoices > 0) && (
        <p className="mt-1 text-xs text-muted">{t("usedIn", { dishes: i.usedInDishes, choices: i.usedInChoices })}</p>
      )}
      {i.lowStockThreshold > 0 && (
        <p className="mt-1 text-xs text-muted">
          {t("alertAt")}: <span dir="ltr">{qty(i, i.lowStockThreshold)}</span>
        </p>
      )}

      {!i.archived && (
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {(["restock", "waste", "stocktake"] as const).map((kind) => (
            <details key={kind} className="disclosure rounded-md border px-3 open:pb-3 sm:open:col-span-3">
              <summary className="text-sm">{t(kind)}</summary>
              <MovementForm slug={slug} ingredientId={i.id} kind={kind} unitLabel={t(`units.${i.displayUnit}`)} currency={currency} />
            </details>
          ))}
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-start gap-2">
        <details className="rounded-md border px-3 open:pb-3">
          <summary className="cursor-pointer text-sm">{t("edit")}</summary>
          <EditIngredientForm
            slug={slug}
            ingredientId={i.id}
            name={i.name}
            displayUnit={i.displayUnit}
            // Once movements exist, only units of the same kind are offered (kind is locked).
            units={i.movementCount > 0 ? UNITS_BY_KIND[i.unitKind] : (["G", "KG", "ML", "L", "PC"] as const).slice()}
            threshold={i.lowStockThreshold > 0 ? quantityToInput(i.lowStockThreshold, i.displayUnit) : ""}
            kindLocked={i.movementCount > 0}
          />
        </details>
        <details className="rounded-md border px-3 open:pb-3">
          <summary className="cursor-pointer text-sm">{t("history", { count: i.movementCount })}</summary>
          {i.movements.length === 0 ? (
            <p className="mt-2 text-sm text-muted">{t("noMovements")}</p>
          ) : (
            <ul className="mt-2 space-y-1 text-sm">
              {i.movements.map((m) => (
                <li key={m.id} className="border-t pt-1">
                  <span className="flex flex-wrap items-baseline gap-x-3">
                    <span className="font-medium">{t(`types.${m.type}`)}</span>
                    <span dir="ltr" className={m.delta < 0 ? "text-danger" : "text-success"}>{qty(i, m.delta, true)}</span>
                    {m.costCentimes !== null && <span className="text-muted">{t("paid", { price: isolate(formatPrice(m.costCentimes, currency, locale)) })}</span>}
                    {(m.type === "WASTE" || m.type === "CONSUMPTION") && (
                      <span className="text-muted">
                        {m.valueCentimes === null ? t("valueUnknown") : t("value", { price: isolate(formatPrice(m.valueCentimes, currency, locale)) })}
                      </span>
                    )}
                  </span>
                  <span className="flex flex-wrap gap-x-3 text-xs text-muted">
                    <span>
                      {formatDate(m.createdAt, locale, offsetOf(m.createdAt))} {formatTime(m.createdAt, locale, offsetOf(m.createdAt))}
                    </span>
                    <span>{t("by", { name: isolate(m.createdBy) })}</span>
                    {m.note && <bdi dir="auto">{m.note}</bdi>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </details>
        <ArchiveToggle slug={slug} ingredientId={i.id} archived={i.archived} />
      </div>
    </li>
  );

  return (
    <>
      <DemoBanner isDemo={staff.restaurant.isDemo} />
      <header className="glass flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <h1 className="text-2xl font-bold">{t("title", { restaurant: isolate(staff.restaurant.name) })}</h1>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Link href={`/kitchen/${slug}`} className="link inline-flex min-h-11 items-center">
            {t("back")}
          </Link>
          <StaffTools />
        </div>
      </header>

      <section className={`mt-6 p-4 ${low.length > 0 ? "alert alert-warning text-ink" : "glass"}`}>
        <h2 className="font-semibold">{t("lowHeading")}</h2>
        {low.length === 0 ? (
          <p className="mt-1 text-sm text-muted">{t("lowNone")}</p>
        ) : (
          <>
            <p className="mt-1 text-sm">{t("lowCount", { count: low.length })}</p>
            <ul className="mt-2 flex flex-wrap gap-2 text-sm">
              {low.map((i) => (
                <li key={i.id} className="badge badge-warning text-sm">
                  {i.name}: <span dir="ltr">{qty(i, i.onHand)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="glass mt-6 p-4">
        <h2 className="font-semibold">{t("autoHideHeading")}</h2>
        <p className="mt-1 text-sm text-muted">{t("autoHideHint")}</p>
        <div className="mt-3">
          <AutoHideToggle slug={slug} enabled={settings.autoHideOutOfStock} />
        </div>
        <h3 className="mt-4 text-sm font-semibold">
          {settings.autoHideOutOfStock ? t("hiddenNow") : t("wouldHide")}
        </h3>
        {wouldHide.length === 0 && wouldBlock.length === 0 ? (
          <p className="mt-1 text-sm text-muted">{t("nothingHidden")}</p>
        ) : (
          <ul className="mt-2 flex flex-wrap gap-2 text-sm">
            {wouldHide.map((d) => (
              <li key={d.id} className="badge text-sm">{d.name}</li>
            ))}
            {wouldBlock.map((d) => (
              <li key={d.id} className="badge border-dashed text-sm">
                {t("unavailableDish", { name: d.name })}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-6">
        {active.length === 0 && <p className="text-muted">{t("empty")}</p>}
        <ul className="space-y-3">{active.map(card)}</ul>
      </section>

      <section className="glass mt-8 p-4">
        <h2 className="font-semibold">{t("addHeading")}</h2>
        <div className="mt-3">
          <AddIngredientForm slug={slug} />
        </div>
      </section>

      {archived.length > 0 && (
        <details className="disclosure mt-8">
          <summary>{t("archivedHeading", { count: archived.length })}</summary>
          <ul className="mt-3 space-y-3">{archived.map(card)}</ul>
        </details>
      )}
    </>
  );
}
