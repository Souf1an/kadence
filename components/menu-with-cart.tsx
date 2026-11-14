"use client";

import { useState } from "react";
import { formatPrice } from "@/lib/format";

export type MenuCategory = {
  id: string;
  name: string;
  items: {
    id: string;
    name: string;
    description: string | null;
    price: number;
  }[];
};

type Props = { currency: string; categories: MenuCategory[] };

export function MenuWithCart({ currency, categories }: Props) {
  const [cart, setCart] = useState<Record<string, number>>({});

  const lines = categories
    .flatMap((c) => c.items)
    .filter((item) => (cart[item.id] ?? 0) > 0)
    .map((item) => ({ ...item, quantity: cart[item.id] }));

  const total = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
  const count = lines.reduce((sum, l) => sum + l.quantity, 0);

  function change(id: string, delta: number) {
    setCart((prev) => ({
      ...prev,
      [id]: Math.max(0, (prev[id] ?? 0) + delta),
    }));
  }

  return (
    <>
      {categories.map((category) => (
        <section key={category.id} className="mt-8">
          <h2 className="text-xl font-semibold">{category.name}</h2>
          <ul className="mt-3 space-y-4">
            {category.items.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-4">
                <div>
                  <p className="font-medium">{item.name}</p>
                  {item.description && (
                    <p className="text-sm text-gray-500">{item.description}</p>
                  )}
                  <p className="text-sm">{formatPrice(item.price, currency)}</p>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    aria-label={`Remove one ${item.name}`}
                    className="h-8 w-8 rounded-full border"
                    onClick={() => change(item.id, -1)}
                    disabled={(cart[item.id] ?? 0) === 0}
                  >
                    −
                  </button>
                  <span className="w-4 text-center">{cart[item.id] ?? 0}</span>
                  <button
                    aria-label={`Add one ${item.name}`}
                    className="h-8 w-8 rounded-full border"
                    onClick={() => change(item.id, 1)}
                  >
                    +
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {count > 0 && (
        <div className="fixed inset-x-0 bottom-0 border-t bg-white p-4">
          <div className="mx-auto flex max-w-xl items-center justify-between">
            <span>
              {count} item{count > 1 ? "s" : ""} · {formatPrice(total, currency)}
            </span>
            <button className="rounded-lg bg-black px-4 py-2 text-white" disabled>
              Place order (next slice)
            </button>
          </div>
        </div>
      )}
    </>
  );
}