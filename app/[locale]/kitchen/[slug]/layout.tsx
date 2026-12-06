import { Suspense } from "react";
import { StaffShell } from "@/components/staff-shell";

// One shell on every staff page (slice 2). With Cache Components, runtime data in a layout (params of
// this dynamic segment, the session) must sit in its own <Suspense> (layout.md, "With Cache Components").
// The fallback is empty: the pages show their own loading text. The shell is hidden in print (the QR sheet).
export default function StaffLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  return (
    <div className="staff-frame">
      <Suspense fallback={null}>
        <StaffShell params={params} />
      </Suspense>
      <div className="staff-main">{children}</div>
    </div>
  );
}
