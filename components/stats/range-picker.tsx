"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";

// Sales motion, step 4 (Dec 19): the range links, with a pill that slides to the clicked range at once.
//  - The links stay plain links to the same URLs: they work before JavaScript, and Ctrl/Cmd/Shift/middle click are the
//    browser's own (next/link only calls onNavigate for a plain click or Enter).
//  - A plain click navigates inside OUR transition, so `pending` is true exactly while that navigation is on its way, also
//    when it ends on the range already shown. The pill follows the clicked range only while pending, otherwise the server's
//    `active` one: it cannot stay stuck, and Back/Forward follow the URL. aria-current is the server's, never optimistic.
//  - After DIM_AFTER_MS of waiting, <main> gets data-range-waiting (globals.css dims the old KPI numbers).
//  - Before JavaScript the active link draws its own pill (data-on). Then .range-pill takes over at the same place: two
//    fixed round caps moved with translate and a straight middle stretched with scaleX, so no corner is ever scaled.
const DIM_AFTER_MS = 150;

export type RangeLink = { key: string; href: string; label: string };

export function RangePicker({ ranges, active, label }: { ranges: RangeLink[]; active: string; label: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [clicked, setClicked] = useState<string | null>(null);
  const selected = pending && clicked !== null ? clicked : active;
  const waiting = selected !== active;

  const nav = useRef<HTMLElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const placed = useRef(false); // a first placement (load, arrival, resize) never slides

  const place = (slide: boolean) => {
    const box = nav.current;
    const on = box?.querySelector<HTMLElement>("a[data-on]");
    if (!box || !pill.current || !on || on.offsetWidth === 0) return false;
    // offset* ignore transforms (the pressed link's scale) and are physical, so right-to-left needs nothing special.
    box.toggleAttribute("data-pill-slide", slide);
    const style = pill.current.style;
    style.setProperty("--x", `${on.offsetLeft}px`);
    style.setProperty("--y", `${on.offsetTop}px`);
    style.setProperty("--w", `${on.offsetWidth}px`);
    style.setProperty("--h", `${on.offsetHeight}px`);
    style.setProperty("--s", `${(on.offsetWidth - on.offsetHeight + 1) / 100}`); // the middle strip is 100px wide
    box.setAttribute("data-pill", "");
    return true;
  };

  // Resizes, wrapping and late fonts: place again, without sliding.
  useLayoutEffect(() => {
    const box = nav.current;
    if (!box) return;
    const observer = new ResizeObserver(() => {
      // the observer also reports once when it starts: only a real change of geometry may cut a slide short
      const on = box.querySelector<HTMLElement>("a[data-on]");
      const style = pill.current?.style;
      if (!on || !style) return;
      const same = style.getPropertyValue("--x") === `${on.offsetLeft}px` && style.getPropertyValue("--y") === `${on.offsetTop}px` && style.getPropertyValue("--w") === `${on.offsetWidth}px`;
      if (!same) place(false);
    });
    observer.observe(box);
    for (const a of box.querySelectorAll("a")) observer.observe(a);
    return () => {
      observer.disconnect();
      placed.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (place(placed.current)) placed.current = true;
  }, [selected]);

  // Back/Forward: forget the clicked range, the URL (and so `active`) decides.
  useEffect(() => {
    const onPop = () => setClicked(null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useLayoutEffect(() => {
    if (!waiting) return;
    const main = nav.current?.closest("main");
    const timer = setTimeout(() => main?.setAttribute("data-range-waiting", ""), DIM_AFTER_MS);
    return () => {
      clearTimeout(timer);
      main?.removeAttribute("data-range-waiting");
    };
  }, [waiting]);

  return (
    <nav ref={nav} aria-label={label} className="sales-ranges">
      <span ref={pill} className="range-pill" aria-hidden="true">
        <i className="range-pill-mid" />
        <i className="range-pill-left" />
        <i className="range-pill-right" />
      </span>
      {ranges.map((r) => (
        <Link
          key={r.key}
          href={r.href}
          aria-current={r.key === active ? "page" : undefined}
          data-on={r.key === selected ? "" : undefined}
          data-label={r.label}
          className="sales-range"
          onNavigate={(e) => {
            e.preventDefault();
            if (r.key === selected) return; // already shown, or already on its way: nothing to do
            setClicked(r.key);
            startTransition(() => router.push(r.href));
          }}
        >
          {r.label}
        </Link>
      ))}
    </nav>
  );
}
