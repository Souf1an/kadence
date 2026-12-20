"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { placeOrder } from "@/lib/place-order";
import { formatPrice } from "@/lib/format";
import { isolate } from "@/lib/bidi";
import { MAX_NOTE, normalizeNote } from "@/lib/order-note";
import { BrandLogo } from "@/components/brand-logo";
import { Confirmation, type SentOrder } from "@/components/customer/confirmation";
import { DishHero, DishPhoto } from "@/components/dish-photo";
import { LanguageSwitcher } from "@/components/language-switcher";
import { ThemeToggle } from "@/components/theme-toggle";

export type MenuChoice = { id: string; name: string; priceDelta: number; isAvailable: boolean };
export type MenuGroup = { id: string; name: string; required: boolean; choices: MenuChoice[] };
export type MenuDish = {
  id: string;
  name: string;
  description: string | null;
  price: number;
  orderable: boolean;
  groups: MenuGroup[];
  imageUrl: string | null;
  thumbUrl: string | null;
};
export type MenuCategory = { id: string; name: string; items: MenuDish[] };

type Props = {
  restaurantName: string;
  tableNumber: number;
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

// The sent order survives a reload or a language switch for two hours (this tab only).
const KEEP_MS = 2 * 60 * 60_000;

export function MenuWithCart({ restaurantName, tableNumber, slug, tableCode, currency, categories }: Props) {
  const t = useTranslations("Menu");
  const tErr = useTranslations("Errors");
  const tLanding = useTranslations("Landing");
  const locale = useLocale();
  const [lines, setLines] = useState<CartLine[]>([]);
  const [dialogDish, setDialogDish] = useState<MenuDish | null>(null);
  const [orderOpen, setOrderOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<SentOrder | null>(null);
  const storageKey = `kadence-order:${slug}:${tableCode}`;

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as SentOrder | null;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- storage is only readable after mount
      if (saved && Date.now() - saved.at < KEEP_MS) setSent(saved);
    } catch {}
  }, [storageKey]);

  function keep(order: SentOrder | null) {
    setSent(order);
    try {
      if (order) sessionStorage.setItem(storageKey, JSON.stringify(order));
      else sessionStorage.removeItem(storageKey);
    } catch {}
    window.scrollTo(0, 0);
  }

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
        keep({
          orderId: result.orderId,
          at: Date.now(),
          lines: lines.map((l) => ({ dishId: l.dishId, choiceIds: l.choiceIds, quantity: l.quantity, unitPrice: unitPrice(l) })),
        });
        setLines([]);
        setOrderOpen(false);
        setError(null);
      } else {
        // The cart is kept, so the customer can fix it and try again.
        setError(tErr(result.error));
        setOrderOpen(true);
      }
    });
  }

  const plainLine = (dishId: string) => lines.find((l) => l.key === lineKey(dishId, [], null));
  const inOrder = (dishId: string) => lines.filter((l) => l.dishId === dishId).reduce((s, l) => s + l.quantity, 0);

  return (
    <>
      <div className="cg-top">
        <header className="cg-glass cg-head">
          <BrandLogo size={40} className="cg-mark" />
          <div className="cg-head-text">
            <h1 className="cg-name"><bdi>{restaurantName}</bdi></h1>
            <p className="cg-table">{t("table", { number: tableNumber })}</p>
          </div>
          <LanguageSwitcher compact />
          <ThemeToggle showsNext />
        </header>
        {!sent && categories.length > 1 && <CategoryBar categories={categories} label={t("categories")} />}
      </div>

      {sent && (
        <Confirmation
          slug={slug}
          tableCode={tableCode}
          tableNumber={tableNumber}
          order={sent}
          dishes={dishes}
          price={price}
          onMore={() => keep(null)}
        />
      )}

      <div className="cg-menu" hidden={!!sent}>
        {categories.map((category) => (
          <section key={category.id} id={`cat-${category.id}`} aria-labelledby={`cat-title-${category.id}`} className="cg-section">
            <h2 id={`cat-title-${category.id}`}>{category.name}</h2>
            <ul>
              {category.items.map((item) => {
                const plain = plainLine(item.id)?.quantity ?? 0;
                const n = inOrder(item.id);
                return (
                  <li key={item.id} className="cg-row">
                    <DishPhoto src={item.thumbUrl} size={64} />
                    <div className="min-w-0">
                      {item.orderable ? (
                        <button type="button" className="cg-open" aria-haspopup="dialog" onClick={() => setDialogDish(item)}>
                          {item.name}
                        </button>
                      ) : (
                        <p className="text-[1.0625rem] font-semibold">{item.name}</p>
                      )}
                      {item.description && <p className="cg-desc">{item.description}</p>}
                      <p className="cg-price">{price(item.price)}</p>
                      {!item.orderable && <p className="badge mt-1">{t("unavailable")}</p>}
                      {item.orderable && item.groups.length > 0 && n > 0 && (
                        <p className="mt-1 text-xs font-semibold">{t("inOrder", { count: n })}</p>
                      )}
                    </div>
                    <div className="cg-act">
                      {item.orderable && item.groups.length === 0 && plain === 0 && (
                        <button type="button" aria-label={t("addOne", { name: item.name })} className="btn btn-primary" onClick={() => addLine(item.id, [], null)}>
                          {t("add")}
                        </button>
                      )}
                      {item.orderable && item.groups.length === 0 && plain > 0 && (
                        <Stepper
                          quantity={plain}
                          less={t("removeOne", { name: item.name })}
                          more={t("addOne", { name: item.name })}
                          onLess={() => changeQuantity(lineKey(item.id, [], null), -1)}
                          onMore={() => addLine(item.id, [], null)}
                        />
                      )}
                      {item.orderable && item.groups.length > 0 && (
                        <button type="button" aria-label={t("chooseFor", { name: item.name })} aria-haspopup="dialog" className="btn btn-secondary" onClick={() => setDialogDish(item)}>
                          {t("choose")}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {/* A NEW TAB on purpose: the basket lives in this page's memory, so this page must never be left. */}
      <p className="cg-legal">
        <a href={`/${locale}/privacy`} target="_blank" rel="noopener" className="cg-glass">
          {tLanding("privacyLink")}
          <span className="sr-only"> {tLanding("newTab")}</span>
        </a>
      </p>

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
          error={error}
          onQuantity={changeQuantity}
          onNote={setNote}
          onSubmit={submit}
          onClose={() => {
            setOrderOpen(false);
            setError(null);
          }}
        />
      )}

      {!sent && count > 0 && (
        <div className="cg-glass cg-cartbar">
          <p className="min-w-0 flex-1 leading-tight" aria-live="polite">
            <b>{price(total)}</b>
            <span className="text-sm text-muted">{t("items", { count })}</span>
          </p>
          <button type="button" className="btn btn-primary btn-stamped shrink-0" aria-haspopup="dialog" onClick={() => setOrderOpen(true)}>
            {t("viewOrder")}
            <Stamp d="M5 12h14M13 6l6 6-6 6" />
          </button>
        </div>
      )}
    </>
  );
}

function Stamp({ d }: { d: string }) {
  return (
    <span className="cg-stamp" aria-hidden="true">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
    </span>
  );
}

function Stepper({ quantity, less, more, onLess, onMore }: { quantity: number; less: string; more: string; onLess: () => void; onMore: () => void }) {
  return (
    <span className="cg-stepper">
      <button type="button" aria-label={less} onClick={onLess}>−</button>
      <span aria-live="polite">{quantity}</span>
      <button type="button" aria-label={more} onClick={onMore} disabled={quantity >= MAX_LINE_QUANTITY}>+</button>
    </span>
  );
}

// Jump links to the categories; the one at the top of the screen is marked.
const CATEGORY_FADE = 40; // px, as the mask in app/globals.css (.cg-cats-strip)

function CategoryBar({ categories, label }: { categories: MenuCategory[]; label: string }) {
  const [current, setCurrent] = useState(categories[0]?.id);
  useEffect(() => {
    const onScroll = () => {
      let id = categories[0]?.id;
      for (const c of categories) {
        const el = document.getElementById(`cat-${c.id}`);
        if (el && el.getBoundingClientRect().top <= 180) id = c.id;
      }
      // A short last section never reaches the top: at the end of the page it is the current one.
      if (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) id = categories[categories.length - 1]?.id;
      setCurrent(id);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [categories]);
  const strip = useRef<HTMLDivElement>(null);
  // The edge fades: on a side only while chips continue past it (physical sides, so RTL needs nothing).
  useEffect(() => {
    const bar = strip.current;
    if (!bar) return;
    const mark = () => {
      const b = bar.getBoundingClientRect();
      const links = [...bar.children].map((c) => c.getBoundingClientRect());
      bar.toggleAttribute("data-more-left", links.some((l) => l.left < b.left - 1));
      bar.toggleAttribute("data-more-right", links.some((l) => l.right > b.right + 1));
    };
    mark();
    bar.addEventListener("scroll", mark, { passive: true });
    const resized = new ResizeObserver(mark);
    resized.observe(bar);
    return () => {
      bar.removeEventListener("scroll", mark);
      resized.disconnect();
    };
  }, [categories]);
  // The active category stays clear of the fades. Scroll the strip itself, never the page.
  useEffect(() => {
    const bar = strip.current;
    const link = bar?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!bar || !link) return;
    const b = bar.getBoundingClientRect();
    const l = link.getBoundingClientRect();
    if (l.left < b.left + CATEGORY_FADE || l.right > b.right - CATEGORY_FADE) bar.scrollBy({ left: l.left + l.width / 2 - (b.left + b.width / 2) });
  }, [current]);
  return (
    <nav className="cg-glass cg-cats" aria-label={label}>
      <div ref={strip} className="cg-cats-strip">
        {categories.map((c) => (
          <a key={c.id} href={`#cat-${c.id}`} className="cg-cat" aria-current={c.id === current ? "true" : undefined}>
            {c.name}
          </a>
        ))}
      </div>
    </nav>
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

// Glass dialog (globals.css .dialog: blur, scrim backdrop, solid fallback when blur is unsupported).
const dialogClass = "dialog";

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
        className="input mt-1"
      />
      <div className="mt-1 flex justify-between gap-2 text-xs text-muted">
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
      <DishHero src={dish.imageUrl} />
      <h2 id={`${uid}-title`} className="mt-3.5 text-xl font-bold">{dish.name}</h2>
      {dish.description && <p className="text-muted">{dish.description}</p>}
      <p className="cg-price mt-1" aria-live="polite">{price(unit)}</p>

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
          <fieldset key={g.id} className="mt-4">
            <legend className="px-1 text-sm font-medium">
              {g.name}{" "}
              <span className="text-xs font-normal text-muted">
                ({g.required ? t("required") : t("optional")})
              </span>
            </legend>
            <div className="space-y-2">
              {!g.required && (
                <label className="flex min-h-11 items-center gap-2">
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
                <label key={c.id} className={`flex min-h-11 items-center gap-2 ${c.isAvailable ? "" : "text-muted"}`}>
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
                  {c.priceDelta > 0 && <span className="text-sm">{t("extra", { price: isolate(price(c.priceDelta)) })}</span>}
                  {!c.isAvailable && <span className="text-xs">({t("unavailable")})</span>}
                </label>
              ))}
            </div>
          </fieldset>
        ))}

        <NoteField id={`${uid}-note`} value={note} onChange={setNote} />

        {missing && <p className="mt-3 text-sm text-muted">{t("chooseRequired")}</p>}

        <div className="mt-4 flex gap-2.5">
          <button type="button" onClick={close} className="btn btn-secondary min-h-[3.25rem] flex-1">
            {t("cancel")}
          </button>
          <button
            type="submit"
            disabled={missing}
            className="btn btn-primary min-h-[3.25rem] flex-1"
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

  const small = "link inline-flex min-h-11 items-center text-sm";

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby={`${uid}-title`} className={dialogClass}>
      <div className="flex items-center justify-between gap-3">
        <h2 id={`${uid}-title`} className="text-lg font-semibold">{t("title")}</h2>
        <button onClick={() => ref.current?.close()} className={small}>{t("close")}</button>
      </div>

      <ul className="mt-3">
        {lines.map((line) => {
          const dish = dishes.get(line.dishId);
          if (!dish) return null;
          const choices = dish.groups.flatMap((g) =>
            g.choices.filter((c) => line.choiceIds.includes(c.id)).map((c) => ({ group: g.name, choice: c.name })));
          return (
            <li key={line.key} className="cg-line">
              <div className="flex items-start gap-3">
                <DishPhoto src={dish.thumbUrl} size={44} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{dish.name}</p>
                  {choices.map((c) => (
                    <p key={c.group} className="text-sm text-muted">{t("choice", c)}</p>
                  ))}
                  {line.note && editing?.key !== line.key && (
                    <p className="text-sm italic text-ink">
                      {t("noteShown")} <span dir="auto">{line.note}</span>
                    </p>
                  )}
                  <p className="cg-price">{price(unitPrice(line) * line.quantity)}</p>
                </div>
                <Stepper
                  quantity={line.quantity}
                  less={tMenu("removeOne", { name: dish.name })}
                  more={tMenu("addOne", { name: dish.name })}
                  onLess={() => onQuantity(line.key, -1)}
                  onMore={() => onQuantity(line.key, 1)}
                />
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

      <p className="cg-total" aria-live="polite">{t("total", { total: price(total) })}</p>
      <p className="mt-2.5 text-sm text-muted">{t("allergy")}</p>
      {error && <p role="alert" className="alert alert-error mt-3 text-center font-medium">{error}</p>}

      <button
        onClick={onSubmit}
        disabled={pending || lines.length === 0}
        data-place-order
        className="btn btn-primary btn-stamped mt-4 min-h-14 w-full"
      >
        {pending ? tMenu("sending") : tMenu("placeOrder")}
        <Stamp d="M4 12 20 4l-6 16-3-7z" />
      </button>
    </dialog>
  );
}
