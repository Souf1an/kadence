import { Suspense } from "react";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { AdvanceButton } from "@/components/advance-button";
import { AutoRefresh } from "@/components/auto-refresh";

type Params = Promise<{ slug: string }>;

const COLUMNS = [
  { status: "PENDING", title: "New", action: "Start preparing" },
  { status: "PREPARING", title: "Preparing", action: "Mark ready" },
  { status: "READY", title: "Ready", action: "Mark served" },
] as const;

const timeFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Africa/Casablanca",
});

export default function KitchenPage({ params }: { params: Params }) {
  return (
    <main className="p-6">
      <Suspense fallback={<p className="text-gray-500">Loading orders…</p>}>
        <Board params={params} />
      </Suspense>
    </main>
  );
}

async function Board({ params }: { params: Params }) {
  const { slug } = await params;

  const restaurant = await prisma.restaurant.findUnique({
    where: { slug },
    include: {
      orders: {
        where: { status: { in: ["PENDING", "PREPARING", "READY"] } },
        orderBy: { createdAt: "asc" },
        include: { table: true, items: true },
      },
    },
  });
  if (!restaurant) notFound();

  return (
    <>
      <AutoRefresh seconds={5} />
      <h1 className="text-2xl font-bold">{restaurant.name} · Kitchen</h1>

      <div className="mt-6 grid gap-6 md:grid-cols-3">
        {COLUMNS.map((col) => {
          const orders = restaurant.orders.filter((o) => o.status === col.status);
          return (
            <section key={col.status}>
              <h2 className="font-semibold">
                {col.title} ({orders.length})
              </h2>
              <div className="mt-3 space-y-3">
                {orders.map((order) => (
                  <article key={order.id} className="rounded-xl border p-4">
                    <p className="flex justify-between font-medium">
                      <span>Table {order.table.number}</span>
                      <span className="text-gray-500">
                        {timeFormat.format(order.createdAt)}
                      </span>
                    </p>
                    <ul className="mt-2 text-sm">
                      {order.items.map((item) => (
                        <li key={item.id}>
                          {item.quantity} × {item.name}
                        </li>
                      ))}
                    </ul>
                    <AdvanceButton
                      slug={slug}
                      orderId={order.id}
                      from={col.status}
                      label={col.action}
                    />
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