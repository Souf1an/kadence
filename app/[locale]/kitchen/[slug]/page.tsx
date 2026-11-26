import Link from "next/link";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/prisma";
import { AdvanceButton } from "@/components/advance-button";
import { KitchenLive } from "@/components/kitchen-live";
import { LanguageSwitcher } from "@/components/language-switcher";
import { SignOutButton } from "@/components/sign-out-button";
import { canAdvance, canSeeRecipes } from "@/lib/order-rules";
import { formatTime } from "@/lib/format";
import { getLocalOffsets } from "@/lib/local-time";
import { countLowStock } from "@/lib/inventory-core";
import { getStaffContext } from "@/lib/staff";
import { DemoBanner } from "@/components/demo-banner";

type Params = Promise<{ slug: string }>;

const STATUSES = ["PENDING", "PREPARING", "READY"] as const;

export default async function KitchenPage({ params }: { params: Params }) {
  const t = await getTranslations("Kitchen");
  return (
    <main className="p-6">
      <Suspense fallback={<p className="text-gray-500">{t("loading")}</p>}>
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
      <DemoBanner isDemo={staff.restaurant.isDemo} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">
          {t("title", { restaurant: staff.restaurant.name })}
        </h1>
        <div className="flex flex-wrap items-center gap-3 text-sm text-gray-500">
          <span>{tRoles(staff.role)}</span>
          {staff.role === "OWNER" && (
            <>
              <Link href={`/kitchen/${slug}/menu`} className="underline">
                {t("menu")}
              </Link>
              <Link href={`/kitchen/${slug}/team`} className="underline">
                {t("team")}
              </Link>
              <Link href={`/kitchen/${slug}/tables`} className="underline">
                {t("tables")}
              </Link>
              <Link href={`/kitchen/${slug}/stats`} className="underline">
                {t("stats")}
              </Link>
              <Link href={`/kitchen/${slug}/inventory`} className="underline">
                {t("inventory")}
                {lowStock > 0 && (
                  <span
                    className="ms-1 rounded-full bg-amber-500 px-1.5 text-xs font-semibold text-white no-underline"
                    aria-label={t("lowStockBadge", { count: lowStock })}
                  >
                    {lowStock}
                  </span>
                )}
              </Link>
            </>
          )}
          <LanguageSwitcher />
          <SignOutButton />
        </div>
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-3">
        {STATUSES.map((status) => {
          const columnOrders = orders.filter((o) => o.status === status);
          return (
            <section key={status}>
              <h2 className="font-semibold">
                {t(`columns.${status}`)} ({columnOrders.length})
              </h2>
              <div className="mt-3 space-y-3">
                {columnOrders.map((order) => (
                  <article key={order.id} className="rounded-xl border p-4">
                    <p className="flex justify-between font-medium">
                      <span>{t("table", { number: order.table.number })}</span>
                      <span className="text-gray-500">
                        {formatTime(order.createdAt, locale, offsetOf(order.createdAt))}
                      </span>
                    </p>
                    <ul className="mt-2 space-y-1 text-sm">
                      {order.items.map((item) => {
                        const recipe = item.menuItemId ? recipes.get(item.menuItemId) : undefined;
                        return (
                          <li key={item.id}>
                            {t("line", { quantity: item.quantity, name: item.name })}
                            {item.choices.length > 0 && (
                              <ul className="ms-4 text-xs text-gray-700">
                                {item.choices.map((c) => (
                                  <li key={c.id}>{t("choice", { group: c.groupName, choice: c.choiceName })}</li>
                                ))}
                              </ul>
                            )}
                            {/* Customer note: plain text (React escapes it), highlighted. dir="auto"
                                so an Arabic note reads correctly on an English board. */}
                            {item.note && (
                              <p className="ms-4 mt-1 rounded-md border-s-4 border-yellow-500 bg-yellow-100 px-2 py-1 text-sm font-semibold text-yellow-950">
                                {t("note")} <span dir="auto">{item.note}</span>
                              </p>
                            )}
                            {recipe && (
                              <details className="mt-1 ms-4">
                                <summary className="cursor-pointer text-xs text-amber-700 underline">
                                  {t("recipe")}
                                </summary>
                                <p className="mt-1 whitespace-pre-wrap rounded-md bg-amber-50 p-2 text-xs">
                                  {recipe}
                                </p>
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