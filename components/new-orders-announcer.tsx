"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ANNOUNCE_DEBOUNCE_MS, createOrderAnnouncer, type OrderAnnouncer } from "@/lib/order-announcer";

// Screen-reader announcement of NEW orders on the kitchen board: a visually hidden polite live region
// that says the translated number of new orders. Never on first load, never twice for the same order,
// one message per burst (lib/order-announcer.ts). Sighted staff are unaffected.
export function NewOrdersAnnouncer({ pendingIds }: { pendingIds: string[] }) {
  const t = useTranslations("Kitchen");
  // The announcer is created ONCE (it remembers which orders were already seen); the translator is read
  // through a ref, because its identity can change on every refresh (that would recreate the announcer
  // and make every refresh look like a "first load" that announces nothing).
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const [message, setMessage] = useState("");
  const announcer = useRef<OrderAnnouncer | null>(null);

  useEffect(() => {
    let clearTimer: number | undefined;
    const a = createOrderAnnouncer({
      debounceMs: ANNOUNCE_DEBOUNCE_MS,
      // Clear first, then set: the same text twice in a row ("1 new order") is announced again.
      announce: (count) => {
        setMessage("");
        clearTimer = window.setTimeout(() => setMessage(tRef.current("newOrdersAnnounce", { count })), 50);
      },
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (handle) => window.clearTimeout(handle as number),
    });
    announcer.current = a;
    return () => {
      a.dispose();
      window.clearTimeout(clearTimer);
      announcer.current = null;
    };
  }, []);

  // A stable key, so a re-render with the same orders does nothing. Declared after the effect above,
  // so on mount the announcer exists when this first runs (that first run is the "first load").
  const key = pendingIds.join(",");
  useEffect(() => {
    announcer.current?.update(key ? key.split(",") : []);
  }, [key]);

  return (
    <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </p>
  );
}
