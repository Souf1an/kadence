import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { getStaffContext } from "@/lib/staff";
import { statsAccess } from "@/lib/stats-access";
import { getLocalToday, getStatsDashboard, type Totals } from "@/lib/stats-core";
import { addDays, parseRange, RANGE_KEYS, resolveRange } from "@/lib/stats-range";
import { formatChange, formatLocalDay, formatNumber, formatPrice, formatShare } from "@/lib/format";
import { LanguageSwitcher } from "@/components/language-switcher";
import { BarChart } from "./charts";

type Params = Promise<{ slug: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function StatsPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const t = await getTranslations("Stats");
  return (
    <main className="mx-auto max-w-4xl p-6">
      <Suspense fallback={<p className="text-gray-500">{t("loading")}</p>}>
        <Stats params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Stats({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { slug } = await params;
  const [t, locale] = await Promise.all([getTranslations("Stats"), getLocale()]);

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
      : t("periodRange", { start: formatLocalDay(range.current.start, locale), end: formatLocalDay(lastDay, locale) });
  const hasSales = current.orders > 0;

  const kpiCards: { label: string; value: string; field: keyof Totals; empty?: boolean }[] = [
    { label: t("kpi.sales"), value: money(current.sales), field: "sales" },
    { label: t("kpi.orders"), value: num(current.orders), field: "orders" },
    { label: t("kpi.averageOrder"), value: hasSales ? money(current.averageOrder) : "—", field: "averageOrder", empty: !hasSales },
    { label: t("kpi.itemsSold"), value: num(current.items), field: "items" },
  ];

  const bestDay = data.byDay.reduce((best, d) => (d.sales > best.sales ? d : best), data.byDay[0]);
  const busiest = data.byHour.reduce((best, h) => (h.orders > best.orders ? h : best), data.byHour[0]);
  const totalOrders = data.byHour.reduce((sum, h) => sum + h.orders, 0);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{t("title", { restaurant: staff.restaurant.name })}</h1>
        <div className="flex items-center gap-3 text-sm">
          <LanguageSwitcher />
          <Link href={`/kitchen/${slug}`} className="underline">
            {t("back")}
          </Link>
        </div>
      </div>
      <p className="mt-2 text-sm text-gray-500">{t("salesNote")}</p>

      {/* Range picker: plain GET links */}
      <nav aria-label={t("rangeLabel")} className="mt-6 flex flex-wrap gap-2 text-sm">
        {RANGE_KEYS.map((k) => (
          <Link
            key={k}
            href={`/kitchen/${slug}/stats?range=${k}`}
            aria-current={k === key ? "page" : undefined}
            className={`rounded-full border px-3 py-1 ${k === key ? "border-gray-900 bg-gray-900 text-white" : "hover:bg-gray-100"}`}
          >
            {t(`ranges.${k}`)}
          </Link>
        ))}
      </nav>
      <p className="mt-3 text-sm text-gray-600">{periodText}</p>

      {/* KPIs */}
      <section className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpiCards.map((card) => (
          <div key={card.field} className="rounded-xl border p-4">
            <p className="text-sm text-gray-500">{card.label}</p>
            <p className="mt-1 text-2xl font-semibold">{card.value}</p>
            <p className="mt-1 text-xs text-gray-500">
              <span dir="ltr" className="font-medium">
                {card.empty ? "—" : formatChange(current[card.field], previous[card.field], locale)}
              </span>{" "}
              {t("vsPrevious")}
            </p>
          </div>
        ))}
      </section>
      <section className="mt-3 rounded-xl border border-dashed p-4">
        <p className="text-sm text-gray-500">{t("inProgress")}</p>
        <p className="mt-1 font-semibold">
          {t("inProgressValue", { count: inProgress.orders, value: money(inProgress.value) })}
        </p>
        <p className="mt-1 text-xs text-gray-500">{t("inProgressNote")}</p>
      </section>

      {!hasSales ? (
        <p className="mt-8 rounded-xl border p-6 text-center text-gray-500">{t("empty")}</p>
      ) : (
        <>
          <section className="mt-8 grid gap-6">
            {range.current.days === 1 ? (
              <p className="text-sm text-gray-500">{t("oneDay")}</p>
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
            <div>
              <h2 className="font-semibold">{t("topDishes")}</h2>
              <table className="mt-3 w-full text-sm">
                <thead className="text-gray-500">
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
                        {d.removed && <span className="ms-1 text-xs text-gray-500">({t("removed")})</span>}
                      </td>
                      <td className="py-1.5 text-end">{num(d.quantity)}</td>
                      <td className="py-1.5 text-end">{money(d.sales)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <h2 className="font-semibold">{t("byCategory")}</h2>
              <table className="mt-3 w-full text-sm">
                <thead className="text-gray-500">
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

            <div>
              <h2 className="font-semibold">{t("byTable")}</h2>
              <table className="mt-3 w-full text-sm">
                <thead className="text-gray-500">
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
    </>
  );
}
