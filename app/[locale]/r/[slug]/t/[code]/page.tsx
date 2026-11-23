import { MenuWithCart } from "@/components/menu-with-cart";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { Suspense } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { LanguageSwitcher } from "@/components/language-switcher";
import { isValidTableCode } from "@/lib/table-code";

type Params = Promise<{ slug: string; code: string }>;

export default async function MenuPage({ params }: { params: Params }) {
  const t = await getTranslations("Menu");
  return (
    <main className="mx-auto max-w-xl p-6">
      <Suspense fallback={<p className="text-gray-500">{t("loading")}</p>}>
        <Menu params={params} />
      </Suspense>
    </main>
  );
}

async function Menu({ params }: { params: Params }) {
  const { slug, code } = await params;
  // Reject malformed codes before touching the database.
  if (!isValidTableCode(code)) notFound();
  const [t, locale] = await Promise.all([getTranslations("Menu"), getLocale()]);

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
              translations: { where: { locale } },
            },
          },
        },
      },
    },
  });

  if (!restaurant || restaurant.tables.length === 0) notFound();
  const tableNumber = restaurant.tables[0].number;

  return (
    <>
      <div className="mb-4">
        <LanguageSwitcher />
      </div>
      <h1 className="text-3xl font-bold">{restaurant.name}</h1>
      <p className="text-gray-500">{t("table", { number: tableNumber })}</p>

      <MenuWithCart
        slug={slug}
        tableCode={code}
        currency={restaurant.currency}
        categories={restaurant.categories
          .filter((c) => c.items.length > 0)
          .map((c) => ({
            id: c.id,
            name: c.translations[0]?.name ?? c.name,
            items: c.items.map((i) => ({
              id: i.id,
              name: i.translations[0]?.name ?? i.name,
              description: i.translations[0]?.description ?? i.description,
              price: i.price,
            })),
          }))}
      />
    </>
  );
}