import { getTranslations } from "next-intl/server";
import { countLowStock } from "@/lib/inventory-core";
import { getStaffContext } from "@/lib/staff";
import { isolate } from "@/lib/bidi";
import { KadenceMark } from "@/components/kadence-mark";
import { SignOutButton } from "@/components/sign-out-button";
import { StaffNav } from "@/components/staff-nav";
import { StaffTools } from "@/components/staff-tools";

// The staff shell (slice 2, UX.md section 1), rendered by app/[locale]/kitchen/[slug]/layout.tsx inside
// <Suspense> (it reads the session). Pages keep their own authorization: when the visitor is not staff of
// this restaurant the shell renders nothing and the page redirects or 404s as before.
// - OWNER: desktop sidebar (>= 1024 px); on phones a top bar and a bottom tab bar with a More sheet.
// - KITCHEN and WAITER: one slim top bar (restaurant, role, language, theme, sign-out), no navigation.
// The demo notice is one line here instead of a block on every page.
export async function StaffShell({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const staff = await getStaffContext(slug);
  if (staff.status !== "ok") return null;
  const [t, tRoles] = await Promise.all([getTranslations("Shell"), getTranslations("Roles")]);
  const name = isolate(staff.restaurant.name);
  const demo = staff.restaurant.isDemo ? (
    <p role="note" className="shell-demo">
      {t("demo")}
    </p>
  ) : null;
  const brand = (
    <div className="flex min-w-0 items-center gap-2.5">
      <KadenceMark size={28} />
      <div className="min-w-0 leading-tight">
        <p className="truncate font-bold">{name}</p>
        <p className="text-sm text-muted">{tRoles(staff.role)}</p>
      </div>
    </div>
  );

  if (staff.role !== "OWNER") {
    return (
      <header className="shell-bar">
        {brand}
        {demo}
        <div className="flex flex-wrap items-center gap-2">
          <StaffTools />
          <SignOutButton />
        </div>
      </header>
    );
  }

  const lowStock = await countLowStock(staff.restaurant.id);
  return (
    <>
      <aside className="shell-side">
        {brand}
        <StaffNav slug={slug} lowStock={lowStock} variant="side" />
        <div className="mt-auto flex flex-col items-start gap-3">
          {demo}
          <StaffTools compact />
          <SignOutButton />
        </div>
      </aside>
      <header className="shell-top">
        {brand}
        {demo}
      </header>
      <StaffNav
        slug={slug}
        lowStock={lowStock}
        variant="tabs"
        more={
          <div className="flex flex-col items-start gap-3 border-t border-hairline pt-3">
            <StaffTools />
            <SignOutButton />
          </div>
        }
      />
    </>
  );
}
