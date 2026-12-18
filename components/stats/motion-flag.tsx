"use client";

import { useEffect, useRef } from "react";

// Sales motion, part B (Dec 18). Marks the page's <main> with data-sales-motion once the Sales content has painted, so that
// CSS (@starting-style in globals.css) lets bars INSERTED by a range change rise from the baseline. Not set on first
// load, nor when Sales is reached from another page of the app (its bars exist before the flag does); removed when
// Sales unmounts. The flag lives on <main> (not <html>, whose attributes React may reset). Browsers without
// @starting-style ignore the rule and simply snap.
export function SalesMotionFlag() {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const main = marker.current?.closest("main") ?? null;
    let second = 0;
    // two frames: the content is committed AND painted before the flag exists
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => main?.setAttribute("data-sales-motion", ""));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      main?.removeAttribute("data-sales-motion");
    };
  }, []);
  return <span ref={marker} hidden />;
}
