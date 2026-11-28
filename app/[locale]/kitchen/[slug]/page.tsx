import Link from "next/link";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/prisma";
import { AdvanceButton } from "@/components/advance-button";
import { KitchenLive } from "@/components/kitchen-live";
import { NewOrdersAnnouncer } from "@/components/new-orders-announcer";
import { StaffTools } from "@/components/staff-tools";
import { SignOutButton } from "@/components/sign-out-button";
import { canAdvance, canSeeRecipes } from "@/lib/order-rules";
import { formatTime } from "@/lib/format";
import { getLocalOffsets } from "@/lib/local-time";
import { countLowStock } from "@/lib/inventory-core";
import { getStaffContext } from "@/lib/staff";
import { isolate } from "@/lib/bidi";
import { DemoBanner } from "@/components/demo-banner";

type Params = Promise<{ slug: string }>;

const STATUSES = ["PENDING", "PREPARING", "READY"] as const;
// Status shown as TEXT inside a badge (never color alone).
// New = tomato, Preparing = saffron, Ready = olive, with different lightness (globals.css --status-*).
const STATUS_BADGE = { PENDING: "badge-new", PREPARING: "badge-prep", READY: "badge-ready" } as const;
const STATUS_ICON = {
  PENDING: ["M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z", "M10 20a2 2 0 0 0 4 0"],
  PREPARING: ["M12 3c1 3 4.5 5 4.5 9.5a4.5 4.5 0 0 1-9 0c0-2.2 1-3.6 2.2-4.7 0 2 1 3.2 2.3 3.2 0-3.2-1-5.2 0-8z"],
  READY: ["M5 12.5l4.5 4.5L19 7.5"],
} as const;

// Status = text + icon + color (tomato / saffron / olive at different lightness): never color alone.
function StatusBadge({ status, label, className = "" }: { status: (typeof STATUSES)[number]; label: string; className?: string }) {
  return (
    <span className={`badge ${STATUS_BADGE[status]} ${className}`}>
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        {STATUS_ICON[status].map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
      {label}
    </span>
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

async function Board({ params }: { params: Params }) {
  const { slug } = await params;
  const [t, tRoles, locale] = await Promise.all([
    getTranslations("Kitchen"),
    getTranslations("Roles"),
    getLocale(),
  ]);

  const staff = await getStaffContext(slug);
  if (staff.status === "anonymous") redirect("/sign-in");
  if (staff.status === "forbidden") notFound();

  const orders = await prisma.order.findMany({
    where: {
      restaurantId: staff.restaurant.id,
      status: { in: [...STATUSES] },
    },
    orderBy: { createdAt: "asc" },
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
  const offsetOf = await getLocalOffsets(orders.map((o) => o.createdAt));
  // Low-stock badge for the owner's Inventory link (one count query; owners only).
  const lowStock = staff.role === "OWNER" ? await countLowStock(staff.restaurant.id) : 0;

  return (
    <>
      <KitchenLive restaurantId={staff.restaurant.id} />
      {/* Screen readers: "N new orders" when new orders arrive (never on load, never twice). */}
      <NewOrdersAnnouncer pendingIds={orders.filter((o) => o.status === "PENDING").map((o) => o.id)} />
      <DemoBanner isDemo={staff.restaurant.isDemo} />
      <header className="glass flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">{t("title", { restaurant: isolate(staff.restaurant.name) })}</h1>
          <span className="badge text-sm">{tRoles(staff.role)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {staff.role === "OWNER" && (
            <nav aria-label={t("title", { restaurant: isolate(staff.restaurant.name) })} className="flex flex-wrap items-center gap-x-1">
              <Link href={`/kitchen/${slug}/menu`} className="btn btn-ghost btn-sm">
                {t("menu")}
              </Link>
              <Link href={`/kitchen/${slug}/team`} className="btn btn-ghost btn-sm">
                {t("team")}
              </Link>
              <Link href={`/kitchen/${slug}/tables`} className="btn btn-ghost btn-sm">
                {t("tables")}
              </Link>
              <Link href={`/kitchen/${slug}/stats`} className="btn btn-ghost btn-sm">
                {t("stats")}
              </Link>
              <Link href={`/kitchen/${slug}/inventory`} className="btn btn-ghost btn-sm">
                {t("inventory")}
                {lowStock > 0 && (
                  <span className="badge badge-warning" aria-label={t("lowStockBadge", { count: lowStock })}>
                    {lowStock}
                  </span>
                )}
              </Link>
            </nav>
          )}
          <StaffTools />
          <SignOutButton />
        </div>
      </header>

      {/* Legibility first: large type, dense surfaces (NO blur) for the order cards, status in TEXT. */}
      <div className="mt-6 grid gap-6 md:grid-cols-3">
        {STATUSES.map((status) => {
          const columnOrders = orders.filter((o) => o.status === status);
          return (
            <section key={status} aria-labelledby={`col-${status}`}>
              <h2 id={`col-${status}`} className="flex items-center gap-2 text-lg font-bold">
                <StatusBadge status={status} label={t(`columns.${status}`)} className="text-sm" />
                <span className="text-muted" dir="ltr">({columnOrders.length})</span>
              </h2>
              <div className="mt-3 space-y-3">
                {columnOrders.map((order) => (
                  <article key={order.id} className="surface p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xl font-bold">{t("table", { number: order.table.number })}</span>
                      <span className="flex items-center gap-2">
                        <StatusBadge status={status} label={t(`status.${status}`)} />
                        <span className="text-base font-medium text-muted" dir="ltr">
                          {formatTime(order.createdAt, locale, offsetOf(order.createdAt))}
                        </span>
                      </span>
                    </div>
                    <ul className="mt-2 space-y-2 text-base">
                      {order.items.map((item) => {
                        const recipe = item.menuItemId ? recipes.get(item.menuItemId) : undefined;
                        return (
                          <li key={item.id}>
                            <span className="font-semibold">{t("line", { quantity: item.quantity, name: item.name })}</span>
                            {item.choices.length > 0 && (
                              <ul className="ms-4 text-sm">
                                {item.choices.map((c) => (
                                  <li key={c.id}>{t("choice", { group: c.groupName, choice: c.choiceName })}</li>
                                ))}
                              </ul>
                            )}
                            {/* Customer note: plain text (React escapes it), highlighted. dir="auto"
                                so an Arabic note reads correctly on an English board. */}
                            {item.note && (
                              <p className="ms-4 mt-1 rounded-md border-s-4 border-warning bg-warning-bg px-2 py-1 text-base font-semibold text-ink">
                                {t("note")} <span dir="auto">{item.note}</span>
                              </p>
                            )}
                            {recipe && (
                              <details className="disclosure mt-1 ms-4">
                                <summary className="link text-sm">{t("recipe")}</summary>
                                <p className="surface mt-1 whitespace-pre-wrap p-2 text-sm">{recipe}</p>
                              </details>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    {canAdvance(staff.role, status) && (
                      <AdvanceButton
                        slug={slug}
                        orderId={order.id}
                        from={status}
                        label={t(`actions.${status}`)}
                      />
                    )}
                  </article>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
