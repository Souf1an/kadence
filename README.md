# Kadence

Kadence, by JC PROD: QR ordering and kitchen management for restaurants. **The product is under construction: subscriptions are not open yet.** Customers scan the QR code on their table, read the menu in French, English or Arabic and send an order; the kitchen sees it immediately on a live board and moves it through preparation to service; the owner manages the menu, dish options, tables, stock with recipes, ingredient costs and margin, sales statistics and the team. It is multi-tenant: every restaurant's data is separated in the database and in every query.

## Live demo

The demo URL will be added here after deployment. Anyone can try the live demo; there is no sign-up and no payment. The landing page offers a one-click sign-in as owner, kitchen or waiter of a shared demo restaurant ("Café Atlas") that is reset every day, plus a QR code to order as a customer.

## Features

- **Customer ordering by QR code:** one random, unguessable code per table; the menu interface in three languages, and owners can translate dish names and descriptions; dish options (for example a pasta type, with a price difference) and a free-text note per line; no app to install.
- **Live kitchen board:** New, Preparing, Ready; updates through a realtime ping, with a polling fallback; role-limited actions (the kitchen starts and finishes orders, the waiter marks them served).
- **Three languages,** with a full right-to-left layout for Arabic.
- **Owner tools:** menu and categories with translations, option groups, availability, private recipe notes for the kitchen, tables with printable QR sheets.
- **Stock and recipes:** an ingredient ledger (restock, waste, stocktake), recipes per dish and per option, automatic deduction when the kitchen starts an order (exactly once), optional hiding of dishes that are out of stock.
- **Costs and margin:** weighted average ingredient costs, cost snapshots on every consumption and waste, cost of goods, gross margin and how many orders are covered.
- **Sales statistics:** sales, orders, average order, top dishes, sales per day and per hour, in Moroccan time (`Africa/Casablanca`, the same for every restaurant).
- **Team:** invitations by single-use link for kitchen and waiter staff; roles checked on the server for every action.
- **Demo mode:** a seeded demo restaurant with public demo accounts, some actions disabled, reset daily by a cron job.
- **Light and dark themes** (follows the device until the visitor flips the light/dark switch) on a "liquid glass" design system in food colors; every token pair is checked for WCAG contrast by a script.

## Screenshots

Screenshots (light and dark themes) are listed in [docs/SCREENSHOTS.md](docs/SCREENSHOTS.md) and will live in `docs/screenshots/`.

<!--
Uncomment this gallery once the image files exist in docs/screenshots/ (see docs/SCREENSHOTS.md),
so this README never shows broken images.

| | |
|---|---|
| ![Landing page on a phone, light theme](docs/screenshots/01-landing-mobile-light.png) | ![Customer menu with the options dialog](docs/screenshots/02-customer-options-dialog.png) |
| ![Kitchen board with a highlighted note](docs/screenshots/03-kitchen-board-note.png) | ![Owner stats with cost coverage](docs/screenshots/04-owner-stats-costs.png) |
| ![Inventory page](docs/screenshots/05-inventory.png) | ![Arabic right-to-left menu, dark theme](docs/screenshots/06-menu-arabic-rtl-dark.png) |
| ![Landing page on a phone, dark theme](docs/screenshots/09-landing-mobile-dark.png) | ![Dish dialog, dark theme](docs/screenshots/10-dish-dialog-dark.png) |
-->

## Architecture overview

```
 Customer phone                         Staff (owner / kitchen / waiter)
      |                                              |
      | scans /r/<slug>/t/<table code>               | signs in (Better Auth session)
      v                                              v
 Public menu page  ---- placeOrder ----+    Kitchen board / owner pages
 (server-rendered,      (server action:|    (server components; every action
  allowlist selects)    re-reads prices|     re-checks the role per restaurant)
                        and caps from  |              ^
                        the database)  v              | router.refresh()
                               PostgreSQL (Supabase) -+
                               |  Order insert or status change
                               |  -> trigger notify_orders_changed()
                               |  -> realtime.send (empty payload)
                               +---------------------> Supabase Realtime -> board listens

 Owner tools: menu, options, tables and QR, stock ledger and recipes, costs, stats, team
 Cron jobs (Vercel): /api/keep-alive (daily), /api/demo-reset (daily)
```

The realtime message carries no data: it only tells the board to refresh, and the data then comes through authorized server code. The channel is public (the app uses Better Auth, and Supabase private channels need Supabase-issued tokens), so anyone who knows a restaurant's id can see when orders change and can send such pings; the board therefore refreshes at most once every 3 seconds and not while its tab is hidden. Private channels are the planned fix.

## Security design

What this repository actually does (details in the code comments):

- **Row-level security on every table.** The Supabase Data API is locked down; every migration that creates a table enables RLS in the same migration, and the deployment runbook checks that no table lacks it.
- **Auth route allowlist.** Only session read, email sign-in and sign-out reach Better Auth over HTTP; public sign-up and every other endpoint answer 404. Accounts are created only server-side.
- **Invitations** are random 32-byte tokens; only their SHA-256 hash is stored; they expire after 7 days and can be used once (atomic claim).
- **Server-side prices and caps.** The browser sends only dish ids, quantities, option ids and a note; the server re-reads names and prices and enforces caps per order, per table and per restaurant.
- **Private recipe notes** never reach public pages (allowlist selects, tested with probe words).
- **Throttling.** Better Auth's rate limiter (database storage) on sign-in, and our own database throttle on the one-click demo sign-in, which also checks the Origin header.
- **Client IP addresses, as stored:** the demo sign-in throttle stores only a keyed hash (HMAC-SHA256) of the IP; staff sign-in sessions store the IP and the browser user-agent; Better Auth's sign-in rate-limit table holds IPs temporarily, until Better Auth deletes them or the daily maintenance job deletes rows that have had no request for more than a day. Details: [docs/DATA-INVENTORY.md](docs/DATA-INVENTORY.md).
- **Exact money and stock math:** integer centimes, integer thousandths of a unit, BigInt for cost averages, one half-up rounding at the end.
- **Time zone in the database:** day and hour boundaries and displayed times are computed by PostgreSQL (`Africa/Casablanca`), not by the runtime's possibly outdated time-zone data.
- **No secrets in the browser:** only the Supabase publishable key and optional public contact details use `NEXT_PUBLIC_` variables; `npm run check:env` refuses secret-looking public values.

## Tech stack

Next.js 16 (App Router, Cache Components), React 19, TypeScript, Tailwind CSS 4 (design tokens in `app/globals.css`), PostgreSQL on Supabase, Prisma 7 (pg driver adapter), Better Auth, next-intl, Supabase Realtime, Vercel (hosting target).

## Run locally

**Prerequisites:** Node.js 24 (`package.json` pins `24.x`), npm, and a Supabase project for development (free tier is fine).

1. Clone the repository and install dependencies (this also runs `prisma generate`):

   ```powershell
   npm install
   ```

2. Copy `.env.example` to `.env` and fill it in with your **development** values: `DATABASE_URL` (Supabase transaction pooler, port 6543, `?pgbouncer=true`), `DIRECT_URL` (session pooler, port 5432, same project), `BETTER_AUTH_URL` (`http://localhost:3000`), `BETTER_AUTH_SECRET` (at least 32 random characters), `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `DEMO_PASSWORD` (at least 16 characters) for the demo. Check them:

   ```powershell
   npx tsx --env-file=.env scripts/check-env.ts --allow-local
   ```

3. Create the tables (applies every migration in `prisma/migrations`):

   ```powershell
   npx prisma migrate deploy
   ```

   Supabase note: the `_prisma_migrations` table needs RLS enabled once by hand in the SQL editor (`ALTER TABLE "_prisma_migrations" ENABLE ROW LEVEL SECURITY;`); a migration cannot do it.

4. Seed the demo restaurant (accounts, menu, stock and 30 days of history):

   ```powershell
   npm run demo:seed
   npm run check:demo
   ```

5. Start the development server and open http://localhost:3000:

   ```powershell
   npm run dev
   ```

   The landing page's role buttons sign you in to the demo restaurant. For your own restaurant, create an account with `scripts/create-staff.ts` and a restaurant with `scripts/bootstrap-restaurant.ts` (see the comments at the top of each file and [DEPLOY.md](DEPLOY.md) section 6).

## Scripts and tests

The test suite is run manually; there is no continuous integration (CI) yet.

| Command | What it does |
|---|---|
| `npm run dev` / `npm run build` / `npm run start` | Next.js development server, production build, production server |
| `npm run lint` · `npx tsc --noEmit` | ESLint and the TypeScript check |
| `npm run check:messages` | every translation key exists in en, fr and ar |
| `npm run check:env` | validates environment variables (names, lengths and pass/fail only; add `--allow-local` locally) |
| `npm run check:tz` | time-zone offsets: expected vs database vs Node |
| `npm run check:inventory` | read-only: stock ledger and cost replay are consistent |
| `npm run check:demo` | read-only: the demo restaurant is as expected |
| `npm run demo:seed` | resets the demo restaurant now (`-- --dry-run` writes nothing) |
| `npm run check:contrast` | WCAG contrast of every design-token pair in both themes, glass surfaces blended over the worst-case background |
| `npm run check:styles` | no hard-coded colors in any page or component (app/ and components/; only the QR fills are allowed) |
| `npx tsx scripts/test-theme.ts` | contrast math, token parser, theme head script (add `scripts/with-server.ts` for the served-HTML checks) |
| `npm run smoke` | read-only HTTP checks against a running deployment (`BASE_URL` required) |
| `npx tsx --env-file=.env scripts/test-<name>.ts` | database-level tests: `test-order-limits`, `test-tables`, `test-stats`, `test-format`, `test-inventory`, `test-options`, `test-recipes`, `test-costs`, `test-demo`, `test-landing` (throwaway data, cleaned up) |
| `npx tsx scripts/with-server.ts scripts/test-<name>.ts` | the same tests plus their HTTP checks: starts `next start` on port 3100 and always stops it (run `npm run build` first; refuses if port 3000 or 3100 is busy) |

`scripts/with-server.ts` also accepts `--server-env NAME=VALUE` (repeatable) to set a variable for the server process only; `test-landing` uses it to test the "demo unavailable" path. `test-demo`'s HTTP part needs `CRON_SECRET` set in the shell.

## Deployment

Follow [DEPLOY.md](DEPLOY.md): Vercel (Hobby) and a separate Supabase production project, migrations applied deliberately from a local machine, environment variables before the first build, post-migration database checks, cron jobs, a firewall rule and a verification checklist.

## Known limitations

- Under construction: subscriptions, billing and onboarding for real restaurants do not exist yet.
- Not deployed yet; the hosting plan must be decided before the site is public (Vercel Hobby's terms restrict commercial use, see DEPLOY.md); behavior on Vercel (client IP header, cron timing, function region) is documented but unverified.
- No payments, no order cancellation, no password reset, no email delivery of invitations (the owner shares the link).
- The demo is shared: visitors can change the demo data until the next daily reset, and the per-table order caps can block a busy demo table for a while.
- No allergen information: only a free-text note per line and a reminder to tell a member of staff.
- Every message namespace is sent to every page (labels only, no data).
- Layout, Arabic right-to-left layout and phone behavior were reviewed mostly through the generated HTML; browser and device testing is still partial.

## License

No license file is included: all rights are reserved by default. Kadence is a product of JC PROD.
