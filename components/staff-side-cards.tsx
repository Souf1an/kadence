"use client";

import type { ReactNode } from "react";
import { usePathname } from "@/i18n/navigation";

// Which sidebar cards show depends on the page (warm slice 2): on Service the board is already on screen,
// so "Kitchen now" gives way to "Today so far"; on Stock, "Running low" is hidden. The cards themselves
// are rendered on the server (components/staff-shell.tsx); this only picks them.
export function StaffSideCards({ slug, kitchen, today, low }: { slug: string; kitchen: ReactNode; today: ReactNode; low: ReactNode }) {
  const pathname = usePathname();
  const base = `/kitchen/${slug}`;
  const service = pathname === base;
  const stock = pathname === `${base}/inventory` || pathname.startsWith(`${base}/inventory/`);
  return (
    <div className="side-cards">
      {service ? today : kitchen}
      {!stock && low}
    </div>
  );
}
