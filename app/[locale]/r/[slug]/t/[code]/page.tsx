import { MenuWithCart } from "@/components/menu-with-cart";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { prisma } from "@/lib/prisma";
import { Suspense } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { displayablePhotoSrc } from "@/lib/dish-photo-rules";
import { isValidTableCode } from "@/lib/table-code";
import { loadStockFlags, type StockFlags } from "@/lib/stock-availability";

type Params = Promise<{ slug: string; code: string }>;

export default async function MenuPage({ params }: { params: Params }) {
  const t = await getTranslations("Menu");
  return (
    <main className="cg-page">
      <Suspense fallback={<p className="cg-section cg-card mt-4 text-muted">{t("loading")}</p>}>
        <Menu params={params} />
      </Suspense>
    </main>
  );
}

async function Menu({ params }: { params: Params }) {
  const { slug, code } = await params;
  // Reject malformed codes before touching the database.
  if (!isValidTableCode(code)) notFound();
  // Request time from here on (connection.md): the menu is per table and per moment (stock flags), and the
  // database pool reads Date.now() when it connects, which Cache Components refuses during a prerender
  // ("blocking-prerender-current-time", found in the Dec 6 UI audit).
  await connection();
  const locale = await getLocale();

  const restaurant = await prisma.restaurant.findUnique({
    where: { slug },
    include: {
      // Only a table with this code inside this restaurant; only its number is needed.
      tables: { where: { code }, select: { number: true } },
      categories: {
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        include: {
          translations: { where: { locale } },
          // Allowlist: list the exact dish columns customers may see.
          // Never `include` here, or private fields such as recipeNotes would load.
          items: {
            where: { isAvailable: true },
            orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
            select: {
              id: true,
              name: true,
              description: true,
              price: true,
              imageUrl: true,
              thumbUrl: true,
              translations: { where: { locale } },
              // Options: allowlist too. Names (+ this locale's translation), required flag,
              // extra price, availability, order. Nothing private.
              optionGroups: {
                orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
                select: {
                  id: true,
                  name: true,
                  required: true,
                  translations: { where: { locale }, select: { name: true } },
                  choices: {
                    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
                    select: {
                      id: true,
                      name: true,
                      priceDelta: true,
                      isAvailable: true,
                      translations: { where: { locale }, select: { name: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  if (!restaurant || restaurant.tables.length === 0) notFound();
  const tableNumber = restaurant.tables[0].number;

  // Stock (only when the owner turned auto-hide on): BOOLEANS only, never ingredient data.
  // Manual switches and stock are independent: either one makes a dish or choice unavailable.
  const stock: StockFlags = restaurant.autoHideOutOfStock
    ? await loadStockFlags(restaurant.id)
    : { dishInStock: {}, choiceInStock: {} };
  const dishInStock = (id: string) => stock.dishInStock[id] !== false;
  const choiceInStock = (id: string) => stock.choiceInStock[id] !== false;
  const categories = restaurant.categories
    .map((c) => ({ ...c, items: c.items.filter((i) => dishInStock(i.id)) })) // hidden like sold out
    .filter((c) => c.items.length > 0);

  // Backdrop: one of the restaurant's own dish photos, blurred (the demo uses its mint tea, as approved).
  // Owners may get a cover upload later. No photo: the plain warm base.
  const backdrop = displayablePhotoSrc(
    restaurant.isDemo
      ? "/demo/dishes/mint-tea-400.webp"
      : categories.flatMap((c) => c.items).find((i) => displayablePhotoSrc(i.thumbUrl))?.thumbUrl,
  );

  return (
    <>
      <div className="cg-backdrop" aria-hidden="true">
        {backdrop && <div className="cg-backdrop-photo" style={{ backgroundImage: `url(${JSON.stringify(backdrop)})` }} />}
      </div>
      <MenuWithCart
        restaurantName={restaurant.name}
        tableNumber={tableNumber}
        slug={slug}
        tableCode={code}
        currency={restaurant.currency}
        categories={categories
          .map((c) => ({
            id: c.id,
            name: c.translations[0]?.name ?? c.name,
            items: c.items.map((i) => ({
              id: i.id,
              name: i.translations[0]?.name ?? i.name,
              description: i.translations[0]?.description ?? i.description,
              price: i.price,
              imageUrl: i.imageUrl,
              thumbUrl: i.thumbUrl,
              // A required group with no available (switch on AND in stock) choice: shown, but
              // not orderable (the server rejects it too).
              orderable: i.optionGroups.every((g) => !g.required || g.choices.some((c) => c.isAvailable && choiceInStock(c.id))),
              groups: i.optionGroups.map((g) => ({
                id: g.id,
                name: g.translations[0]?.name ?? g.name,
                required: g.required,
                choices: g.choices.map((c) => ({
                  id: c.id,
                  name: c.translations[0]?.name ?? c.name,
                  priceDelta: c.priceDelta,
                  isAvailable: c.isAvailable && choiceInStock(c.id),
                })),
              })),
            })),
          }))}
      />
    </>
  );
}