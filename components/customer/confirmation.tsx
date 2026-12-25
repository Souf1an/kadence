"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { DishPhoto } from "@/components/dish-photo";

export type SentLine = { dishId: string; choiceIds: string[]; quantity: number; unitPrice: number };
type Live = { status: "PENDING" | "PREPARING" | "READY" | "SERVED" | "CANCELLED"; since: number; checkedAt: number };
// live: the last status heard, kept for a reload without a network answer.
export type SentOrder = { orderId: string; at: number; lines: SentLine[]; live?: Live };

const POLL_MS = 15_000;
const FOLLOW_MS = 45 * 60_000; // stop asking after this long
const ASK_TIMEOUT_MS = 10_000;
const TICKS = 15; // the kitchen's default target, in minutes (UX.md section 6)

// POST /api/order-status (rate limited, no-store). null: no answer this time, ask again later.
async function askStatus(body: { slug: string; tableCode: string; orderId: string }) {
  const abort = new AbortController();
  const limit = setTimeout(() => abort.abort(), ASK_TIMEOUT_MS);
  try {
    const res = await fetch("/api/order-status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store", signal: abort.signal });
    return res.ok ? ((await res.json()) as { status: Live["status"]; statusChangedAt: string | null }) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(limit);
  }
}

// The order's status, asked every 15 s while the page is visible, until it is served or cancelled; at
// once when the network or the tab comes back. A failed update keeps the last status and says so.
function useOrderStatus(slug: string, tableCode: string, order: SentOrder, remember: (live: Live) => void) {
  const [live, setLive] = useState<Live>(order.live ?? { status: "PENDING", since: order.at, checkedAt: order.at });
  const [lost, setLost] = useState(false);
  const { orderId, at } = order;
  const save = useEffectEvent(remember);
  useEffect(() => {
    let stopped = false;
    let done = false;
    let asking = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      if (stopped || done || asking) return;
      clearTimeout(timer);
      let last = Date.now() - at > FOLLOW_MS;
      if (!document.hidden) {
        asking = true;
        const r = await askStatus({ slug, tableCode, orderId });
        asking = false;
        if (stopped) return;
        setLost(!r);
        if (r) {
          const next = { status: r.status, since: r.statusChangedAt ? Date.parse(r.statusChangedAt) : at, checkedAt: Date.now() };
          setLive(next);
          save(next);
          last ||= r.status === "SERVED" || r.status === "CANCELLED";
        }
      }
      done = last;
      if (!done) timer = setTimeout(ask, POLL_MS);
    };
    const back = () => void ask();
    const gone = () => {
      if (!done) setLost(true);
    };
    window.addEventListener("online", back);
    window.addEventListener("offline", gone);
    document.addEventListener("visibilitychange", back);
    timer = setTimeout(ask, 2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("online", back);
      window.removeEventListener("offline", gone);
      document.removeEventListener("visibilitychange", back);
    };
  }, [slug, tableCode, orderId, at]);
  return { live, lost };
}

export function Confirmation({
  slug,
  tableCode,
  tableNumber,
  order,
  dishes,
  price,
  onStatus,
  onMore,
}: {
  slug: string;
  tableCode: string;
  tableNumber: number;
  order: SentOrder;
  dishes: Map<string, { name: string; thumbUrl: string | null; groups: { choices: { id: string; name: string }[] }[] }>;
  price: (c: number) => string;
  onStatus: (live: Live) => void;
  onMore: () => void;
}) {
  const t = useTranslations("Confirmation");
  const tMenu = useTranslations("Menu");
  const locale = useLocale();
  const { live, lost } = useOrderStatus(slug, tableCode, order, onStatus);
  const total = order.lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
  const clock = new Intl.DateTimeFormat(locale === "ar" ? "ar-MA" : locale, { hour: "2-digit", minute: "2-digit" });
  const time = clock.format(order.at);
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
        <p className="cg-table-line">{tMenu("table", { number: tableNumber })}</p>
      </section>

      <section className="cg-section cg-card" aria-label={t("statusLabel")}>
        <div role="status">{lost && <p className="alert alert-warning mb-3 font-medium" data-connection-lost>{t("lost", { time: clock.format(live.checkedAt) })}</p>}</div>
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
