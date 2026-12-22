"use client";

// Server content that could not be rendered this time (ok = false) keeps showing what it showed before,
// instead of replacing the page with the error screen.
import { useState, type ReactNode } from "react";

export function KeepLast({ ok, children }: { ok: boolean; children?: ReactNode }) {
  const [last, setLast] = useState<ReactNode>(ok ? children : null);
  if (ok && last !== children) setLast(children);
  return ok ? children : last;
}
