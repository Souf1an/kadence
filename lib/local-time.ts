// UTC offsets of the restaurant time zone, computed by the DATABASE (Postgres AT TIME ZONE),
// for displaying times with formatTime/formatDate (lib/format.ts).
//
// Why not Intl: Node bundles its own tz data (process.versions.tz). Older runtimes (tz data
// before IANA 2026c) still put Morocco on UTC+1 after 2026-09-20, when it moved to permanent
// UTC+0, and on Vercel the exact Node patch version cannot be pinned. The database's tz data
// is already the source of truth for stats; displayed times use it too. Check with
// `npm run check:tz`.
import { prisma } from "@/lib/prisma";
import { RESTAURANT_TIME_ZONE } from "@/lib/time-zone";

export type OffsetLookup = (date: Date) => number;

// One query for all distinct instants. Returns a lookup: instant -> offset in minutes.
export async function getLocalOffsets(dates: Date[]): Promise<OffsetLookup> {
  const unique = [...new Set(dates.map((d) => d.toISOString()))];
  const offsets = new Map<string, number>();
  if (unique.length > 0) {
    const rows = await prisma.$queryRaw<{ at: string; off: number }[]>`
      SELECT p.at,
             (EXTRACT(EPOCH FROM ((p.at::timestamptz AT TIME ZONE ${RESTAURANT_TIME_ZONE})
                                - (p.at::timestamptz AT TIME ZONE 'UTC'))) / 60)::int AS off
      FROM unnest(${unique}::text[]) AS p(at)`;
    for (const r of rows) offsets.set(r.at, r.off);
  }
  return (date: Date) => {
    const off = offsets.get(date.toISOString());
    if (off === undefined) throw new Error("getLocalOffsets: no offset loaded for this instant");
    return off;
  };
}
