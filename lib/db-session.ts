// Every database connection asks for a UTC session (owner, Dec 6, 2026). Why: @prisma/adapter-pg sends a JS
// Date as UTC wall-clock text WITHOUT an offset ("2026-02-15 01:30:00"), so wherever PostgreSQL reads it as a
// timestamptz (a `::timestamptz` cast, a timestamptz column) it uses the SESSION time zone; the same goes for
// now() / CURRENT_TIMESTAMP stored into a `timestamp` column. A server whose default is not UTC shifts those
// instants (found Dec 6: a local server on Africa/Casablanca read 01:30Z as 00:30Z).
//
// Passed as pg's `options` (the startup parameter, same as `-c timezone=UTC` on psql). Plain PostgreSQL applies
// it. The Supabase pooler (Supavisor, ports 6543 and 5432) IGNORES startup options (measured Dec 6): there the
// session time zone is the server's (UTC on dev and production), and `npm run check:tz` fails if it is not UTC.
export const PG_SESSION_OPTIONS = "-c timezone=UTC";
