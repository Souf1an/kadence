// The one time zone every restaurant uses (all are in Morocco). Day and hour bucketing for
// stats happens in the DATABASE with this zone (Postgres has current tz rules; see
// lib/stats-core.ts). Never replace it with a fixed UTC offset: Morocco's offset has changed
// several times (UTC+1 with Ramadan switches until 2026-09-20, UTC+0 since).
export const RESTAURANT_TIME_ZONE = "Africa/Casablanca";
