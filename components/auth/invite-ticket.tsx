import { getLocale, getTranslations } from "next-intl/server";
import type { StaffRole } from "@/app/generated/prisma/client";
import { BrandLogo } from "@/components/brand-logo";
import { getLocalOffsets } from "@/lib/local-time";
import { intlLocale } from "@/lib/format";

// The invitation as a kitchen ticket (auth slice 3, approved mockup): restaurant, role, the invited email and a date,
// with a tear-off edge. On a valid invitation, 7 ticks are the 7 days the link lasts: filled = days left, said in
// words beside them (the ticks are decorative). The only element with refraction (small, landing rule).
// Dates: in the restaurant time zone, with the offset from the database (lib/local-time.ts: Node's tz data can be
// out of date for Morocco), Latin digits.
export const INVITE_DAYS_SHOWN = 7;

export async function InviteTicket({
  kind,
  restaurant,
  role,
  email,
  date,
  daysLeft = 0,
}: {
  kind: "valid" | "expired" | "used";
  restaurant: string;
  role: StaffRole;
  email: string;
  date: Date;
  daysLeft?: number;
}) {
  const [t, tRoles, locale, offsetAt] = await Promise.all([getTranslations("Invite"), getTranslations("Roles"), getLocale(), getLocalOffsets([date])]);
  const shown = new Date(date.getTime() + offsetAt(date) * 60_000);
  const day = new Intl.DateTimeFormat(intlLocale(locale), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(shown);
  const label = kind === "expired" ? t("endedOn") : kind === "used" ? t("usedOn") : t("validUntil");
  return (
    <section className="a-ticket l-glass l-refract" aria-label={t("invitation")}>
      <p className="a-ticket-top">
        <BrandLogo size={24} />
        <span>{t("invitation")}</span>
        <span className={kind === "valid" ? "a-pill-role" : kind === "expired" ? "a-pill-role is-expired" : "a-pill-role is-used"}>
          {kind === "valid" ? tRoles(role) : kind === "expired" ? t("expired") : t("used")}
        </span>
      </p>
      <p className="a-ticket-rest" dir="auto">
        {restaurant}
      </p>
      <dl className="a-ticket-rows">
        <div>
          <dt>{t("forLabel")}</dt>
          <dd className="a-mono">
            <bdi dir="ltr">{email}</bdi>
          </dd>
        </div>
        <div>
          <dt>{label}</dt>
          <dd className="a-mono">{day}</dd>
        </div>
      </dl>
      {kind === "valid" && (
        <p className="a-days">
          <span className="a-ticks" aria-hidden="true">
            {Array.from({ length: INVITE_DAYS_SHOWN }, (_, i) => (
              <i key={i} className={i < daysLeft ? "is-on" : undefined} />
            ))}
          </span>
          <span>{t("daysLeft", { days: daysLeft })}</span>
        </p>
      )}
    </section>
  );
}
