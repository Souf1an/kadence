"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { tempoOf, type TempoStep } from "@/lib/tempo";

// The board's clock (slice 3). ONE shared timer for every ticket, started by the first subscriber.
// Hydration uses the server's `now` (getServerSnapshot), so the first client render matches the HTML;
// after that the minutes and the state follow the device clock. The 30-second board refresh
// (KitchenLive) re-sorts the columns and resets every ticket to the server's times.
const TICK_MS = 10_000;
let current = typeof window === "undefined" ? 0 : Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    current = Date.now();
    timer = setInterval(() => {
      current = Date.now();
      listeners.forEach((l) => l());
    }, TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

// The tick scale: one tick per beat up to an end stop at the off threshold; reached ticks are tall.
// Off tempo: every tick is reached and a solid block continues past the stop. Decorative: the minutes
// and the state are written next to it.
function Scale({ beats, filled, off }: { beats: number; filled: number; off: boolean }) {
  const step = 6;
  const w = beats * step + (off ? 16 : 4);
  return (
    <svg className="tempo-scale" width={w} height={22} viewBox={`0 0 ${w} 22`} aria-hidden="true" focusable="false">
      {Array.from({ length: beats }, (_, i) => {
        const on = i < filled;
        return <rect key={i} className={on ? "tk on" : "tk"} x={i * step} y={on ? 2 : 12} width={2.5} height={on ? 18 : 8} />;
      })}
      <rect className="tk on" x={beats * step} y={0} width={2.5} height={22} />
      {off && <rect className="tk on" x={beats * step + 5} y={6} width={9} height={10} />}
    </svg>
  );
}

type Props = { step: TempoStep; startMs: number; serverNow: number; head: ReactNode; children: ReactNode };

/** One order ticket: `head` (table line), then the tempo, then `children` (items, action); all server-rendered. */
export function TempoTicket({ step, startMs, serverNow, head, children }: Props) {
  const t = useTranslations("Kitchen");
  const now = useSyncExternalStore(subscribe, () => current || serverNow, () => serverNow);
  const tm = tempoOf(step, now - startMs);
  return (
    <article className={`ticket ticket-${tm.state}`}>
      {head}
      <div className="ticket-tempo">
        <Scale beats={tm.beats} filled={tm.filled} off={tm.state === "off"} />
        <p className="ticket-age">
          {/* Minutes in this step: the number is big and tabular; the unit is part of the same text. */}
          <span className="ticket-age-n">{t("tempo.minutes", { count: tm.minutes })}</span>
        </p>
      </div>
      {tm.state !== "on" && (
        <p className="ticket-state">
          {tm.state === "off" ? (
            <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0" aria-hidden="true" focusable="false">
              <path d="M8 1.5 15 14H1z" fill="currentColor" />
              <path d="M8 6v4" className="ticket-glyph-cut" strokeWidth={1.8} />
              <circle cx="8" cy="12" r="0.9" className="ticket-glyph-dot" />
            </svg>
          ) : (
            <svg viewBox="0 0 16 16" className="h-4 w-4 shrink-0" aria-hidden="true" focusable="false">
              <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth={1.6} />
              <path d="M8 1.8a6.2 6.2 0 0 1 0 12.4z" fill="currentColor" />
            </svg>
          )}
          {tm.state === "off" ? t("tempo.off", { count: tm.over }) : t("tempo.drift")}
        </p>
      )}
      {children}
    </article>
  );
}
