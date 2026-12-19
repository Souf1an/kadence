"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { frameValue, finalText, isWholeAmount, moneyParts, type RollKind } from "@/lib/stats-format";
import { formatNumber } from "@/lib/format";

// Sales motion, step 3 (Dec 19): a KPI number that rolls to its new value when the range changes (owner, Dec 19: 400 ms,
// cubic ease-out, from the number ON SCREEN, so a change mid-roll continues from where it is and the last range wins).
//  - The server HTML always holds the final value (the first render is the value itself): no roll on first load, nor when
//    arriving from another page (the component is new), nor when the value is unchanged.
//  - Every frame is formatted by lib/stats-format.ts (Intl, the same as the server); the last frame is the exact final text.
//  - To or from "no value" (null, shown as a dash) it switches directly.
//  - No layout shift while rolling: invisible copies of the start and end text share the number's grid cell, so the cell
//    keeps the widest width from the first frame to the last.
//  - Screen readers get only the FINAL value (an sr-only span); the rolling digits are aria-hidden. No live region.
//  - Reduced motion (read live), a hidden tab (rAF is paused; it finishes at once) and the end of the roll all show the final value.
const DURATION_MS = 400;
type View = { v: number | null; whole: boolean };

export function Roll({ value, kind, locale, currency = "MAD" }: { value: number | null; kind: RollKind; locale: string; currency?: string }) {
  const [view, setView] = useState<View>({ v: value, whole: value !== null && isWholeAmount(value) });
  const [ghosts, setGhosts] = useState<View[] | null>(null);
  const onScreen = useRef<number | null>(value); // exact number being shown (mid-roll included)
  const target = useRef<number | null>(value);
  const raf = useRef(0);
  const finish = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    if (target.current === value) return; // unchanged: nothing to do
    target.current = value;
    cancelAnimationFrame(raf.current);
    const from = onScreen.current;
    const done = () => {
      cancelAnimationFrame(raf.current);
      finish.current = null;
      onScreen.current = value;
      setGhosts(null);
      setView({ v: value, whole: value !== null && isWholeAmount(value) });
    };
    if (from === null || value === null || from === value || document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      done();
      return;
    }
    // Frames keep stable decimals: whole units when both ends are whole amounts, else centimes.
    const whole = kind === "money" && isWholeAmount(from) && isWholeAmount(value);
    setGhosts([{ v: frameValue(kind, from, whole), whole }, { v: value, whole: isWholeAmount(value) }]);
    setView({ v: frameValue(kind, from, whole), whole });
    let t0 = 0;
    const step = (now: number) => {
      // progress stays within 0..1 whatever the frame timestamps are
      const p = Math.max(0, Math.min(1, (now - t0) / DURATION_MS));
      if (p >= 1) {
        done();
        return;
      }
      const v = from + (value - from) * (1 - Math.pow(1 - p, 3));
      onScreen.current = v;
      setView({ v: frameValue(kind, v, whole), whole });
      raf.current = requestAnimationFrame(step);
    };
    finish.current = done;
    // The clock starts on the SECOND frame, once the new range has painted: a slow paint must not become a jump in the
    // first visible step.
    raf.current = requestAnimationFrame(() => {
      raf.current = requestAnimationFrame((start) => {
        t0 = start;
        raf.current = requestAnimationFrame(step);
      });
    });
  }, [value, kind]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) finish.current?.();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(raf.current);
    };
  }, []);

  const draw = (x: View) => {
    if (x.v === null) return "—";
    if (kind === "int") return formatNumber(x.v, locale);
    if (kind === "percent") return `${x.v}%`;
    return (
      <span dir="ltr" className="kpi-money">
        {moneyParts(x.v, currency, locale, x.whole).map((p, i) =>
          p.type === "currency" ? <span key={i} className="kpi-cur">{p.value}</span> : p.type === "literal" && p.value.trim() === "" ? null : <span key={i}>{p.value}</span>,
        )}
      </span>
    );
  };

  return (
    <span className="roll" data-rolling={ghosts ? "" : undefined}>
      <span aria-hidden="true">{draw(view)}</span>
      {ghosts?.map((g, i) => (
        <span key={i} aria-hidden="true" className="roll-ghost">
          {draw(g)}
        </span>
      ))}
      <span className="sr-only">{finalText({ kind, locale, currency }, value)}</span>
    </span>
  );
}
