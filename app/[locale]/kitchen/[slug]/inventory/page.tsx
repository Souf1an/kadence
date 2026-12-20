import { Suspense } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { getStaffContext } from "@/lib/staff";
import { listInventory, type IngredientRow } from "@/lib/inventory-core";
import { formatQuantity, quantityToInput, UNITS_BY_KIND } from "@/lib/inventory-units";
import { formatDate, formatPrice, formatTime } from "@/lib/format";
import { getLocalOffsets } from "@/lib/local-time";
import { isolate } from "@/lib/bidi";
import { prisma } from "@/lib/prisma";
import { loadStockDetails } from "@/lib/stock-availability";
import { StockSheet } from "@/components/stock-sheet";
import { AddIngredientForm, ArchiveToggle, AutoHideToggle, EditIngredientForm, MovementForm } from "./inventory-forms";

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
  if (staff.status === "anonymous") redirect({ href: "/sign-in", locale: await getLocale() });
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

  // One ingredient: a compact row (name, low tag, on hand, alert level, meter) with two round buttons:
  // + opens the restock sheet, ... opens a sheet with everything else (waste, stocktake, edit, history,
  // archive). Both sheets are server-rendered into the page, closed (components/stock-sheet.tsx).
  const row = (i: IngredientRow) => {
    const unit = t(`units.${i.displayUnit}`);
    // Meter: on hand against twice the alert level (the alert level sits at the middle); no level, no meter.
    const fill = i.lowStockThreshold > 0 ? Math.max(0, Math.min(1, i.onHand / (2 * i.lowStockThreshold))) : null;
    return (
      <li key={i.id} className={i.low || i.onHand < 0 ? "stock-row stock-row-low" : "stock-row"} data-ingredient={i.id}>
        <div className="stock-row-main">
          <p className="stock-name">{i.name}</p>
          <p className="stock-line">
            {i.low && (
              <span className="stock-low-tag">
                <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true" focusable="false">
                  <path d="M12 3.5 21.5 20h-19z" fill="currentColor" />
                  <path d="M12 9.5v5" className="stock-tri-cut" strokeWidth={2} />
                  <circle cx="12" cy="17.3" r="1.1" className="stock-tri-dot" />
                </svg>
                {t("lowTag")}
              </span>
            )}
            <span className={i.onHand < 0 ? "stock-amount num text-danger" : "stock-amount num"} dir="ltr">{qty(i, i.onHand)}</span>
            {i.onHand < 0 && <span className="badge badge-danger">{t("negative")}</span>}
            {i.lowStockThreshold > 0 && <span className="stock-alert">{t("alertShort", { value: isolate(qty(i, i.lowStockThreshold)) })}</span>}
          </p>
          {fill !== null && (
            <span className="stock-meter" aria-hidden="true">
              <i style={{ inlineSize: `${fill * 100}%` }} />
            </span>
          )}
        </div>
        <div className="stock-row-actions">
          {!i.archived && (
            <StockSheet title={t("restockFor", { name: i.name })} label={t("restockLabel", { name: i.name })} buttonClass="btn btn-primary btn-round" icon={<Icon paths={PLUS} />}>
              <MovementForm slug={slug} ingredientId={i.id} kind="restock" unitLabel={unit} currency={currency} prominent />
            </StockSheet>
          )}
          <StockSheet title={i.name} label={t("moreFor", { name: i.name })} buttonClass="btn btn-round stock-more" icon={<MoreIcon />}>
            <p className="text-sm">
              {t("onHand")}: <span dir="ltr" className="num">{qty(i, i.onHand)}</span>
            </p>
            <p className="mt-1 text-xs text-muted">
              {i.avgCostPerDisplayUnit === null
                ? t("noCostYet")
                : t("avgCost", { price: isolate(formatPrice(i.avgCostPerDisplayUnit, currency, locale)), unit })}
            </p>
            {(i.usedInDishes > 0 || i.usedInChoices > 0) && (
              <p className="mt-1 text-xs text-muted">{t("usedIn", { dishes: i.usedInDishes, choices: i.usedInChoices })}</p>
            )}
            {i.lowStockThreshold > 0 && (
              <p className="mt-1 text-xs text-muted">
                {t("alertAt")}: <span dir="ltr">{qty(i, i.lowStockThreshold)}</span>
              </p>
            )}
            {!i.archived &&
              (["waste", "stocktake"] as const).map((kind) => (
                <details key={kind} className="sheet-section">
                  <summary className="text-sm font-semibold">{t(kind)}</summary>
                  <MovementForm slug={slug} ingredientId={i.id} kind={kind} unitLabel={unit} currency={currency} />
                </details>
              ))}
            <details className="sheet-section">
              <summary className="text-sm font-semibold">{t("edit")}</summary>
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
            <details className="sheet-section">
              <summary className="text-sm font-semibold">{t("history", { count: i.movementCount })}</summary>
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
            <div className="sheet-section">
              <ArchiveToggle slug={slug} ingredientId={i.id} archived={i.archived} />
            </div>
          </StockSheet>
        </div>
      </li>
    );
  };
  // Low first; the others (on hand order: as listed) behind "Show all".
  const others = active.filter((i) => !i.low);

  return (
    <>
      {/* Navigation, tools, sign-out and the demo notice: the staff shell (../layout.tsx). */}
      <div className="menu-head">
        <h1 className="text-3xl font-semibold">{t("heading")}</h1>
        <a href="#new-ingredient" className="btn btn-primary btn-round" aria-label={t("addLabel")} title={t("addLabel")}>
          <Icon paths={PLUS} />
        </a>
      </div>

      <section className="mt-4" aria-labelledby="stock-low-h">
        <h2 id="stock-low-h" className="stock-section-title">
          {t("lowHeading")} <span className="num text-muted">{low.length}</span>
        </h2>
        {low.length === 0 ? (
          <p className="mt-1 text-sm text-muted">{t("noLowShort")}</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-muted">{t("lowCount", { count: low.length })}</p>
            <ul className="stock-list">{low.map(row)}</ul>
          </>
        )}
      </section>

      {active.length === 0 && <p className="mt-4 text-muted">{t("empty")}</p>}
      {others.length > 0 && (
        <details className="stock-all">
          <summary className="btn btn-secondary stock-all-toggle">{t("showAll", { count: active.length })}</summary>
          <h2 className="stock-section-title mt-4">{t("allHeading")}</h2>
          <ul className="stock-list">{others.map(row)}</ul>
        </details>
      )}

      <section className="menu-cat" aria-labelledby="autohide-h">
        <h2 id="autohide-h" className="menu-cat-title">{t("autoHideHeading")}</h2>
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
              <li key={d.id} className="badge badge-soft">{d.name}</li>
            ))}
            {wouldBlock.map((d) => (
              <li key={d.id} className="badge badge-dashed">
                {t("unavailableDish", { name: d.name })}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id="new-ingredient" className="menu-cat" aria-labelledby="new-ingredient-h">
        <h2 id="new-ingredient-h" className="menu-cat-title">{t("addHeading")}</h2>
        <div className="mt-3">
          <AddIngredientForm slug={slug} />
        </div>
      </section>

      {archived.length > 0 && (
        <details className="stock-all mt-6">
          <summary className="btn btn-secondary stock-all-toggle">{t("archivedHeading", { count: archived.length })}</summary>
          <ul className="stock-list">{archived.map(row)}</ul>
        </details>
      )}
    </>
  );
}

const PLUS = ["M12 5v14", "M5 12h14"];


function Icon({ paths }: { paths: string[] }) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="5" cy="12" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="19" cy="12" r="2" />
    </svg>
  );
}
