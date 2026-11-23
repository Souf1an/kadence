"use client";

import { useState, useTransition } from "react";
import { placeOrder } from "@/lib/place-order";
import { formatPrice } from "@/lib/format";
import { useLocale, useTranslations } from "next-intl";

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

type Props = {
  slug: string;
  tableNumber: number;
  currency: string;
  categories: MenuCategory[];
};

export function MenuWithCart({ slug, tableNumber, currency, categories }: Props) {
  const t = useTranslations("Menu");
  const tErr = useTranslations("Errors");
  const locale = useLocale();
  const [cart, setCart] = useState<Record<string, number>>({});

  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function submit() {
    startTransition(async () => {
      const result = await placeOrder({
        slug,
        tableNumber,
        items: lines.map((l) => ({ id: l.id, quantity: l.quantity })),
      });
      if (result.ok) {
        setCart({});
        setMessage({ ok: true, text: t("orderSent", { ref: result.orderId.slice(-6) }) });
      } else {
        setMessage({ ok: false, text: tErr(result.error) });
      }
    });
  }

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
                  <p className="text-sm">{formatPrice(item.price, currency, locale)}</p>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    aria-label={t("removeOne", { name: item.name })}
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

      {/* One fixed bottom area: the message stacks above the cart bar, so neither covers the other. */}
      {(message || count > 0) && (
        <div className="fixed inset-x-0 bottom-0 z-10">
          {message && (
            <p
              role="alert"
              className={`p-4 text-center text-white ${message.ok ? "bg-green-600" : "bg-red-600"}`}
            >
              {message.text}
            </p>
          )}
          {count > 0 && (
            <div className="border-t bg-white p-4">
              <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
                <span>
                  {t("cartSummary", { count, total: formatPrice(total, currency, locale) })}
                </span>
                <button
                  className="rounded-lg bg-black px-4 py-2 text-white disabled:opacity-50"
                  onClick={submit}
                  disabled={pending}
                >
                  {pending ? t("sending") : t("placeOrder")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}