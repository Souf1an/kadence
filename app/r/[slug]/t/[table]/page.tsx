import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { formatPrice } from "@/lib/format";
import { Suspense } from "react";

type Params = Promise<{ slug: string; table: string }>;

export default function MenuPage({ params }: { params: Params }) {
  return (
    <main className="mx-auto max-w-xl p-6">
      <Suspense fallback={<p className="text-gray-500">Loading menu…</p>}>
        <Menu params={params} />
      </Suspense>
    </main>
  );
}

async function Menu({ params }: { params: Params }) {
  const { slug, table } = await params;
  const tableNumber = Number(table);
  if (!Number.isInteger(tableNumber)) notFound();

  const restaurant = await prisma.restaurant.findUnique({
    where: { slug },
    include: {
      tables: { where: { number: tableNumber } },
      categories: {
        orderBy: { sortOrder: "asc" },
        include: {
          items: { where: { isAvailable: true }, orderBy: { name: "asc" } },
        },
      },
    },
  });

  if (!restaurant || restaurant.tables.length === 0) notFound();

  return (
    <>
      <main className="mx-auto max-w-xl p-6">
        <h1 className="text-3xl font-bold">{restaurant.name}</h1>
        <p className="text-gray-500">Table {tableNumber}</p>

        {restaurant.categories.map((category) => (
          <section key={category.id} className="mt-8">
            <h2 className="text-xl font-semibold">{category.name}</h2>
            <ul className="mt-3 space-y-3">
              {category.items.map((item) => (
                <li key={item.id} className="flex justify-between gap-4">
                  <div>
                    <p className="font-medium">{item.name}</p>
                    {item.description && (
                      <p className="text-sm text-gray-500">{item.description}</p>
                    )}
                  </div>
                  <span>{formatPrice(item.price, restaurant.currency)}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>
    </>
  );
}