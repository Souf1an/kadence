import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { getStaffContext } from "@/lib/staff";
import { statsAccess } from "@/lib/stats-access";
import { getLocalToday, getStatsDashboard, type Totals } from "@/lib/stats-core";
import { addDays, parseRange, RANGE_KEYS, resolveRange } from "@/lib/stats-range";
import { changeRatio, formatChange, intlLocale, formatLocalDay, formatNumber, formatPrice, formatShare, formatTime } from "@/lib/format";
import { getLocalOffsets } from "@/lib/local-time";
import { TEMPO_BUDGET_MIN } from "@/lib/tempo";
import { DishPhoto } from "@/components/dish-photo";
import { isolate } from "@/lib/bidi";
import { formatQuantity, isDisplayUnit } from "@/lib/inventory-units";
import { SalesMotionFlag } from "@/components/stats/motion-flag";
import { dishKeys } from "@/lib/stats-keys";
import { BarChart } from "./charts";

type Params = Promise<{ slug: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function StatsPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const t = await getTranslations("Stats");
  return (
    <main className="mx-auto max-w-7xl p-6">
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
  // Restaurant-time offsets for the recent orders' times come from the database (lib/local-time.ts).
  const offsetOf = await getLocalOffsets(data.recent.map((o) => o.createdAt));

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

  // KPI cards after "On tempo": value, change vs the comparison period (a pill with an arrow), or a note.
  const vsText = t(`vs.${key}`);
  // KPI money: the number large and the currency small, on one line (as the mockup); a whole amount
  // drops ".00". The parts and their order come from Intl, so every language keeps its own order.
  const kpiMoney = (centimes: number) => {
    const parts = new Intl.NumberFormat(intlLocale(locale), {
      style: "currency",
      currency,
      ...(centimes % 100 === 0 ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
    }).formatToParts(centimes / 100);
    return (
      <span dir="ltr" className="kpi-money">
        {parts.map((p, i) => (p.type === "currency" ? <span key={i} className="kpi-cur">{p.value}</span> : p.type === "literal" && p.value.trim() === "" ? null : <span key={i}>{p.value}</span>))}
      </span>
    );
  };
  const kpiCards: { label: string; value: React.ReactNode; field?: keyof Totals; empty?: boolean; note?: string }[] = [
    { label: t("kpi.sales"), value: kpiMoney(current.sales), field: "sales" },
    { label: t("kpi.orders"), value: num(current.orders), field: "orders" },
    { label: t("kpiActive"), value: num(inProgress.orders), note: t("activeNote", { value: isolate(money(inProgress.value)) }) },
    { label: t("kpi.averageOrder"), value: hasSales ? kpiMoney(current.averageOrder) : "—", field: "averageOrder", empty: !hasSales },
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

  // On tempo (lib/tempo.ts TEMPO_BUDGET_MIN): share of served orders placed-to-served within the budget.
  const on = data.onTempo.current;
  const onPrev = data.onTempo.previous;
  const onPct = on.share === null ? null : Math.round(on.share * 100);
  const ptsChange = on.share !== null && onPrev.share !== null ? onPct! - Math.round(onPrev.share * 100) : null;
  const TICKS = 20;
  const ticksOn = on.share === null ? 0 : Math.round(on.share * TICKS);

  // Orders by hour: the hours from the first to the last with orders (at least 8h..22h), busiest highlighted.
  const busiest = data.byHour.reduce((best, h) => (h.orders > best.orders ? h : best), data.byHour[0]);
  const totalOrders = data.byHour.reduce((sum, h) => sum + h.orders, 0);
  const withOrders = data.byHour.filter((h) => h.orders > 0).map((h) => h.hour);
  const firstHour = Math.min(8, ...withOrders);
  const lastHour = Math.max(22, ...withOrders);
  const hours = data.byHour.filter((h) => h.hour >= firstHour && h.hour <= lastHour);
  const bestDay = data.byDay.reduce((best, d) => (d.sales > best.sales ? d : best), data.byDay[0]);
  const topFive = data.topDishes.slice(0, 5);
  const topMax = Math.max(1, ...topFive.map((d) => d.quantity));
  const topKeys = dishKeys(topFive);

  return (
    <>
      <SalesMotionFlag />
      {/* Navigation, tools, sign-out and the demo notice: the staff shell (../layout.tsx). */}
      <div className="sales-head">
        <h1 className="text-3xl font-semibold">{t("title")}</h1>
        {/* Range picker: plain GET links */}
        <nav aria-label={t("rangeLabel")} className="sales-ranges">
          {RANGE_KEYS.map((k) => (
            <Link key={k} href={`/kitchen/${slug}/stats?range=${k}`} aria-current={k === key ? "page" : undefined} className="sales-range">
              {t(`ranges.${k}`)}
            </Link>
          ))}
        </nav>
      </div>
      <p className="mt-2 text-sm text-muted">{periodText}</p>

      {/* KPIs: On tempo leads (the only filled card), then sales, orders, active orders, average order. */}
      <section className="sales-kpis mt-4" aria-label={t("rangeLabel")}>
        <div className="kpi kpi-tempo" title={t("onTempo.note", { minutes: TEMPO_BUDGET_MIN })}>
          <div className="kpi-tempo-top">
            <h2 className="kpi-tempo-label">{t("onTempo.title")}</h2>
            {ptsChange !== null && (
              <span className="kpi-tempo-pill">
                {ptsChange !== 0 && <Arrow up={ptsChange > 0} />}
                <span className="num" dir="ltr">{t("onTempo.pts", { count: Math.abs(ptsChange) })}</span> {vsText}
              </span>
            )}
          </div>
          <div className="kpi-tempo-row">
            <p className="kpi-tempo-value num" dir="ltr">{onPct === null ? "—" : `${onPct}%`}</p>
            <span className="kpi-ticks" aria-hidden="true">
              {Array.from({ length: TICKS }, (_, i) => <i key={i} className={i < ticksOn ? "on" : undefined} style={{ "--i": i } as React.CSSProperties} />)}
            </span>
          </div>
          {on.timed > 0 ? (
            <p className="kpi-tempo-split">
              <span>{t("onTempo.split", { on: num(on.onTempo), total: num(on.timed) })}</span>
              <span>
                <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true" focusable="false">
                  <path d="M12 3.5 21.5 20h-19z" fill="currentColor" />
                  <path d="M12 9.5v5" className="kpi-tri-cut" strokeWidth={2} />
                  <circle cx="12" cy="17.3" r="1.1" className="kpi-tri-dot" />
                </svg>
                {t("onTempo.off", { count: num(on.timed - on.onTempo) })}
              </span>
            </p>
          ) : (
            <p className="kpi-tempo-split">{t("onTempo.none")}</p>
          )}
          <p className="kpi-tempo-note">{t("onTempo.note", { minutes: TEMPO_BUDGET_MIN })}</p>
        </div>
        {kpiCards.map((card) => {
          const change = card.field && !card.empty ? changeRatio(current[card.field], previous[card.field]) : null;
          return (
            <div key={card.label} className="kpi">
              <p className="kpi-label">{card.label}</p>
              <p className="kpi-value num">{card.value}</p>
              {card.note ? (
                <p className="kpi-note">{card.note}</p>
              ) : (
                <p className="kpi-note">
                  {change === null ? (
                    <span dir="ltr">—</span>
                  ) : (
                    <span className={`badge ${change >= 0 ? "badge-up" : "badge-down"}`}>
                      <Arrow up={change >= 0} />
                      <span dir="ltr">{formatChange(current[card.field!], previous[card.field!], locale).replace(/^[+-]/, "")}</span>
                    </span>
                  )}{" "}
                  {vsText}
                </p>
              )}
            </div>
          );
        })}
      </section>

      {!hasSales ? (
        <p className="sales-card mt-6 p-6 text-center text-muted">{t("empty")}</p>
      ) : (
        <>
          <section className="sales-grid mt-4">
            <BarChart
              title={t("ordersByHour")}
              aside={t("busiest", { hour: num(busiest.hour), count: busiest.orders })}
              summary={t("ordersByHourSummary", { total: num(totalOrders), hour: num(busiest.hour) })}
              bars={hours.map((h) => ({ label: `${num(h.hour)}h`, value: h.orders, display: num(h.orders) }))}
              labelHeader={t("hour")}
              valueHeader={t("orders")}
              format={num}
            />
            <div className="sales-card">
              <div className="sales-card-head">
                <h2 className="sales-card-title">{t("topDishes")}</h2>
                <span className="text-sm text-muted">{t("itemsSold", { count: current.items })}</span>
              </div>
              <ol className="top-dishes">
                {topFive.map((d, i) => (
                  <li key={topKeys[i]}>
                    <DishPhoto src={d.thumb} size={44} />
                    <div className="top-dish-main">
                      <p className="top-dish-name">
                        {d.name}
                        {d.removed && <span className="ms-1 text-xs text-muted">({t("removed")})</span>}
                      </p>
                      <span className="top-dish-bar" aria-hidden="true"><i style={{ "--r": Math.round((d.quantity / topMax) * 10000) / 10000 } as React.CSSProperties} /></span>
                    </div>
                    <p className="top-dish-n">
                      <span className="num">{num(d.quantity)}</span> <span className="text-sm text-muted">{t("soldUnit")}</span>
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          </section>

          {range.current.days > 1 && (
            <section className="mt-4">
              <BarChart
                title={t("salesPerDay")}
                summary={t("salesPerDaySummary", {
                  start: formatLocalDay(range.current.start, locale),
                  end: formatLocalDay(lastDay, locale),
                  total: money(current.sales),
                  day: formatLocalDay(bestDay.day, locale),
                  best: money(bestDay.sales),
                })}
                bars={data.byDay.map((d) => ({ label: formatLocalDay(d.day, locale, "short"), value: d.sales, display: money(d.sales) }))}
                labelHeader={t("day")}
                valueHeader={t("sales")}
                format={(v: number) => num(Math.round(v / 100))}
                maxLabels={10}
              />
            </section>
          )}
        </>
      )}

      {/* Recent orders of the period: table, time, items, value, status. No order reference (owner, Dec 8). */}
      <section className="sales-card mt-4" aria-labelledby="recent-heading">
        <h2 id="recent-heading" className="sales-card-title">{t("recent")}</h2>
        {data.recent.length === 0 ? (
          <p className="mt-3 text-sm text-muted">{t("recentEmpty")}</p>
        ) : (
          <table className="recent-orders">
            <thead>
              <tr>
                <th scope="col">{t("table")}</th>
                <th scope="col">{t("itemsHeader")}</th>
                <th scope="col">{t("placed")}</th>
                <th scope="col">{t("total")}</th>
                <th scope="col">{t("status")}</th>
              </tr>
            </thead>
            <tbody>
              {data.recent.map((o) => (
                <tr key={o.id}>
                  <td className="recent-table">{t("tableLabel", { number: o.table })}</td>
                  <td className="recent-items">{t("items", { count: o.items })}</td>
                  <td className="recent-time num">{formatTime(o.createdAt, locale, offsetOf(o.createdAt))}</td>
                  <td className="recent-total num">{money(o.total)}</td>
                  <td className="recent-status">
                    <StatusPill status={o.status} label={t(`statuses.${o.status}` as "statuses.SERVED")} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="mt-4 text-sm text-muted">{t("salesNote")}</p>
      </section>

      {hasSales && (
          <section className="mt-4 grid gap-4 lg:grid-cols-2">
            <div className="sales-card">
              <h2 className="sales-card-title">{t("byCategory")}</h2>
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

            <div className="sales-card">
              <h2 className="sales-card-title">{t("byTable")}</h2>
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
      )}

      <section className="sales-card mt-4" aria-labelledby="costs-heading">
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

// An arrow for a change pill: up or down (a vertical arrow reads the same in both directions of text).
function Arrow({ up }: { up: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {up ? <path d="M12 19V5M6 11l6-6 6 6" /> : <path d="M12 5v14M6 13l6 6 6-6" />}
    </svg>
  );
}

// Order status pill (word + glyph, never colour alone), the board's status icons.
const STATUS_PATHS: Record<string, string[]> = {
  PENDING: ["M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9", "M10.3 21a1.94 1.94 0 0 0 3.4 0"],
  PREPARING: ["M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-3 2-4 2-6 1 1 2 2 3 2 0-2-1-4 0-6z"],
  READY: ["M20 6 9 17l-5-5"],
  SERVED: ["M2 12l5 5L18 6", "M13 16l1 1 8-8"],
  CANCELLED: ["M18 6 6 18", "M6 6l12 12"],
};
const STATUS_CLASS: Record<string, string> = { PENDING: "badge-new", PREPARING: "badge-prep", READY: "badge-ready", SERVED: "badge-served", CANCELLED: "badge-cancelled" };
function StatusPill({ status, label }: { status: string; label: string }) {
  return (
    <span className={`badge ${STATUS_CLASS[status] ?? ""}`}>
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        {(STATUS_PATHS[status] ?? []).map((d) => <path key={d} d={d} />)}
      </svg>
      {label}
    </span>
  );
}
