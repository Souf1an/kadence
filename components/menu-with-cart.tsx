"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { placeOrder } from "@/lib/place-order";
import { formatPrice } from "@/lib/format";
import { MAX_NOTE, normalizeNote } from "@/lib/order-note";

export type MenuChoice = { id: string; name: string; priceDelta: number; isAvailable: boolean };
export type MenuGroup = { id: string; name: string; required: boolean; choices: MenuChoice[] };
export type MenuDish = {
  id: string;
  name: string;
  description: string | null;
  price: number;
  orderable: boolean;
  groups: MenuGroup[];
};
export type MenuCategory = { id: string; name: string; items: MenuDish[] };

type Props = {
  slug: string;
  tableCode: string;
  currency: string;
  categories: MenuCategory[];
};

// One cart line = one dish with one SET of choices and one note. Kept in memory only.
type CartLine = { key: string; dishId: string; choiceIds: string[]; note: string | null; quantity: number };

const MAX_LINE_QUANTITY = 20; // the server's per-line cap (lib/place-order.ts)

function cleanNote(raw: string): string | null {
  const r = normalizeNote(raw);
  return r.ok ? r.note : raw.trim() || null; // too long: keep it; the server answers NOTE_TOO_LONG
}

function lineKey(dishId: string, choiceIds: string[], note: string | null) {
  return JSON.stringify([dishId, [...choiceIds].sort(), note]);
}

export function MenuWithCart({ slug, tableCode, currency, categories }: Props) {
  const t = useTranslations("Menu");
  const tErr = useTranslations("Errors");
  const locale = useLocale();
  const [lines, setLines] = useState<CartLine[]>([]);
  const [dialogDish, setDialogDish] = useState<MenuDish | null>(null);
  const [orderOpen, setOrderOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const dishes = new Map(categories.flatMap((c) => c.items).map((d) => [d.id, d]));
  const price = (centimes: number) => formatPrice(centimes, currency, locale);

  // Display only: the server recomputes every price from the database (lib/place-order.ts).
  function unitPrice(line: CartLine) {
    const dish = dishes.get(line.dishId);
    if (!dish) return 0;
    const deltas = dish.groups.flatMap((g) => g.choices).filter((c) => line.choiceIds.includes(c.id));
    return dish.price + deltas.reduce((sum, c) => sum + c.priceDelta, 0);
  }
  const total = lines.reduce((sum, l) => sum + unitPrice(l) * l.quantity, 0);
  const count = lines.reduce((sum, l) => sum + l.quantity, 0);

  function addLine(dishId: string, choiceIds: string[], note: string | null) {
    const key = lineKey(dishId, choiceIds, note);
    setLines((prev) =>
      prev.some((l) => l.key === key)
        ? prev.map((l) => (l.key === key ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, l.quantity + 1) } : l))
        : [...prev, { key, dishId, choiceIds: [...choiceIds].sort(), note, quantity: 1 }],
    );
  }

  function changeQuantity(key: string, delta: number) {
    setLines((prev) =>
      prev
        .map((l) => (l.key === key ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, l.quantity + delta) } : l))
        .filter((l) => l.quantity > 0),
    );
  }

  // A changed note can make the line identical to another one: they merge.
  function setNote(key: string, raw: string) {
    setLines((prev) => {
      const line = prev.find((l) => l.key === key);
      if (!line) return prev;
      const note = cleanNote(raw);
      const newKey = lineKey(line.dishId, line.choiceIds, note);
      if (newKey === key) return prev;
      const twin = prev.find((l) => l.key === newKey);
      if (twin) {
        return prev
          .filter((l) => l.key !== key)
          .map((l) => (l.key === newKey ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, l.quantity + line.quantity) } : l));
      }
      return prev.map((l) => (l.key === key ? { ...l, key: newKey, note } : l));
    });
  }

  function submit() {
    startTransition(async () => {
      const result = await placeOrder({
        slug,
        tableCode,
        items: lines.map((l) => ({
          id: l.dishId,
          quantity: l.quantity,
          choiceIds: l.choiceIds,
          ...(l.note ? { note: l.note } : {}),
        })),
      });
      if (result.ok) {
        setLines([]);
        setOrderOpen(false);
        setMessage({ ok: true, text: t("orderSent", { ref: result.orderId.slice(-6) }) });
      } else {
        // The cart is kept, so the customer can fix it and try again.
        setMessage({ ok: false, text: tErr(result.error) });
      }
    });
  }

  const plainLine = (dishId: string) => lines.find((l) => l.key === lineKey(dishId, [], null));
  const inOrder = (dishId: string) => lines.filter((l) => l.dishId === dishId).reduce((s, l) => s + l.quantity, 0);
  const round = "h-9 w-9 rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2";

  return (
    <>
      {categories.map((category) => (
        <section key={category.id} className="mt-8">
          <h2 className="text-xl font-semibold">{category.name}</h2>
          <ul className="mt-3 space-y-4">
            {category.items.map((item) => {
              const plain = plainLine(item.id)?.quantity ?? 0;
              const n = inOrder(item.id);
              return (
                <li key={item.id} className={`flex items-center justify-between gap-4 ${item.orderable ? "" : "opacity-60"}`}>
                  <div className="min-w-0">
                    <p className="font-medium">{item.name}</p>
                    {item.description && <p className="text-sm text-gray-500">{item.description}</p>}
                    <p className="text-sm">{price(item.price)}</p>
                    {!item.orderable && (
                      <p className="mt-1 inline-block rounded bg-gray-200 px-2 py-0.5 text-xs">{t("unavailable")}</p>
                    )}
                    {item.orderable && item.groups.length > 0 && n > 0 && (
                      <p className="mt-1 text-xs text-gray-600">{t("inOrder", { count: n })}</p>
                    )}
                  </div>
                  {item.orderable && item.groups.length === 0 && (
                    <div className="flex shrink-0 items-center gap-3">
                      <button
                        aria-label={t("removeOne", { name: item.name })}
                        className={round}
                        onClick={() => changeQuantity(lineKey(item.id, [], null), -1)}
                        disabled={plain === 0}
                      >
                        −
                      </button>
                      <span className="w-5 text-center" aria-live="polite">{plain}</span>
                      <button
                        aria-label={t("addOne", { name: item.name })}
                        className={round}
                        onClick={() => addLine(item.id, [], null)}
                        disabled={plain >= MAX_LINE_QUANTITY}
                      >
                        +
                      </button>
                    </div>
                  )}
                  {item.orderable && item.groups.length > 0 && (
                    <button
                      aria-label={t("addOne", { name: item.name })}
                      aria-haspopup="dialog"
                      className={`${round} shrink-0`}
                      onClick={() => setDialogDish(item)}
                    >
                      +
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {dialogDish && (
        <DishDialog
          key={dialogDish.id}
          dish={dialogDish}
          price={price}
          onAdd={(choiceIds, note) => addLine(dialogDish.id, choiceIds, note)}
          onClose={() => setDialogDish(null)}
        />
      )}

      {orderOpen && (
        <OrderDialog
          lines={lines}
          dishes={dishes}
          price={price}
          unitPrice={unitPrice}
          total={total}
          pending={pending}
          error={message && !message.ok ? message.text : null}
          onQuantity={changeQuantity}
          onNote={setNote}
          onSubmit={submit}
          onClose={() => setOrderOpen(false)}
        />
      )}

      {/* One fixed bottom area: the message stacks above the cart bar, so neither covers the other. */}
      {(message || count > 0) && (
        <div className="fixed inset-x-0 bottom-0 z-10">
          {message && (
            <p role="alert" className={`p-4 text-center text-white ${message.ok ? "bg-green-600" : "bg-red-600"}`}>
              {message.text}
            </p>
          )}
          {count > 0 && (
            <div className="border-t bg-white p-4">
              <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
                <span aria-live="polite">{t("cartSummary", { count, total: price(total) })}</span>
                <button
                  className="shrink-0 rounded-lg bg-black px-4 py-2 text-white focus-visible:outline-2 focus-visible:outline-offset-2"
                  aria-haspopup="dialog"
                  onClick={() => setOrderOpen(true)}
                >
                  {t("viewOrder")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ---- Shared: a native modal <dialog> (focus trap, Escape and RTL come from the browser) ----

// Opens the dialog as a modal once mounted. Escape and dialog.close() both fire the "close"
// event, which the dialog passes to its onClose prop.
function useShowModal(ref: React.RefObject<HTMLDialogElement | null>) {
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, [ref]);
}

const dialogClass =
  "m-auto w-[calc(100%-2rem)] max-w-md max-h-[90dvh] overflow-y-auto rounded-xl bg-white p-5 text-start shadow-xl backdrop:bg-black/50";

function NoteField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const t = useTranslations("DishDialog");
  return (
    <div className="mt-4">
      <label htmlFor={id} className="block text-sm font-medium">{t("noteLabel")}</label>
      <textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        maxLength={MAX_NOTE}
        rows={2}
        dir="auto"
        aria-describedby={`${id}-help ${id}-count`}
        className="mt-1 w-full rounded-md border px-3 py-2"
      />
      <div className="mt-1 flex justify-between gap-2 text-xs text-gray-500">
        <span id={`${id}-help`}>{t("noteHelp")}</span>
        <span id={`${id}-count`} dir="ltr">{t("noteCounter", { used: value.length, max: MAX_NOTE })}</span>
      </div>
    </div>
  );
}

// ---- The dish dialog: one radio group per option group, plus a note ----------------------

function DishDialog({
  dish,
  price,
  onAdd,
  onClose,
}: {
  dish: MenuDish;
  price: (c: number) => string;
  onAdd: (choiceIds: string[], note: string | null) => void;
  onClose: () => void;
}) {
  const t = useTranslations("DishDialog");
  const ref = useRef<HTMLDialogElement>(null);
  useShowModal(ref);
  const close = () => ref.current?.close();
  const uid = useId();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");

  const chosen = dish.groups
    .map((g) => g.choices.find((c) => c.id === picked[g.id]))
    .filter((c): c is MenuChoice => c !== undefined);
  const missing = dish.groups.some((g) => g.required && !picked[g.id]);
  // Display only; the server recomputes the price.
  const unit = dish.price + chosen.reduce((s, c) => s + c.priceDelta, 0);

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby={`${uid}-title`} className={dialogClass}>
      <h2 id={`${uid}-title`} className="text-lg font-semibold">{dish.name}</h2>
      <p className="text-sm text-gray-600">{price(dish.price)}</p>

      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (missing) return;
          onAdd(chosen.map((c) => c.id), cleanNote(note));
          close();
        }}
      >
        {dish.groups.map((g) => (
          <fieldset key={g.id} className="mt-4 rounded-lg border p-3">
            <legend className="px-1 text-sm font-medium">
              {g.name}{" "}
              <span className="text-xs font-normal text-gray-500">
                ({g.required ? t("required") : t("optional")})
              </span>
            </legend>
            <div className="space-y-2">
              {!g.required && (
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={`${uid}-${g.id}`}
                    checked={!picked[g.id]}
                    onChange={() => setPicked((p) => ({ ...p, [g.id]: "" }))}
                  />
                  {t("none")}
                </label>
              )}
              {g.choices.map((c) => (
                <label key={c.id} className={`flex items-center gap-2 ${c.isAvailable ? "" : "text-gray-400"}`}>
                  <input
                    type="radio"
                    name={`${uid}-${g.id}`}
                    value={c.id}
                    disabled={!c.isAvailable}
                    checked={picked[g.id] === c.id}
                    onChange={() => setPicked((p) => ({ ...p, [g.id]: c.id }))}
                    required={g.required}
                  />
                  <span className="flex-1">{c.name}</span>
                  {c.priceDelta > 0 && <span className="text-sm" dir="ltr">{t("extra", { price: price(c.priceDelta) })}</span>}
                  {!c.isAvailable && <span className="text-xs">({t("unavailable")})</span>}
                </label>
              ))}
            </div>
          </fieldset>
        ))}

        <NoteField id={`${uid}-note`} value={note} onChange={setNote} />

        <p className="mt-4 font-medium" aria-live="polite">{t("price", { price: price(unit) })}</p>
        {missing && <p className="mt-1 text-sm text-gray-600">{t("chooseRequired")}</p>}

        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close} className="rounded-lg border px-4 py-2 focus-visible:outline-2">
            {t("cancel")}
          </button>
          <button
            type="submit"
            disabled={missing}
            className="rounded-lg bg-black px-4 py-2 text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {t("addToOrder")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

// ---- The order dialog: lines, quantities, notes, total, place order ---------------------

function OrderDialog({
  lines,
  dishes,
  price,
  unitPrice,
  total,
  pending,
  error,
  onQuantity,
  onNote,
  onSubmit,
  onClose,
}: {
  lines: CartLine[];
  dishes: Map<string, MenuDish>;
  price: (c: number) => string;
  unitPrice: (l: CartLine) => number;
  total: number;
  pending: boolean;
  error: string | null;
  onQuantity: (key: string, delta: number) => void;
  onNote: (key: string, note: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("OrderDialog");
  const tMenu = useTranslations("Menu");
  const ref = useRef<HTMLDialogElement>(null);
  useShowModal(ref);
  const uid = useId();
  const [editing, setEditing] = useState<{ key: string; value: string } | null>(null);

  // Close automatically when the last line is removed.
  useEffect(() => {
    if (lines.length === 0) ref.current?.close();
  }, [lines.length]);

  const round = "h-8 w-8 rounded-full border focus-visible:outline-2 focus-visible:outline-offset-2";
  const small = "text-sm underline focus-visible:outline-2";

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby={`${uid}-title`} className={dialogClass}>
      <div className="flex items-center justify-between gap-3">
        <h2 id={`${uid}-title`} className="text-lg font-semibold">{t("title")}</h2>
        <button onClick={() => ref.current?.close()} className={small}>{t("close")}</button>
      </div>

      <ul className="mt-4 divide-y">
        {lines.map((line) => {
          const dish = dishes.get(line.dishId);
          if (!dish) return null;
          const choices = dish.groups.flatMap((g) =>
            g.choices.filter((c) => line.choiceIds.includes(c.id)).map((c) => ({ group: g.name, choice: c.name })));
          return (
            <li key={line.key} className="py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">{dish.name}</p>
                  {choices.map((c) => (
                    <p key={c.group} className="text-sm text-gray-600">{t("choice", c)}</p>
                  ))}
                  {line.note && editing?.key !== line.key && (
                    <p className="text-sm italic text-gray-700">
                      {t("noteShown")} <span dir="auto">{line.note}</span>
                    </p>
                  )}
                  <p className="text-sm">{price(unitPrice(line) * line.quantity)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button aria-label={tMenu("removeOne", { name: dish.name })} className={round} onClick={() => onQuantity(line.key, -1)}>
                    −
                  </button>
                  <span className="w-5 text-center" aria-live="polite">{line.quantity}</span>
                  <button
                    aria-label={tMenu("addOne", { name: dish.name })}
                    className={round}
                    onClick={() => onQuantity(line.key, 1)}
                    disabled={line.quantity >= MAX_LINE_QUANTITY}
                  >
                    +
                  </button>
                </div>
              </div>

              {editing?.key === line.key ? (
                <div>
                  <NoteField id={`${uid}-note`} value={editing.value} onChange={(value) => setEditing({ key: line.key, value })} />
                  <div className="mt-2 flex gap-3">
                    <button
                      className={small}
                      onClick={() => {
                        onNote(line.key, editing.value);
                        setEditing(null);
                      }}
                    >
                      {t("saveNote")}
                    </button>
                    <button className={small} onClick={() => setEditing(null)}>{t("cancel")}</button>
                  </div>
                </div>
              ) : (
                <div className="mt-1 flex gap-4">
                  <button className={small} onClick={() => setEditing({ key: line.key, value: line.note ?? "" })}>
                    {line.note ? t("editNote") : t("addNote")}
                  </button>
                  <button
                    className={small}
                    aria-label={t("removeLine", { name: dish.name })}
                    onClick={() => onQuantity(line.key, -line.quantity)}
                  >
                    {t("remove")}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <p className="mt-4 text-lg font-semibold" aria-live="polite">{t("total", { total: price(total) })}</p>
      <p className="mt-2 rounded-md bg-amber-50 p-2 text-sm">{t("allergy")}</p>
      {error && <p role="alert" className="mt-3 rounded-md bg-red-600 p-3 text-center text-white">{error}</p>}

      <button
        onClick={onSubmit}
        disabled={pending || lines.length === 0}
        className="mt-4 w-full rounded-lg bg-black px-4 py-3 text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        {pending ? tMenu("sending") : tMenu("placeOrder")}
      </button>
    </dialog>
  );
}
