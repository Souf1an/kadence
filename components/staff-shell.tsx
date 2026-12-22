import { unstable_rethrow } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { KeepLast } from "@/components/keep-last";
import { Link } from "@/i18n/navigation";
import { getStaffContext } from "@/lib/staff";
import { getSidebarData } from "@/lib/staff-sidebar";
import { getLocalOffsets } from "@/lib/local-time";
import { formatPrice, formatShare, formatTime } from "@/lib/format";
import { formatQuantity } from "@/lib/inventory-units";
import { isolate } from "@/lib/bidi";
import { BrandLogo } from "@/components/brand-logo";
import { SignOutButton } from "@/components/sign-out-button";
import { StaffNav } from "@/components/staff-nav";
import { StaffSideCards } from "@/components/staff-side-cards";
import { StaffTools } from "@/components/staff-tools";

// The staff shell (slice 2, UX.md section 1; warm slice 2 look), rendered by app/[locale]/kitchen/[slug]/layout.tsx
// inside <Suspense> (it reads the session). Pages keep their own authorization: when the visitor is not staff
// of this restaurant the shell renders nothing and the page redirects or 404s as before.
// - OWNER: desktop sidebar (>= 1024 px) with the nav and the cards (Kitchen now or Today so far, Running low);
//   on phones a top bar and a bottom tab bar with a More sheet.
// - KITCHEN and WAITER: one slim top bar (restaurant, role, language, theme, sign-out), no navigation.
// The demo notice is one line here instead of a block on every page.

const ICON = {
  PENDING: ["M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z", "M10 20a2 2 0 0 0 4 0"],
  PREPARING: ["M12 3c1 3 4.5 5 4.5 9.5a4.5 4.5 0 0 1-9 0c0-2.2 1-3.6 2.2-4.7 0 2 1 3.2 2.3 3.2 0-3.2-1-5.2 0-8z"],
  READY: ["M5 12.5l4.5 4.5L19 7.5"],
  warn: ["M12 4 21 20H3z", "M12 10v4", "M12 17h.01"],
} as const;

function Glyph({ name, className = "" }: { name: keyof typeof ICON; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`side-ico ${className}`} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICON[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

// The current request's time, read once on the server for the cards (a Server Component renders once).
function requestTime() {
  return new Date();
}

// A failed refresh keeps the shell as it was (a throw here would replace the whole page, board included).
export async function StaffShell({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const shell = await renderShell(slug).catch((e: { name?: string; code?: string }) => {
    unstable_rethrow(e);
    console.error("staff shell failed", { name: e?.name, code: e?.code });
    return undefined;
  });
  return <KeepLast ok={shell !== undefined}>{shell}</KeepLast>;
}

async function renderShell(slug: string) {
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
    <div className="shell-brand">
      <span className="shell-mark" aria-hidden="true">
        <BrandLogo size={22} />
      </span>
      <div className="min-w-0 leading-tight">
        <p className="truncate font-semibold">{name}</p>
        <p className="shell-role">{tRoles(staff.role)}</p>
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

  const [locale, tKitchen, tStock] = await Promise.all([getLocale(), getTranslations("Kitchen"), getTranslations("Inventory")]);
  const side = await getSidebarData(staff.restaurant.id, requestTime());
  const offset = (await getLocalOffsets([side.readAt]))(side.readAt);
  const readAt = <span className="side-at num">{formatTime(side.readAt, locale, offset)}</span>;
  const base = `/kitchen/${slug}`;

  const kitchen = (
    <section className="side-card" aria-labelledby="side-kitchen">
      <h2 id="side-kitchen" className="side-card-head">
        <span className="side-live" aria-hidden="true" />
        <span className="grow">{t("kitchenNow")}</span>
        {readAt}
      </h2>
      <dl className="side-lines">
        {(["PENDING", "PREPARING", "READY"] as const).map((s) => (
          <div key={s}>
            <dt>
              <Glyph name={s} />
              {tKitchen(`columns.${s}`)}
            </dt>
            <dd className="num">{side.kitchen[s]}</dd>
          </div>
        ))}
      </dl>
      {side.kitchen.off > 0 && (
        <p className="side-off">
          <Glyph name="warn" />
          {t("offTempo", { count: side.kitchen.off })}
        </p>
      )}
      <Link href={base} className="link side-link">
        {t("openBoard")}
      </Link>
    </section>
  );

  const today = (
    <section className="side-card" aria-labelledby="side-today">
      <h2 id="side-today" className="side-card-head">
        <span className="grow">{t("todaySoFar")}</span>
        {readAt}
      </h2>
      <dl className="side-lines">
        <div>
          <dt>{t("salesToday")}</dt>
          <dd className="num">{isolate(formatPrice(side.today.sales, staff.restaurant.currency, locale))}</dd>
        </div>
        <div>
          <dt>{t("ordersServed")}</dt>
          <dd className="num">{side.today.orders}</dd>
        </div>
        <div>
          <dt>{t("onTempo")}</dt>
          <dd className="num" dir="ltr">{side.today.onTempo === null ? "—" : formatShare(side.today.onTempo, locale)}</dd>
        </div>
      </dl>
      <Link href={`${base}/stats`} className="link side-link">
        {t("sales")}
      </Link>
    </section>
  );

  const low =
    side.low.count > 0 ? (
      <section className="side-card" aria-labelledby="side-low">
        <h2 id="side-low" className="side-card-head">
          <Glyph name="warn" className="side-warn" />
          <span className="grow">{t("runningLow")}</span>
        </h2>
        <dl className="side-lines">
          {side.low.items.map((i) => (
            <div key={i.id}>
              <dt className="min-w-0">
                <span className="truncate">{i.name}</span>
              </dt>
              <dd className="num">
                {isolate(`${formatQuantity(i.onHand, i.unit, locale)} ${tStock(`units.${i.unit}`)}`)}
              </dd>
            </div>
          ))}
        </dl>
        {side.low.count > side.low.items.length && <p className="side-more">{t("moreLow", { count: side.low.count - side.low.items.length })}</p>}
        <Link href={`${base}/inventory`} className="link side-link">
          {t("goToStock")}
        </Link>
      </section>
    ) : null;

  return (
    <>
      <aside className="shell-side">
        {brand}
        <StaffNav slug={slug} lowStock={side.low.count} variant="side" />
        <StaffSideCards slug={slug} kitchen={kitchen} today={today} low={low} />
        <div className="shell-foot">
          {demo}
          <StaffTools compact />
          <SignOutButton variant="ghost" />
        </div>
      </aside>
      <header className="shell-top">
        {brand}
        {demo}
      </header>
      <StaffNav
        slug={slug}
        lowStock={side.low.count}
        variant="tabs"
        more={
          <div className="flex flex-col items-start gap-3 border-t border-hairline pt-3">
            <StaffTools />
            <SignOutButton variant="ghost" />
          </div>
        }
      />
    </>
  );
}
