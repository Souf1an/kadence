"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { DishPhoto } from "@/components/dish-photo";

export type SentLine = { dishId: string; choiceIds: string[]; quantity: number; unitPrice: number };
export type SentOrder = { orderId: string; at: number; lines: SentLine[] };

type Live = { status: "PENDING" | "PREPARING" | "READY" | "SERVED" | "CANCELLED"; since: number };

const POLL_MS = 15_000;
const FOLLOW_MS = 45 * 60_000; // stop asking after this long
const TICKS = 15; // the kitchen's default target, in minutes (UX.md section 6)

// POST /api/order-status (rate limited, no-store). null: no answer this time, ask again later.
async function askStatus(body: { slug: string; tableCode: string; orderId: string }) {
  try {
    const res = await fetch("/api/order-status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    return res.ok ? ((await res.json()) as { status: Live["status"]; statusChangedAt: string | null }) : null;
  } catch {
    return null;
  }
}

// The order's status, asked every 15 s while the page is visible, until it is served or cancelled.
function useOrderStatus(slug: string, tableCode: string, order: SentOrder) {
  const [live, setLive] = useState<Live>({ status: "PENDING", since: order.at });
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      if (stopped) return;
      let done = Date.now() - order.at > FOLLOW_MS;
      if (!document.hidden) {
        const r = await askStatus({ slug, tableCode, orderId: order.orderId });
        if (stopped) return;
        if (r) {
          setLive({ status: r.status, since: r.statusChangedAt ? Date.parse(r.statusChangedAt) : order.at });
          done ||= r.status === "SERVED" || r.status === "CANCELLED";
        }
      }
      if (!done) timer = setTimeout(ask, POLL_MS);
    };
    timer = setTimeout(ask, 2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [slug, tableCode, order]);
  return live;
}

export function Confirmation({
  slug,
  tableCode,
  tableNumber,
  order,
  dishes,
  price,
  onMore,
}: {
  slug: string;
  tableCode: string;
  tableNumber: number;
  order: SentOrder;
  dishes: Map<string, { name: string; thumbUrl: string | null; groups: { choices: { id: string; name: string }[] }[] }>;
  price: (c: number) => string;
  onMore: () => void;
}) {
  const t = useTranslations("Confirmation");
  const tMenu = useTranslations("Menu");
  const locale = useLocale();
  const live = useOrderStatus(slug, tableCode, order);
  const total = order.lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
  const time = new Intl.DateTimeFormat(locale === "ar" ? "ar-MA" : locale, { hour: "2-digit", minute: "2-digit" }).format(order.at);
  // 0 received, 1 preparing, 2 ready, 3 past the track (served).
  const step = { PENDING: 0, PREPARING: 1, READY: 2, SERVED: 3, CANCELLED: 0 }[live.status];
  const [now, setNow] = useState(order.at);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);
  const minutes = Math.min(TICKS, Math.max(1, Math.floor((now - live.since) / 60_000) + 1));

  const steps = [
    { word: t("received"), hint: time },
    { word: t("preparing"), hint: t("preparingHint") },
    { word: t("ready"), hint: t("readyHint") },
  ];

  return (
    <div className="cg-confirm" data-confirmation>
      <section className="cg-section cg-card">
        <div className="flex items-center gap-3.5">
          <span className="cg-check" aria-hidden="true">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
          </span>
          <div>
            {/* The one announcement of a successful order. */}
            <h2 role="status" tabIndex={-1} ref={(el) => el?.focus({ preventScroll: true })}>{t("sent")}</h2>
            <p className="text-muted">{t("sentHint")}</p>
          </div>
        </div>
        <div className="cg-ref">
          <div>
            <span className="block text-sm text-muted">{t("reference")}</span>
            <strong dir="ltr" data-order-ref>{order.orderId.slice(-6)}</strong>
          </div>
          <span className="font-semibold">{tMenu("table", { number: tableNumber })}</span>
        </div>
      </section>

      <section className="cg-section cg-card" aria-label={t("statusLabel")}>
        {live.status === "CANCELLED" ? (
          <p role="status" className="alert alert-error font-medium">{t("cancelled")}</p>
        ) : (
          <ol aria-live="polite">
            {steps.map((s, i) => {
              const state = i === 0 || i < step ? "done" : i === step ? "current" : "next";
              return (
                <li key={i} className="cg-step" data-state={state} aria-current={state === "current" ? "step" : undefined}>
                  <span className="cg-step-mark" aria-hidden="true">{state === "done" ? "✓" : i + 1}</span>
                  <div>
                    <div className="pt-1.5 text-[1.0625rem] font-semibold">
                      {s.word}
                      {state === "current" && <span className="cg-now">{t("now")}</span>}
                    </div>
                    <div className="text-sm text-muted">{s.hint}</div>
                    {state === "current" && i === 1 && (
                      <div className="cg-ticks" aria-hidden="true">
                        {Array.from({ length: TICKS }, (_, k) => <i key={k} data-on={k < minutes ? "" : undefined} />)}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="cg-section cg-card">
        <h3 className="mb-1 text-[1.0625rem] font-bold">{t("summary")}</h3>
        <ul>
          {order.lines.map((l, i) => {
            const dish = dishes.get(l.dishId);
            const choices = dish?.groups.flatMap((g) => g.choices).filter((c) => l.choiceIds.includes(c.id)).map((c) => c.name) ?? [];
            return (
              <li key={i} className="cg-line flex items-center gap-3">
                <DishPhoto src={dish?.thumbUrl} size={36} />
                <span className="min-w-0 flex-1">
                  <span className="num">{l.quantity} ×</span> {dish?.name}
                  {choices.length > 0 && <span className="block text-sm text-muted">{choices.join(", ")}</span>}
                </span>
                <span className="cg-price">{price(l.unitPrice * l.quantity)}</span>
              </li>
            );
          })}
        </ul>
        <p className="cg-total">
          <span>{t("total")}</span>
          <span className="cg-price">{price(total)}</span>
        </p>
      </section>

      <button type="button" className="btn btn-secondary cg-section min-h-[3.25rem]" onClick={onMore}>{t("more")}</button>
    </div>
  );
}
