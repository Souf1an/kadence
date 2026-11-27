import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { getStaffContext } from "@/lib/staff";
import { statsAccess } from "@/lib/stats-access";
import { getLocalToday, getStatsDashboard, type Totals } from "@/lib/stats-core";
import { addDays, parseRange, RANGE_KEYS, resolveRange } from "@/lib/stats-range";
import { formatChange, formatLocalDay, formatNumber, formatPrice, formatShare } from "@/lib/format";
import { StaffTools } from "@/components/staff-tools";
import { isolate } from "@/lib/bidi";
import { formatQuantity, isDisplayUnit } from "@/lib/inventory-units";
import { BarChart } from "./charts";
import { DemoBanner } from "@/components/demo-banner";

type Params = Promise<{ slug: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function StatsPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const t = await getTranslations("Stats");
  return (
    <main className="mx-auto max-w-4xl p-6">
      <Suspense fallback={<p className="text-muted">{t("loading")}</p>}>
        <Stats params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Stats({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { slug } = await params;
  const [t, tc, tInv, locale] = await Promise.all([getTranslations("Stats"), getTranslations("Costs"), getTranslations("Inventory"), getLocale()]);

  const staff = await getStaffContext(slug);
  const access = statsAccess(staff);
  if (access === "sign-in") redirect("/sign-in");
  if (access !== "ok" || staff.status !== "ok") notFound();

  // searchParams is runtime data: awaited here, inside Suspense.
  const { range: rangeParam } = await searchParams;
  const key = parseRange(rangeParam);
  // "Today" comes from the database clock and time-zone rules, never from Node's Intl.
  const range = resolveRange(key, await getLocalToday());
  const data = await getStatsDashboard(staff.restaurant.id, range);

  const currency = staff.restaurant.currency;
  const money = (centimes: number) => formatPrice(centimes, currency, locale);
  const num = (n: number) => formatNumber(n, locale);
  const { current, previous, inProgress } = data.kpis;
  const lastDay = addDays(range.current.end, -1);
  const periodText =
    range.current.days === 1
      ? formatLocalDay(range.current.start, locale)
      : t("periodRange", { start: isolate(formatLocalDay(range.current.start, locale)), end: isolate(formatLocalDay(lastDay, locale)) });
  const hasSales = current.orders > 0;

  const kpiCards: { label: string; value: string; field: keyof Totals; empty?: boolean }[] = [
    { label: t("kpi.sales"), value: money(current.sales), field: "sales" },
    { label: t("kpi.orders"), value: num(current.orders), field: "orders" },
    { label: t("kpi.averageOrder"), value: hasSales ? money(current.averageOrder) : "—", field: "averageOrder", empty: !hasSales },
    { label: t("kpi.itemsSold"), value: num(current.items), field: "items" },
  ];

  // Costs and margin (owner-only page). Margin figures are only shown with their coverage, and as
  // a dash when no order of the period has complete costs (never an invented cost).
  const costs = data.costs;
  const cc = costs.current;
  const cp = costs.previous;
  const hasCost = cc.completeOrders > 0;
  const share = (r: number | null) => (r === null ? "—" : formatShare(r, locale));
  const coverageLine = tc("coverageLine", { coverage: share(cc.coverage) });
  const notComplete = cc.incompleteOrders + cc.untrackedOrders;

  const bestDay = data.byDay.reduce((best, d) => (d.sales > best.sales ? d : best), data.byDay[0]);
  const busiest = data.byHour.reduce((best, h) => (h.orders > best.orders ? h : best), data.byHour[0]);
  const totalOrders = data.byHour.reduce((sum, h) => sum + h.orders, 0);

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
      <p className="mt-2 text-sm text-muted">{t("salesNote")}</p>

      {/* Range picker: plain GET links */}
      <nav aria-label={t("rangeLabel")} className="mt-6 flex flex-wrap gap-2 text-sm">
        {RANGE_KEYS.map((k) => (
          <Link
            key={k}
            href={`/kitchen/${slug}/stats?range=${k}`}
            aria-current={k === key ? "page" : undefined}
            className={`btn btn-sm ${k === key ? "btn-selected" : "btn-secondary"}`}
          >
            {t(`ranges.${k}`)}
          </Link>
        ))}
      </nav>
      <p className="mt-3 text-sm text-muted">{periodText}</p>

      {/* KPIs */}
      <section className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpiCards.map((card) => (
          <div key={card.field} className="surface p-4">
            <p className="text-sm text-muted">{card.label}</p>
            <p className="mt-1 text-2xl font-semibold">{card.value}</p>
            <p className="mt-1 text-xs text-muted">
              <span dir="ltr" className="font-medium">
                {card.empty ? "—" : formatChange(current[card.field], previous[card.field], locale)}
              </span>{" "}
              {t("vsPrevious")}
            </p>
          </div>
        ))}
      </section>
      <section className="surface mt-3 border-dashed p-4">
        <p className="text-sm text-muted">{t("inProgress")}</p>
        <p className="mt-1 font-semibold">
          {t("inProgressValue", { count: inProgress.orders, value: isolate(money(inProgress.value)) })}
        </p>
        <p className="mt-1 text-xs text-muted">{t("inProgressNote")}</p>
      </section>

      {!hasSales ? (
        <p className="surface mt-8 p-6 text-center text-muted">{t("empty")}</p>
      ) : (
        <>
          <section className="mt-8 grid gap-6">
            {range.current.days === 1 ? (
              <p className="text-sm text-muted">{t("oneDay")}</p>
            ) : (
              <BarChart
                title={t("salesPerDay")}
                summary={t("salesPerDaySummary", {
                  start: formatLocalDay(range.current.start, locale),
                  end: formatLocalDay(lastDay, locale),
                  total: money(current.sales),
                  day: formatLocalDay(bestDay.day, locale),
                  best: money(bestDay.sales),
                })}
                bars={data.byDay.map((d) => ({
                  label: formatLocalDay(d.day, locale, "short"),
                  value: d.sales,
                  display: money(d.sales),
                }))}
                maxDisplay={money(bestDay.sales)}
                labelHeader={t("day")}
                valueHeader={t("sales")}
              />
            )}
            <BarChart
              title={t("ordersByHour")}
              summary={t("ordersByHourSummary", { total: num(totalOrders), hour: num(busiest.hour) })}
              bars={data.byHour.map((h) => ({
                label: num(h.hour),
                value: h.orders,
                display: num(h.orders),
              }))}
              maxDisplay={num(busiest.orders)}
              labelHeader={t("hour")}
              valueHeader={t("orders")}
              maxLabels={12}
            />
          </section>

          <section className="mt-8 grid gap-6 lg:grid-cols-2">
            <div className="surface p-4">
              <h2 className="font-semibold">{t("topDishes")}</h2>
              <table className="mt-3 w-full text-sm">
                <thead className="text-muted">
                  <tr>
                    <th scope="col" className="py-1 text-start font-normal">{t("dish")}</th>
                    <th scope="col" className="py-1 text-end font-normal">{t("quantity")}</th>
                    <th scope="col" className="py-1 text-end font-normal">{t("sales")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topDishes.map((d, i) => (
                    <tr key={`${d.name}-${i}`} className="border-t">
                      <td className="py-1.5">
                        {d.name}
                        {d.removed && <span className="ms-1 text-xs text-muted">({t("removed")})</span>}
                      </td>
                      <td className="py-1.5 text-end">{num(d.quantity)}</td>
                      <td className="py-1.5 text-end">{money(d.sales)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="surface p-4">
              <h2 className="font-semibold">{t("byCategory")}</h2>
              <table className="mt-3 w-full text-sm">
                <thead className="text-muted">
                  <tr>
                    <th scope="col" className="py-1 text-start font-normal">{t("category")}</th>
                    <th scope="col" className="py-1 text-end font-normal">{t("sales")}</th>
                    <th scope="col" className="py-1 text-end font-normal">{t("share")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byCategory.map((c, i) => (
                    <tr key={`${c.name ?? "unknown"}-${i}`} className="border-t">
                      <td className="py-1.5">{c.unknown ? t("unknownCategory") : c.name}</td>
                      <td className="py-1.5 text-end">{money(c.sales)}</td>
                      <td className="py-1.5 text-end">
                        <span dir="ltr">{formatShare(c.share, locale)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="surface p-4">
              <h2 className="font-semibold">{t("byTable")}</h2>
              <table className="mt-3 w-full text-sm">
                <thead className="text-muted">
                  <tr>
                    <th scope="col" className="py-1 text-start font-normal">{t("table")}</th>
                    <th scope="col" className="py-1 text-end font-normal">{t("orders")}</th>
                    <th scope="col" className="py-1 text-end font-normal">{t("sales")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byTable.map((row) => (
                    <tr key={row.number} className="border-t">
                      <td className="py-1.5">{t("tableLabel", { number: row.number })}</td>
                      <td className="py-1.5 text-end">{num(row.orders)}</td>
                      <td className="py-1.5 text-end">{money(row.sales)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      <section className="glass mt-8 p-4 sm:p-6" aria-labelledby="costs-heading">
        <h2 id="costs-heading" className="font-semibold">{tc("heading")}</h2>
        <p className="mt-1 text-sm text-muted">{tc("explain")}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="surface p-3">
            <p className="text-sm text-muted">{tc("costOfGoods")}</p>
            <p className="mt-1 text-xl font-semibold">{hasCost ? money(cc.costOfGoods) : "—"}</p>
            <p className="mt-1 text-xs text-muted">{coverageLine}</p>
            <p className="mt-1 text-xs text-muted">
              <span dir="ltr" className="font-medium">{hasCost && cp.completeOrders > 0 ? formatChange(cc.costOfGoods, cp.costOfGoods, locale) : "—"}</span>{" "}
              {t("vsPrevious")}
            </p>
          </div>
          <div className="surface p-3">
            <p className="text-sm text-muted">{tc("grossMargin")}</p>
            <p className="mt-1 text-xl font-semibold">
              {hasCost ? money(cc.margin) : "—"}{" "}
              {hasCost && <span dir="ltr" className="text-sm font-normal text-muted">({share(cc.marginShare)})</span>}
            </p>
            <p className="mt-1 text-xs text-muted">{coverageLine}</p>
            <p className="mt-1 text-xs text-muted">
              <span dir="ltr" className="font-medium">{hasCost && cp.completeOrders > 0 ? formatChange(cc.margin, cp.margin, locale) : "—"}</span>{" "}
              {t("vsPrevious")}
            </p>
          </div>
          <div className="surface p-3">
            <p className="text-sm text-muted">{tc("coverage")}</p>
            <p className="mt-1 text-xl font-semibold" dir="ltr">{share(cc.coverage)}</p>
            <p className="mt-1 text-xs text-muted">{tc("previousCoverage", { coverage: share(cp.coverage) })}</p>
            <p className="mt-1 text-xs text-muted">{tc("notComplete", { count: notComplete })}</p>
            {notComplete > 0 && (
              <p className="mt-1 text-xs text-muted">{tc("notCompleteDetail", { incomplete: cc.incompleteOrders, untracked: cc.untrackedOrders })}</p>
            )}
          </div>
        </div>

        <h3 className="mt-6 font-semibold">{tc("wasteHeading")}</h3>
        <p className="mt-1 text-sm">
          {tc("wasteTotal", { value: money(costs.waste.value) })}
          {costs.waste.unknown > 0 && <span className="block text-muted">{tc("wasteUnknown", { count: costs.waste.unknown })}</span>}
        </p>
        {costs.wasteTop.length === 0 ? (
          <p className="mt-2 text-sm text-muted">{tc("noWaste")}</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[28rem] text-sm">
            <thead className="text-muted">
              <tr>
                <th scope="col" className="py-1 text-start font-normal">{tc("ingredient")}</th>
                <th scope="col" className="py-1 text-end font-normal">{t("quantity")}</th>
                <th scope="col" className="py-1 text-end font-normal">{tc("value")}</th>
              </tr>
            </thead>
            <tbody>
              {costs.wasteTop.map((w, i) => (
                <tr key={`${w.name}-${i}`} className="border-t">
                  <td className="py-1.5">{w.name}</td>
                  <td className="py-1.5 text-end" dir="ltr">
                    {isDisplayUnit(w.unit) ? `${formatQuantity(w.quantity, w.unit, locale)} ${tInv(`units.${w.unit}`)}` : num(w.quantity)}
                  </td>
                  <td className="py-1.5 text-end">
                    {money(w.value)}
                    {w.unknown > 0 && <span className="ms-1 text-xs text-muted">({tc("partlyUnknown")})</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}

        <h3 className="mt-6 font-semibold">{tc("dishesHeading")}</h3>
        <p className="mt-1 text-sm text-muted">{tc("dishesNote")}</p>
        {costs.dishes.length === 0 ? (
          <p className="mt-2 text-sm text-muted">{t("empty")}</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[28rem] text-sm">
            <thead className="text-muted">
              <tr>
                <th scope="col" className="py-1 text-start font-normal">{t("dish")}</th>
                <th scope="col" className="py-1 text-end font-normal">{t("quantity")}</th>
                <th scope="col" className="py-1 text-end font-normal">{t("sales")}</th>
                <th scope="col" className="py-1 text-end font-normal">{tc("estimatedCost")}</th>
                <th scope="col" className="py-1 text-end font-normal">{tc("estimatedMargin")}</th>
              </tr>
            </thead>
            <tbody>
              {costs.dishes.map((d, i) => (
                <tr key={`${d.name}-${i}`} className="border-t">
                  <td className="py-1.5">
                    {d.name}
                    {d.removed && <span className="ms-1 text-xs text-muted">({t("removed")})</span>}
                  </td>
                  <td className="py-1.5 text-end">{num(d.quantity)}</td>
                  <td className="py-1.5 text-end">{money(d.sales)}</td>
                  <td className="py-1.5 text-end">{d.estimatedCost === null ? tc("costUnknown") : money(d.estimatedCost)}</td>
                  <td className="py-1.5 text-end">{d.estimatedMargin === null ? "—" : money(d.estimatedMargin)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>
    </>
  );
}
