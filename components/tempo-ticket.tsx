"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { tempoOf, type TempoState, type TempoStep } from "@/lib/tempo";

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
// Off tempo: every tick is reached and a block continues past the stop. Decorative: the minutes and the
// state are written next to it. It reads in the direction of the page: CSS mirrors it under dir="rtl".
function Scale({ beats, filled, off }: { beats: number; filled: number; off: boolean }) {
  const step = 7;
  const w = beats * step + (off ? 18 : 4);
  return (
    <svg className="tempo-scale" width={w} height={18} viewBox={`0 0 ${w} 18`} aria-hidden="true" focusable="false">
      {Array.from({ length: beats }, (_, i) => {
        const on = i < filled;
        return <rect key={i} className={on ? "tk on" : "tk"} x={i * step} y={on ? 1 : 9} width={3} height={on ? 16 : 8} rx={1} />;
      })}
      <rect className="tk on" x={beats * step} y={0} width={3} height={18} rx={1} />
      {off && <rect className="tk on" x={beats * step + 6} y={4} width={11} height={10} rx={2} />}
    </svg>
  );
}

// State glyphs, one shape per state (never colour alone): clock = on tempo, half disc = drifting,
// triangle = off tempo. The triangle's cut takes the colour of what is behind it (--tri-cut).
function Glyph({ state }: { state: TempoState }) {
  return (
    <svg viewBox="0 0 24 24" className="tempo-glyph" aria-hidden="true" focusable="false">
      {state === "on" ? (
        <>
          <circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" strokeWidth={2} />
          <path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : state === "drift" ? (
        <>
          <circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth={2} />
          <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
        </>
      ) : (
        <>
          <path d="M12 3.5 21.5 20h-19z" fill="currentColor" />
          <path d="M12 9.5v5" className="tempo-glyph-cut" strokeWidth={2} />
          <circle cx="12" cy="17.3" r="1.1" className="tempo-glyph-dot" />
        </>
      )}
    </svg>
  );
}

// New-order beat: a ticket that first appears in New AFTER the board's first render pulses its time pill
// (CSS .ticket-beat: 1.6 s, three times; none under prefers-reduced-motion). Tickets present on load and
// tickets that move to another column never beat. The class is added on the element, outside React's
// className, and removed when the animation ends.
const seenOrders = new Set<string>();
let boardPrimed = false;
function useArrivalBeat(ref: React.RefObject<HTMLElement | null>, id: string, step: TempoStep) {
  useEffect(() => {
    const fresh = boardPrimed && step === "PENDING" && !seenOrders.has(id);
    seenOrders.add(id);
    // Every ticket of the first render runs this effect in the same commit, before the timeout fires.
    if (!boardPrimed) setTimeout(() => { boardPrimed = true; }, 0);
    const el = ref.current;
    if (!fresh || !el) return;
    const done = () => el.classList.remove("ticket-beat");
    el.classList.add("ticket-beat");
    el.addEventListener("animationend", done, { once: true });
    return () => el.removeEventListener("animationend", done);
  }, [ref, id, step]);
}

type Props = { id: string; step: TempoStep; startMs: number; serverNow: number; head: ReactNode; children: ReactNode };

/** One order ticket: `head` (table line) with the time pill, the tempo scale and state, then `children`. */
export function TempoTicket({ id, step, startMs, serverNow, head, children }: Props) {
  const t = useTranslations("Kitchen");
  const pill = useRef<HTMLParagraphElement>(null);
  useArrivalBeat(pill, id, step);
  const now = useSyncExternalStore(subscribe, () => current || serverNow, () => serverNow);
  const tm = tempoOf(step, now - startMs);
  return (
    <article className={`ticket ticket-${tm.state}`}>
      <div className="ticket-top">
        {head}
        {/* Minutes in this step, in a pill whose shape follows the state. */}
        <p ref={pill} className={`ticket-time ticket-time-${tm.state}`}>
          <Glyph state={tm.state} />
          <span className="ticket-age-n">{t("tempo.minutes", { count: tm.minutes })}</span>
        </p>
      </div>
      <Scale beats={tm.beats} filled={tm.filled} off={tm.state === "off"} />
      {tm.state !== "on" && (
        <p className="ticket-state">
          <Glyph state={tm.state} />
          {tm.state === "off" ? t("tempo.off", { count: tm.over }) : t("tempo.drift")}
        </p>
      )}
      {children}
    </article>
  );
}

/** The time pill alone (the waiter's compact "In the kitchen" rows): same clock, same states and shapes. */
export function TempoPill({ step, startMs, serverNow }: { step: TempoStep; startMs: number; serverNow: number }) {
  const t = useTranslations("Kitchen");
  const now = useSyncExternalStore(subscribe, () => current || serverNow, () => serverNow);
  const tm = tempoOf(step, now - startMs);
  return (
    <p className={`ticket-time ticket-time-${tm.state}`}>
      <Glyph state={tm.state} />
      <span className="ticket-age-n">{t("tempo.minutes", { count: tm.minutes })}</span>
      {tm.state !== "on" && <span className="sr-only">{tm.state === "off" ? t("tempo.off", { count: tm.over }) : t("tempo.drift")}</span>}
    </p>
  );
}
