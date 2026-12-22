import { Suspense } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { unstable_rethrow } from "next/navigation";
import { redirect } from "@/i18n/navigation";
import { prisma } from "@/lib/prisma";
import { AdvanceButton } from "@/components/advance-button";
import { BoardSync } from "@/components/board-sync";
import { NewOrdersAnnouncer } from "@/components/new-orders-announcer";
import { canAdvance, canSeeRecipes } from "@/lib/order-rules";
import { formatTime } from "@/lib/format";
import { getLocalOffsets } from "@/lib/local-time";
import { getStaffContext } from "@/lib/staff";
import { signingKey } from "@/lib/realtime-token";
import { byStepStart, stepStart } from "@/lib/tempo";
import { TempoPill, TempoTicket } from "@/components/tempo-ticket";
import { isolate } from "@/lib/bidi";

type Params = Promise<{ slug: string }>;

const STATUSES = ["PENDING", "PREPARING", "READY"] as const;
const STATUS_ICON = {
  PENDING: ["M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z", "M10 20a2 2 0 0 0 4 0"],
  PREPARING: ["M12 3c1 3 4.5 5 4.5 9.5a4.5 4.5 0 0 1-9 0c0-2.2 1-3.6 2.2-4.7 0 2 1 3.2 2.3 3.2 0-3.2-1-5.2 0-8z"],
  READY: ["M5 12.5l4.5 4.5L19 7.5"],
} as const;

// Column status = heading text + icon (the Tempo board has no coloured status badges).
function StatusIcon({ status }: { status: (typeof STATUSES)[number] }) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {STATUS_ICON[status].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

export default async function KitchenPage({ params }: { params: Params }) {
  const t = await getTranslations("Kitchen");
  return (
    <main className="mx-auto max-w-7xl px-4 py-4 sm:px-6">
      <Suspense fallback={<p className="text-muted">{t("loading")}</p>}>
        <Board params={params} />
      </Suspense>
    </main>
  );
}

// The request time, read once per request on the server (a Server Component never re-renders), so the
// purity rule about unstable values across re-renders does not apply. It is the clock the tickets hydrate with.
function requestTime() {
  return Date.now();
}

// A failure here must not reach the error screen: it would take the board, its timer and its live channel
// with it. BoardSync keeps the last good board and retries.
async function Board({ params }: { params: Params }) {
  const { slug } = await params;
  const loaded = await loadBoard(slug).catch((e: { name?: string; code?: string }) => {
    unstable_rethrow(e); // redirect, notFound
    console.error("kitchen board failed", { name: e?.name, code: e?.code });
    return null;
  });
  return (
    <BoardSync slug={slug} stamp={requestTime()} data={loaded?.data ?? null}>
      {loaded?.view}
    </BoardSync>
  );
}

async function loadBoard(slug: string) {
  const [t, locale] = await Promise.all([getTranslations("Kitchen"), getLocale()]);

  const staff = await getStaffContext(slug);
  if (staff.status === "anonymous") redirect({ href: "/sign-in", locale: await getLocale() });
  if (staff.status === "forbidden") notFound();

  const orders = await prisma.order.findMany({
    where: {
      restaurantId: staff.restaurant.id,
      status: { in: [...STATUSES] },
    },
    orderBy: { createdAt: "asc" }, // re-sorted below by time in the current step (tempo)
    // Staff see table numbers only; the table's code is never loaded here.
    // Option snapshots (default-language names) in the dish's group order, never by id.
    include: {
      table: { select: { number: true } },
      items: {
        include: {
          choices: {
            orderBy: { sortOrder: "asc" },
            select: { id: true, groupName: true, choiceName: true },
          },
        },
      },
    },
  });

  // Recipes are read live from the dish, only for roles allowed to see them.
  const itemIds = orders
    .flatMap((o) => o.items.map((i) => i.menuItemId))
    .filter((id): id is string => id !== null);

  const recipes = new Map<string, string>();
  if (canSeeRecipes(staff.role) && itemIds.length > 0) {
    const rows = await prisma.menuItem.findMany({
      where: {
        restaurantId: staff.restaurant.id,
        id: { in: [...new Set(itemIds)] },
        recipeNotes: { not: null },
      },
      select: { id: true, recipeNotes: true },
    });
    for (const r of rows) if (r.recipeNotes) recipes.set(r.id, r.recipeNotes);
  }

  // Restaurant-time offsets come from the database, not Node's tz data (see lib/local-time.ts).
  const loadedAt = new Date(requestTime());
  const offsetOf = await getLocalOffsets([...orders.map((o) => o.createdAt), loadedAt]);
  // Tempo: the request time AFTER the request-time data above (headers, database), so this never runs during a
  // prerender. Each column lists the longest-waiting order in its step first: an off-tempo ticket is on top.
  const serverNow = requestTime();
  orders.sort(byStepStart);

  // The order's items: quantity, name, options, the customer's note and (only for roles allowed) the recipe.
  const itemList = (order: (typeof orders)[number]) => (
    <ul className="ticket-items">
      {order.items.map((item) => {
        const recipe = item.menuItemId ? recipes.get(item.menuItemId) : undefined;
        return (
          <li key={item.id}>
            {/* Quantity in its own column (mono); the name, options, note and recipe in the
                second (CSS grid on .ticket-items > li). Read as "2× Harira". */}
            <span className="ticket-q" dir="ltr">{t("quantity", { quantity: item.quantity })}</span>
            <span className="font-semibold">{item.name}</span>
            {item.choices.length > 0 && (
              <ul className="ticket-choices">
                {item.choices.map((c) => (
                  <li key={c.id}>{t("choice", { group: c.groupName, choice: c.choiceName })}</li>
                ))}
              </ul>
            )}
            {/* Customer note: plain text (React escapes it), highlighted. dir="auto"
                so an Arabic note reads correctly on an English board. */}
            {item.note && (
              <p className="ticket-note">
                {t("note")} <span dir="auto">{item.note}</span>
              </p>
            )}
            {recipe && (
              <details className="disclosure mt-1">
                <summary className="link text-sm">{t("recipe")}</summary>
                <p className="surface mt-1 whitespace-pre-wrap p-2 text-sm">{recipe}</p>
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
  // One full ticket (board columns, and the waiter's "To serve" list).
  const ticket = (order: (typeof orders)[number]) => {
    const status = order.status as (typeof STATUSES)[number];
    return (
      <TempoTicket
        key={order.id}
        id={order.id}
        step={status}
        startMs={stepStart(order).getTime()}
        serverNow={serverNow}
        head={
          <div className="ticket-head">
            <span className="ticket-table">{t("table", { number: order.table.number })}</span>
            <span className="ticket-placed">
              {t("placedAt", { time: formatTime(order.createdAt, locale, offsetOf(order.createdAt)) })}
            </span>
          </div>
        }
      >
        {itemList(order)}
        {canAdvance(staff.role, status) ? (
          <AdvanceButton
            slug={slug}
            orderId={order.id}
            from={status}
            label={t(`actions.${status}`)}
          />
        ) : status === "READY" ? (
          // The kitchen has no Ready action by design (lib/order-rules.ts): say who the order waits for.
          <p className="ticket-waiting">
            {/* Arrow towards the service edge: mirrored under dir="rtl" (CSS). */}
            <svg viewBox="0 0 24 24" className="ticket-waiting-ico" aria-hidden="true" focusable="false">
              <path d="M3 13h10M9 8.5l4.5 4.5L9 17.5M17.5 5v16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {t("waitingForService")}
          </p>
        ) : null}
      </TempoTicket>);
  };
  const isWaiter = staff.role === "WAITER";
  const ready = orders.filter((o) => o.status === "READY");
  const inKitchen = orders.filter((o) => o.status !== "READY");

  const data = { restaurantId: staff.restaurant.id, privateChannel: signingKey() !== null, updatedAt: formatTime(loadedAt, locale, offsetOf(loadedAt)) };
  const view = (
    <>
      {/* Screen readers: "N new orders" when new orders arrive (never on load, never twice). */}
      <NewOrdersAnnouncer pendingIds={orders.filter((o) => o.status === "PENDING").map((o) => o.id)} />
      {/* Navigation, tools, sign-out and the demo notice: the staff shell (./layout.tsx). */}
      <h1 className="text-2xl font-bold">{isWaiter ? t("serviceTitle") : t("title", { restaurant: isolate(staff.restaurant.name) })}</h1>

      {isWaiter ? (
        // Waiter (warm slice 7): what to serve first (Ready, full tickets with Mark served), then a compact
        // read-only list of what is still in the kitchen, each with its status pill and live time pill.
        <div className="waiter mt-4">
          <section className="board-col" aria-labelledby="col-READY">
            <h2 id="col-READY" className="board-col-head">
              <StatusIcon status="READY" />
              {t("toServe")}
              <span className="board-col-n" dir="ltr">{ready.length}</span>
            </h2>
            <div className="board-col-list">
              {ready.length === 0 && <p className="text-sm text-muted">{t("nothingToServe")}</p>}
              {ready.map(ticket)}
            </div>
          </section>
          <section className="board-col" aria-labelledby="col-kitchen">
            <h2 id="col-kitchen" className="board-col-head">
              <StatusIcon status="PREPARING" />
              {t("inKitchen")}
              <span className="board-col-n" dir="ltr">{inKitchen.length}</span>
            </h2>
            <ul className="waiter-rows">
              {inKitchen.map((order) => (
                <li key={order.id} className="waiter-row">
                  <div className="waiter-row-main">
                    <span className="ticket-table">{t("table", { number: order.table.number })}</span>
                    <span className="ticket-placed">{t("placedAt", { time: formatTime(order.createdAt, locale, offsetOf(order.createdAt)) })}</span>
                  </div>
                  <span className={order.status === "PENDING" ? "badge badge-new" : "badge badge-prep"}>
                    <StatusIcon status={order.status as (typeof STATUSES)[number]} />
                    {t(`columns.${order.status as (typeof STATUSES)[number]}`)}
                  </span>
                  <TempoPill step={order.status as (typeof STATUSES)[number]} startMs={stepStart(order).getTime()} serverNow={serverNow} />
                  <details className="waiter-items">
                    <summary className="link text-sm">{t("itemCount", { count: order.items.reduce((n, i) => n + i.quantity, 0) })}</summary>
                    {itemList(order)}
                  </details>
                </li>
              ))}
            </ul>
          </section>
        </div>
      ) : (
      <>
      {/* Legibility first: large type, opaque tickets, status and tempo in TEXT (never colour alone). */}
      <div className="board mt-6 grid items-start gap-3 md:grid-cols-3">
        {STATUSES.map((status) => {
          const columnOrders = orders.filter((o) => o.status === status);
          return (
            <section key={status} className="board-col" aria-labelledby={`col-${status}`}>
              <h2 id={`col-${status}`} className="board-col-head">
                <StatusIcon status={status} />
                {t(`columns.${status}`)}
                <span className="board-col-n" dir="ltr">{columnOrders.length}</span>
              </h2>
              <div className="board-col-list">
                {columnOrders.map(ticket)}
              </div>
            </section>
          );
        })}
      </div>
      </>
      )}
    </>
  );
  return { data, view };
}
