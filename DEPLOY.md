# Deploying Kadence

A step-by-step runbook for the first production deployment: Vercel (Next.js 16) + Supabase Postgres (production project in **eu-west-1, Ireland**) + Prisma 7.

Each step is marked:

- **[Dashboard]**: you do it in a web dashboard (GitHub, Supabase, Vercel, your domain registrar).
- **[Local]**: you run it on your own machine, in **PowerShell**, from the project folder.

Plan limits and dashboard wording below were checked against the official docs on **23 Nov 2026**. Dashboards change, so if a name doesn't match, look for the closest equivalent and re-check the linked docs.

> **Golden rules for production commands**
>
> 1. Type secrets into hidden prompts (`Read-Host -AsSecureString`), never into the command line, so they stay out of your shell history.
> 2. Before any production command, run `$env:DOTENV_CONFIG_PATH = ".env.does-not-exist"`. Several tools load your **development** `.env` whenever a variable is missing, and the dev and production Supabase poolers can have the **same host name**. With this line, a forgotten variable makes the command fail instead of silently hitting the dev database.
> 3. When you are done, close the PowerShell window (or clear the variables as shown). Never put production values in `.env`.
> 4. **The local `.env` holds DEVELOPMENT values only** (all of them: `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_*`, secrets). Production values live only in **Vercel** (environment variables) and your **password manager**, and reach your machine only for one command at a time, through the `$env:` pattern above with `DOTENV_CONFIG_PATH` pointing at a missing file. `prisma.config.ts` refuses to run (except `prisma generate`) when `DATABASE_URL` and `DIRECT_URL` point at different Supabase projects; set `PRISMA_ALLOW_URL_MISMATCH=1` only if that is deliberate.
>
> **Incident, 24 Nov 2026 (why rule 4 and the guard exist):** the dev `.env` had kept the **production** `DIRECT_URL` after the production migrations. A routine `npx prisma migrate dev` for a new dev migration therefore ran against **production**. It applied only that migration (two `CREATE INDEX` statements on `OrderItem`); no data changed and nothing was reset. The indexes stay (a later `migrate deploy` would have added them anyway). The `prisma.config.ts` guard now blocks this mismatch.

---

## 0. What this deployment is: a free-tier setup for a product under construction

Kadence is presented as a **JC PROD product under construction** (live demo, subscriptions not open yet). This runbook sets it up on **Vercel Hobby** and **Supabase Free**, with test data only. That shapes the setup:

1. **Vercel Hobby is for non-commercial use only.** Vercel's [Terms of Service](https://vercel.com/legal/terms), section 4 "Hobby Plan": *"You shall only use the Services under a Hobby plan for your personal or non-commercial use."* **The landing page now presents Kadence as a commercial product of JC PROD**, so whether Hobby is allowed for it is a real question: **decide the hosting plan (Hobby, Vercel Pro or another host) BEFORE the site is made public**, and read the current terms yourself (not legal advice; not checked against Vercel since 24 Nov 2026). At the latest, the **first restaurant that pays** requires a paid plan (checklist below).
2. **Supabase Free projects pause when inactive.** Per Supabase's [Free project pausing](https://supabase.com/docs/guides/platform/free-project-pausing) page: *"Supabase pauses Free Plan projects that show low activity over a 7-day period"*, with *"A warning email roughly one week before the pause takes effect"*. *"You can restore a paused project for up to 1 year after it was paused"* (from the dashboard; (one image on Supabase's [upgrading](https://supabase.com/docs/guides/platform/upgrading) page still says "90 Days Remaining"; the text on both pages says 1 year)). The daily keep-alive cron (section 7 and section 9 step 5) is there to prevent the pause. Free also has **no automatic backups**.
3. **One function region.** Hobby allows a single region ([docs](https://vercel.com/docs/functions/configuring-functions/region)). `vercel.json` sets `dub1` (Dublin, AWS eu-west-1), the same region as the production database: that is all this app needs.
4. **One firewall rate-limit rule** on Hobby (section 8).
5. **Cron at most once a day, at an imprecise time.** Per Vercel's [cron usage and pricing](https://vercel.com/docs/cron-jobs/usage-and-pricing): Hobby crons run *"Once per day"* with *"Per-hour (±59 min)"* precision: *"a cron job configured as `0 1 * * *` (every day at 1 am) will trigger anywhere between 1:00 am and 1:59 am."* A more frequent schedule makes the **deployment fail**. Vercel also does not retry a failed cron run. Ours is `0 3 * * *` (03:00–03:59 UTC, off-peak in Morocco).
6. **A separate production Supabase project.** Never point the deployment at the development database.
7. **Better Auth rate limiting [Done in code].** Counters are stored in the database (`rateLimit` table). One check remains after the first deploy: section 9, step 4.
8. **Staff tools and the customer menu require JavaScript [Done in code].** Form posts without the `next-action` header are refused with 405 (workaround for vercel/next.js#99756; section 8b, with an optional Firewall rule as a second layer).

**What changes when a real customer arrives** (before the first paying restaurant uses it):

- [ ] **Paid hosting plan** (Vercel Pro or another host): Hobby's terms exclude commercial use.
- [ ] **Paid database plan with backups** (Supabase Pro: daily backups kept 7 days, no inactivity pausing); then the keep-alive cron is no longer needed.
- [ ] **Your own domain, set up BEFORE printing any QR code.** Every QR code contains the full URL; codes printed for `something.vercel.app` all break when you move to your own domain.

---

## 1. Pre-flight checks [Local]

```powershell
npm ci
npm run check:messages
npx tsc --noEmit
npx eslint lib app components scripts
npx tsx --env-file=.env scripts/test-tables.ts
npx tsx --env-file=.env scripts/test-order-limits.ts
npx tsx --env-file=.env scripts/test-stats.ts
npx tsx --env-file=.env scripts/test-format.ts
npm run check:tz
npm run build
npm audit --omit=dev
npm audit signatures
```

Everything must pass (`npm audit` should report 0 vulnerabilities). Stop any running dev server before `npm run build`.

**Time zone (`check:tz`).** Morocco moved to permanent UTC+0 on 2026-09-20 (IANA tz data **2026c**). The app does **not** rely on Node's tz data for displayed times: `formatTime`/`formatDate` use offsets computed by Postgres (`lib/local-time.ts`). `check:tz` compares, at fixed instants, Morocco's legal offset with the database's and with this Node's Intl:
- **FAIL (non-zero exit) only when the database offsets are wrong.** That is serious (displayed times would be wrong): stop and investigate;
- a **WARNING** (exit 0) when only this Node's own tz data is wrong (tz data before 2026c). It is not a failure: the app does not use Node's tz data for displayed times. Upgrading is still recommended, also for security patches: install the newest **24.x** (24.22.1 or later bundles tz data 2026e) with the Windows installer from nodejs.org (24.x LTS), open a new PowerShell window, and check `node -p "process.version + ' tz ' + process.versions.tz"`.

`package.json` pins `"engines": { "node": "24.x" }`, which overrides the Vercel project's Node.js setting (Vercel's default for new projects is 26.x). Vercel only lets you choose the **major** version and rolls out minor/patch updates itself, so the exact tz data of Vercel's runtime cannot be pinned (one more reason the app takes offsets from the database).

**Secret scan before the first push.** These must print nothing (no results) except `.env.example`:

```powershell
# .env files ever committed (only .env.example is allowed)
git log --all --diff-filter=A --name-only --format= | Select-String -Pattern '(^|/)\.env'

# Secret-looking strings anywhere in history (all branches)
git grep -I -n -E "sb_secret_|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.|BETTER_AUTH_SECRET=[^ ]|postgres(ql)?://[^:/ ]+:[^@ ]{6,}@" $(git rev-list --all)
```

The second command will show the placeholder examples in the vendored Prisma skill docs (`.agents/`, `.claude/`, `.windsurf/`, files `v7-postgresql.md` and `v7-cockroachdb.md`), whose "passwords" are literally `password`; each one is repeated once per commit, so expect a few hundred lines from those files only. Anything else must be investigated before pushing, and any real secret that was ever committed must be **rotated** (changed at the source), not just deleted.

---

## 2. GitHub: create a private repository and push

1. **[Dashboard]** On github.com: **New repository** → name `kadence` → **Private** → do NOT add a README, .gitignore or license (the repo already has them) → **Create repository**.
2. **[Local]** Connect and push (replace `YOUR-USER`):

   ```powershell
   git status                      # must be clean (commit or deliberately leave out HANDOFF.md first)
   git remote add origin https://github.com/YOUR-USER/kadence.git
   git push -u origin main
   ```
3. **[Dashboard]** Recommended: in the repo's **Settings → Code security**, enable **Dependabot security updates**. When reviewing its pull requests, remember: Prisma must stay on 7.x (Prisma 8 is incompatible with Better Auth's adapter).

---

## 3. Supabase: the production project [Dashboard]

1. **New project** → pick a region and **note it down**. The production project is in **eu-west-1 (West EU, Ireland)**. **Check the Supabase project's region BEFORE choosing the Vercel function region, and match them** (section 7, step 3): every database query crosses that distance. You can read the region from the pooler host in the connection string (`aws-<n>-<region>.pooler.supabase.com`) or from the project settings.
2. **Database password**: let Supabase generate a strong one and store it in your password manager immediately. It is not shown again (you can only reset it, which breaks existing connections).
3. **Connection strings**: click **Connect** at the top of the project page.
   - **Transaction pooler** (port **6543**): this is `DATABASE_URL`. Append `?pgbouncer=true` to the end.
   - **Session pooler** (port **5432**): this is `DIRECT_URL` (used only by Prisma migrate commands on your machine).
   - The user name looks like `postgres.<project-ref>`. Note the `<project-ref>`: it is how you tell dev and production apart.
   - **Password with special characters**: replace `[YOUR-PASSWORD]` in the string with the **percent-encoded** password. Supabase's docs call out reserved characters such as `&`, `#`, `?` and space; `@`, `:`, `/` and `%` must be encoded too. To encode without the password landing in your history:

     ```powershell
     $s = Read-Host "Database password" -AsSecureString
     [uri]::EscapeDataString([System.Net.NetworkCredential]::new("", $s).Password)
     ```
4. **API keys** (Project Settings → API Keys): copy the **Publishable key** (`sb_publishable_...`) and the **Project URL** (`https://<ref>.supabase.co`). Never use the **secret** key (`sb_secret_...`) or a `service_role` key anywhere in this app.

---

## 4. Apply the migrations to production [Local]

The migrations create every table, the RLS lock-down and the realtime trigger. Apply them **deliberately, once, from your machine**. Vercel never runs migrations.

**Backup first.** On a brand-new project there is nothing to lose. For every later migration: Supabase Free has no automatic backups, so export first (Supabase's docs recommend `supabase db dump` with the Supabase CLI). Write down the time.

```powershell
$env:DOTENV_CONFIG_PATH = ".env.does-not-exist"     # never fall back to the dev .env
$s = Read-Host "Production DIRECT_URL (session pooler, port 5432)" -AsSecureString
$env:DIRECT_URL = [System.Net.NetworkCredential]::new("", $s).Password

([uri]$env:DIRECT_URL).UserInfo.Split(":")[0]       # prints postgres.<project-ref>: must be the PRODUCTION ref

npx prisma migrate status                           # lists the migrations not yet applied
npx prisma migrate deploy                           # applies them, in order
npx prisma migrate status                           # must say "Database schema is up to date!"
# Note: production already has 20261124192048_add_orderitem_indexes (applied by mistake on
# 24 Nov 2026, see the incident note at the top); migrate status lists it as applied, and
# migrate deploy skips it. Every later migration goes through migrate deploy like the others.

Remove-Item Env:DIRECT_URL, Env:DOTENV_CONFIG_PATH
```

**Still dev-only (as of 27 Nov 2026), production needs `migrate deploy` for NINE migrations, applied in this order** (`migrate deploy` always applies them in folder order, oldest first):
1. `20261124223318_add_inventory_ledger`: ingredients and stock movements.
2. `20261125154436_add_dish_options`: dish option groups and choices, their translations, order-line choice snapshots and `OrderItem.note`; two CHECK constraints on `priceDelta`.
3. `20261125192932_add_recipes`: `RecipeLine`, `ChoiceRecipeLine`, `Restaurant.autoHideOutOfStock` (default false), the index `StockMovement_orderId_idx`, the enum value `CONSUMPTION`, and two CHECK constraints on `quantity`.
4. `20261125204141_add_ingredient_costs`: `Ingredient.avgCostMicro`, `StockMovement.valueCentimes` and `unitCostMicro`, `Order.costComplete` (all nullable), and five CHECK constraints (columns only, no RLS change).
5. `20261125221200_add_restaurant_is_demo`: `Restaurant.isDemo` (default false; column only).
6. `20261125230000_order_ping_skip_flag`: replaces the realtime trigger FUNCTION `notify_orders_changed()` with the same body plus an early return when the transaction-local setting `kadence.skip_order_ping` is `on` (used only by the demo reset). The trigger itself, SECURITY DEFINER, `search_path` and privileges are unchanged.
7. `20261126090000_revoke_order_ping_execute`: revokes EXECUTE on `notify_orders_changed()` from `anon`, `authenticated` and `service_role` (Supabase's default privileges grant it to them directly; `REVOKE ... FROM PUBLIC` does not remove those grants). Triggers do not check EXECUTE when they fire, so the realtime ping keeps working. Each role is checked in `pg_roles` first, so it replays on a plain shadow database.
8. `20261126221057_add_throttle_bucket`: the `ThrottleBucket` table (our own fixed-window throttle for the one-click demo sign-in `/api/demo-login`; keys are HMAC hashes, never raw IPs), RLS enabled in the same migration, CHECK `count >= 0`.
9. `20261127180000_revoke_default_function_sequence_privileges`: changes only DEFAULT privileges (`pg_default_acl`) for objects that `postgres` creates LATER in `public`: new functions no longer grant EXECUTE, and new sequences no longer grant USAGE/SELECT/UPDATE, to `anon` and `authenticated` (Supabase's defaults did). `service_role` and every EXISTING object are unchanged. Each role is checked in `pg_roles` first, so it replays on a plain shadow database.

All nine are additive or behavior-preserving (new tables, new columns with defaults or nullable, one new enum value, one function body with an opt-in early return, a privilege revoke on a trigger function, default privileges for future objects), so code that predates them keeps working. Each enables RLS on its new tables in the same migration (checked in section 5, items 3, 7, 8 and 12). Back up first (above), then run the block above once; `migrate status` lists exactly these nine before, none after. Then run the cost backfill and the demo seed below, in that order.

**Then, once, the cost backfill** (after migration 4): `scripts/backfill-costs.ts` computes each ingredient's average cost from its existing costed restocks. It never invents values for old consumption and waste movements (they stay "unknown") and never touches `Order.costComplete`. It refuses to run unless `DATABASE_URL` and `DIRECT_URL` are BOTH set and point at the same project, so set both, to the PRODUCTION values (transaction pooler and session pooler, same project ref):

```powershell
$env:DOTENV_CONFIG_PATH = ".env.does-not-exist"     # never fall back to the dev .env
$s = Read-Host "Production DATABASE_URL (transaction pooler, 6543)" -AsSecureString; $env:DATABASE_URL = [System.Net.NetworkCredential]::new("", $s).Password
$s = Read-Host "Production DIRECT_URL (session pooler, 5432)" -AsSecureString; $env:DIRECT_URL = [System.Net.NetworkCredential]::new("", $s).Password
npx tsx scripts/backfill-costs.ts --dry-run          # prints the masked project ref, counts and the ingredient names it would set
npx tsx scripts/backfill-costs.ts                    # writes; running it again must report "changed: 0"
npm run check:inventory                              # must now pass the cost replay too
Remove-Item Env:DATABASE_URL, Env:DIRECT_URL, Env:DOTENV_CONFIG_PATH
```

Check the masked ref it prints is the PRODUCTION one before the second command.

**Then, once, the demo restaurant** (after migrations 5 and 6, and after the backfill): `npm run demo:seed` creates "Café Atlas" (slug `demo`, `isDemo`), its three PUBLIC demo accounts (`owner@`, `kitchen@`, `waiter@demo.invalid`) and 30 days of history; the daily cron `/api/demo-reset` keeps it fresh afterwards. It refuses to run unless both URLs point at the same project, and refuses to touch a restaurant with slug `demo` that is not marked `isDemo`. `DEMO_PASSWORD` (at least 16 characters, its OWN value, never a reused secret; it is never shown anywhere: only the server uses it, in `/api/demo-reset` and the one-click demo sign-in `/api/demo-login`) must be the SAME value you put in Vercel (section 7):

```powershell
$env:DOTENV_CONFIG_PATH = ".env.does-not-exist"
$s = Read-Host "Production DATABASE_URL (transaction pooler, 6543)" -AsSecureString; $env:DATABASE_URL = [System.Net.NetworkCredential]::new("", $s).Password
$s = Read-Host "Production DIRECT_URL (session pooler, 5432)" -AsSecureString; $env:DIRECT_URL = [System.Net.NetworkCredential]::new("", $s).Password
$s = Read-Host "DEMO_PASSWORD (same as in Vercel)" -AsSecureString; $env:DEMO_PASSWORD = [System.Net.NetworkCredential]::new("", $s).Password
npm run demo:seed -- --dry-run     # masked project ref, what it would delete and create; writes nothing
npm run demo:seed                  # writes; prints counts and timings only (about 25 s from a home connection)
npm run check:demo                 # read-only: restaurant, accounts, memberships, table 1, ledger, trigger, 30-day history
npm run check:inventory            # the demo restaurant passes the same ledger rules
Remove-Item Env:DATABASE_URL, Env:DIRECT_URL, Env:DEMO_PASSWORD, Env:DOTENV_CONFIG_PATH
```

**Postgres version (needed by `add_recipes`):** it runs `ALTER TYPE "StockMovementType" ADD VALUE 'CONSUMPTION'` together with other statements, which needs **PostgreSQL 12 or newer** (older versions refuse `ADD VALUE` inside a transaction). The migration never *uses* the new value, which no version allows in the same transaction. Check production first, read-only, in the Supabase SQL Editor:

```sql
SELECT current_setting('server_version') AS version,
       current_setting('server_version_num')::int >= 120000 AS add_value_in_transaction_ok;
```

The second column must be `true` (dev runs 17.11).

**Rollback, honestly.** Prisma migrations are **forward-only**: there is no "down" command. If a migration is wrong, the fix is a **new** migration that undoes it, or restoring the backup (which loses everything written since). A Vercel rollback (section 10) only rolls back **code**, never the database. That is why schema changes should be backwards-compatible: add first, remove later.

---

## 5. Database checks after migrating [Dashboard: Supabase SQL Editor]

Run each block in **SQL Editor** on the **production** project.

1. **Lock the migrations table** (a migration cannot do this, so it is manual, once per project):

   ```sql
   ALTER TABLE "_prisma_migrations" ENABLE ROW LEVEL SECURITY;
   ```
2. **No grants for the public API roles.** Must return **no rows**:

   ```sql
   SELECT grantee, table_name, privilege_type
   FROM information_schema.role_table_grants
   WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated');
   ```
3. **Every table has RLS on.** Every row must show `true`:

   ```sql
   SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;
   ```
4. **The realtime trigger exists.** Must return one row:

   ```sql
   SELECT tgname FROM pg_trigger WHERE tgname = 'orders_changed_trigger';
   ```
5. **Security Advisor**: Advisors → **Security Advisor** must show no RLS warnings.
6. **Realtime public channels**: in **Realtime → Settings**, the toggle **"Allow public access to channels"** must stay **enabled** (the default). The kitchen board listens on a *public* channel that carries only an empty "something changed" ping, because Supabase private channels require Supabase Auth and this app uses Better Auth. Disabling it would silently stop live updates (the board falls back to refreshing every 30 seconds).
7. **Option price checks exist** (after `add_dish_options`). Must return **two** rows:

   ```sql
   SELECT conname FROM pg_constraint
   WHERE conname IN ('OptionChoice_priceDelta_range', 'OrderItemChoice_priceDelta_nonnegative');
   ```
8. **Recipe checks and RLS** (after `add_recipes`). The first query must return **two** rows; the second must show `true` twice; the third must return **no rows**:

   ```sql
   SELECT conname FROM pg_constraint
   WHERE conname IN ('RecipeLine_quantity_range', 'ChoiceRecipeLine_quantity_range');

   SELECT tablename, rowsecurity FROM pg_tables
   WHERE schemaname = 'public' AND tablename IN ('RecipeLine', 'ChoiceRecipeLine');

   SELECT grantee, table_name FROM information_schema.role_table_grants
   WHERE table_schema = 'public' AND table_name IN ('RecipeLine', 'ChoiceRecipeLine')
     AND grantee IN ('anon', 'authenticated');
   ```
   Then run `npm run check:inventory` against production (section 9, step 2b): it now also checks that every consumption movement belongs to its order's restaurant.
9. **Cost checks** (after `add_ingredient_costs`). The first query must return **five** rows; the second must return **no rows** (RLS and grants are unchanged by this migration; items 2 and 3 above still apply):

   ```sql
   SELECT conname FROM pg_constraint
   WHERE conname IN ('Ingredient_avgCostMicro_range', 'StockMovement_valueCentimes_range',
                     'StockMovement_unitCostMicro_range', 'StockMovement_value_pair', 'StockMovement_value_types');

   SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity;
   ```
   Run the cost backfill (section 4) BEFORE `npm run check:inventory`: until then the replay reports every ingredient that has costed restocks but no stored average yet.
10. **Demo migrations** (after `add_restaurant_is_demo` and `order_ping_skip_flag`). The first query must show `true` (the new function body); the second must return ONE row with `tgenabled` = `O` (the trigger is still attached and enabled); the third must show `false` for every restaurant until `demo:seed` runs:

   ```sql
   SELECT position('kadence.skip_order_ping' IN pg_get_functiondef('public.notify_orders_changed()'::regprocedure)) > 0 AS has_skip_flag;

   SELECT tgname, tgenabled::text FROM pg_trigger WHERE tgname = 'orders_changed_trigger';

   SELECT slug, "isDemo" FROM "Restaurant" ORDER BY slug;
   ```
11. **Trigger function privileges** (after `revoke_order_ping_execute`). Must return three rows, all with `can_execute` = `false`:

   ```sql
   SELECT rolname, has_function_privilege(rolname, 'public.notify_orders_changed()', 'EXECUTE') AS can_execute
   FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') ORDER BY rolname;
   ```
   Then place one order from a phone (section 9) and check the kitchen board updates by itself: the realtime ping still fires.
12. **Throttle table** (after `add_throttle_bucket`). The first query must return `true`, the second NO rows, the third one row (`ThrottleBucket_count_nonnegative`):

   ```sql
   SELECT relrowsecurity FROM pg_class WHERE relname = 'ThrottleBucket';

   SELECT grantee, privilege_type FROM information_schema.role_table_grants
   WHERE table_name = 'ThrottleBucket' AND grantee IN ('anon', 'authenticated');

   SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
   WHERE conrelid = '"ThrottleBucket"'::regclass AND contype = 'c';
   ```
   Rows appear only after the first demo sign-in; the daily keep-alive deletes buckets older than a day.
13. **Default privileges for future objects** (after `revoke_default_function_sequence_privileges`). Must return exactly TWO rows for owner `postgres` (types `S` = sequences and `f` = functions), and neither `acl` may contain `anon=` or `authenticated=` (expected: `postgres=…/postgres service_role=…/postgres`). Rows owned by `supabase_admin` are Supabase's own and are not changed by this migration:

   ```sql
   SELECT pg_get_userbyid(defaclrole) AS owner, defaclobjtype AS type, array_to_string(defaclacl, ' ') AS acl
   FROM pg_default_acl
   WHERE defaclnamespace = 'public'::regnamespace AND pg_get_userbyid(defaclrole) = 'postgres' AND defaclobjtype IN ('S', 'f')
   ORDER BY type;
   ```
   Items 2, 3, 4 and 11 above must give the same results as before this migration (existing objects are untouched).

---

## 6. Create the owner and the restaurant [Local]

There is no sign-up page on purpose. Create the first owner account, then the restaurant:

```powershell
$env:DOTENV_CONFIG_PATH = ".env.does-not-exist"
$s = Read-Host "Production DATABASE_URL (transaction pooler, 6543)" -AsSecureString
$env:DATABASE_URL = [System.Net.NetworkCredential]::new("", $s).Password
([uri]$env:DATABASE_URL).UserInfo.Split(":")[0]     # must be postgres.<PRODUCTION ref>

# 1. The owner account (password: at least 8 characters; typed hidden)
$env:STAFF_NAME = "Owner Name"                # display name shown in the app; required
$env:STAFF_EMAIL = "owner@example.com"
$s = Read-Host "Owner password" -AsSecureString
$env:STAFF_PASSWORD = [System.Net.NetworkCredential]::new("", $s).Password
npx tsx scripts/create-staff.ts
Remove-Item Env:STAFF_PASSWORD

# 2. The restaurant, owned by that account (prints the target host first: check it)
$env:RESTAURANT_NAME = "Chez Example"
$env:RESTAURANT_SLUG = "chez-example"        # lowercase letters, digits, hyphens; 3-40 characters
$env:RESTAURANT_CURRENCY = "MAD"
$env:OWNER_EMAIL = $env:STAFF_EMAIL
npx tsx scripts/bootstrap-restaurant.ts

Remove-Item Env:DATABASE_URL, Env:STAFF_NAME, Env:STAFF_EMAIL, Env:RESTAURANT_NAME, Env:RESTAURANT_SLUG, Env:RESTAURANT_CURRENCY, Env:OWNER_EMAIL, Env:DOTENV_CONFIG_PATH
```

`bootstrap-restaurant.ts` is safe to re-run: with the same input it changes nothing, and it refuses to touch a different existing restaurant. `create-staff.ts` refuses to run without `STAFF_NAME`.

---

## 7. Vercel: import and configure [Dashboard]

1. **Add New → Project → Import** the GitHub repository. Framework preset: **Next.js** (auto-detected). Leave the build and install commands at their defaults: `npm install` runs `postinstall` (`prisma generate`), then `npm run build`.
2. **Environment variables** (Settings → Environment Variables), scope **Production**:

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | production transaction pooler URL (6543, with `?pgbouncer=true`) |
   | `BETTER_AUTH_URL` | `https://your-domain` (the final domain, no trailing slash) |
   | `BETTER_AUTH_SECRET` | a NEW random secret, never the development one (see below) |
   | `NEXT_PUBLIC_SUPABASE_URL` | `https://<prod-ref>.supabase.co` |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | the production `sb_publishable_...` key |
   | `CRON_SECRET` | a NEW random secret, letters and digits only (see below). Vercel sends it to the keep-alive cron as `Authorization: Bearer <value>`; without it the cron gets 401 |
   | `DEMO_PASSWORD` | the password of the PUBLIC demo accounts (at least 16 characters; its own value, never `BETTER_AUTH_SECRET` or `CRON_SECRET`; `npm run check:env` checks both). The daily `/api/demo-reset` cron recreates the demo accounts with it; it must equal the value used for the one-time `demo:seed` (section 4). The one-click demo sign-in `/api/demo-login` also uses it server-side; it is never shown anywhere |
   | `NEXT_PUBLIC_CONTACT_EMAIL` | optional: contact email, shown in the Subscribe section as a mailto link with a prefilled, encoded subject and body |
   | `NEXT_PUBLIC_CONTACT_PHONE` | optional: phone number (`+`, digits, spaces, `()-`, 6 to 20 characters); the number and its `tel:` link appear only after a click on "Show phone number" (deters simple scrapers; not secret) |
   | `NEXT_PUBLIC_CONTACT_WHATSAPP` | optional: exactly `true` to also show a WhatsApp link (`https://wa.me/<digits>` with a prefilled message) after the same click; anything else hides it |
   | `NEXT_PUBLIC_PORTFOLIO_URL` | optional: https URL of the JC PROD website, shown as the "Website" link (the variable keeps its historical name) |
   | `NEXT_PUBLIC_REPO_URL` | optional: https URL of the source repository |
   | `NEXT_PUBLIC_LEGAL_URL` | optional: https URL of the legal notice (footer link, only when valid) |
   | `NEXT_PUBLIC_PRIVACY_URL` | optional: https URL of the privacy policy (footer link, only when valid) |

   `NEXT_PUBLIC_CONTACT_NAME` is no longer used (the site names only the organization, `lib/brand.ts`): do not add it; if it exists, it is ignored.

   - Do **not** add `DIRECT_URL` (only Prisma migrate commands need it, on your machine) and do **not** add `NODE_ENV` (setting it can make the install skip devDependencies and break `prisma generate`).
   - **EVERY `NEXT_PUBLIC_` value (the Supabase pair and the seven contact variables) is PUBLIC and inlined at BUILD time** (and the landing page is prerendered): add them in Vercel BEFORE the build, and redeploy after any change. An invalid or missing value is simply not shown (never a placeholder); `npm run check:env` prints a WARN for invalid ones. They are never committed (`.env.example` has the names only).
   - **All of these must exist BEFORE the first build.** The build deliberately fails if one is missing: `NEXT_PUBLIC_` values are baked into the browser code at build time, and the server values are checked at startup.
   - **Changing a variable never affects an existing deployment.** Redeploy after every change.
   - Generate the secret locally (prints a 44-character random string; paste it straight into Vercel):

     ```powershell
     $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
     ```

     For `CRON_SECRET` use hex instead (64 characters, letters and digits only, safe in an HTTP header as Vercel's docs ask):

     ```powershell
     $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString("x2") })
     ```
3. **Region**: the repo's `vercel.json` sets `"regions": ["dub1"]`. Vercel's [region table](https://vercel.com/docs/regions) lists `dub1` as **eu-west-1, Dublin, Ireland**, the same AWS region as the production Supabase project (Vercel: *"Functions should be executed in the same region as your database, or as close to it as possible"*; the default is Washington, `iad1`). If the Supabase project is ever in another region, change this to the matching Vercel code first. After the first deploy, confirm it under Settings → Functions. Hobby allows a single region.
4. **Deploy only `main` (no preview deployments).** By default every push to another branch builds a preview, and those builds **fail** here: the Preview scope has no environment variables (on purpose: previews must never get the production database). The simplest fix is Vercel's documented [`git.deploymentEnabled`](https://vercel.com/docs/project-configuration/git-configuration) setting in `vercel.json`:

   ```json
   "git": { "deploymentEnabled": { "*": false, "main": true } }
   ```

   The docs say branch names accept minimatch patterns and that *"If a branch matches multiple rules and at least one rule is `true`, a deployment will occur"*, so `main` deploys and every other branch is skipped. The docs show no main-only example, so this exact combination is inferred from those two rules: **after adding it, push a test branch once and check that no deployment starts, and that `main` still deploys.** It is not in `vercel.json` yet; add it in a normal commit before pushing any other branch. Alternative (dashboard): Settings → **Build and Deployment** → **Ignored Build Step** → "Only build production"; skipped builds then show as **Canceled** (and still count as deployments). Cron jobs run on production deployments only either way.

   If you later want previews: give the Preview scope its own variables pointing at the **development** database, with its own `BETTER_AUTH_SECRET` (sign-in on preview URLs is untested).
5. **Deploy.** Then **Settings → Domains → Add** your domain, follow the DNS instructions at your registrar, and wait for the certificate. If `BETTER_AUTH_URL` was not already the final domain, set it now and **redeploy**.

---

**Content Security Policy (not set yet).** The app has ONE inline script: the theme initializer in the `<head>` of `app/[locale]/layout.tsx` (`lib/theme.ts`, rendered through `components/inline-script.tsx`), which sets the light/dark theme before the first paint. A strict CSP (`script-src` without `'unsafe-inline'`) BLOCKS it: the page would then flash the default theme and ignore a stored choice. If you add a CSP later, give this script a nonce (Next.js guide "Content Security Policy": a per-request nonce from the proxy, read with `headers()`; note that reading headers makes pages dynamic) or allow its exact SHA-256 hash in `script-src`, and re-run `scripts/test-theme.ts`.

---

## 8. Vercel Firewall: a loose flood guard for public ordering [Dashboard]

The app already limits orders per table and per restaurant in the database. The firewall adds a **per-IP** guard against floods. Keep it **loose**: every customer in a restaurant shares one public IP.

Checked against Vercel's current docs on 24 Nov 2026 ([rate limiting](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) and the rule configuration reference):

- Project → **Firewall** → add a custom rule with a **Rate Limit** action.
- **Conditions** (both must match):
  - **Request Path** *contains* `/r/` (covers `/r/...` and `/en|fr|ar/r/...`; ordering is a server action, which POSTs to the **page URL**, not to `/api`);
  - **AND Method** *equals* `POST`.
- **Rate limit settings**: algorithm **Fixed Window**; **Time Window** 600 s (10 min); **Request Limit** 60; **key**: IP.
- **Action**: start with **Log**. Watch the Firewall **traffic** view for a day or two; if real ordering stays well below the limit, switch the action to **429**.
- **Changes only take effect after Review Changes → Publish.** Saving a rule without publishing does nothing.
- Optional extra condition: **Server Action Name**. Documented, not verified for our action names; leave it out unless you check what name Vercel sees for the order action.
- Hobby limits: **1** rate-limit rule (out of 3 custom rules), so this is the only one; time window 10 s to 10 min; keys **IP** and **JA4**; **counters are per region**, so the limit can be slightly exceeded.
- **Never read client IPs in application code** unless the app runs behind Vercel (which overwrites `x-forwarded-for`); anywhere else that header can be forged.
- **The one-click demo sign-in `POST /api/demo-login` is a good candidate for the same flood guard.** The app already throttles it in the database (5 per minute per client, keyed by an HMAC of the IP; 10 per minute for clients without a single trustworthy address; 30 per minute in total; `lib/throttle.ts`), and the firewall would stop floods before they reach a function. Hobby allows only ONE rate-limit rule, so this means widening the existing rule rather than adding one: an extra condition group **Request Path** *equals* `/api/demo-login` AND **Method** *equals* `POST`, combined with OR with the ordering conditions. Whether Hobby's rule editor offers OR between condition groups was NOT checked; if it does not, keep the ordering rule as it is (the in-app throttle still applies).
- The app reads `x-forwarded-for` in exactly one place, the demo sign-in throttle: it trusts the header only when it holds exactly ONE address (Vercel's docs: "we currently overwrite the X-Forwarded-For header and do not forward external IPs"); otherwise the request shares the `unknown` bucket. Raw IPs are never stored or logged (`ThrottleBucket.key` holds only the hash).

## 8b. Form posts without JavaScript: the guard, and a Firewall rule as a second layer [Done in code / Dashboard]

**Why.** Workaround for [vercel/next.js#99756](https://github.com/vercel/next.js/issues/99756) on Next.js 16.4.x with Cache Components: all restaurants' pages of one route share ONE cached page shell; a successful action that revalidates it makes it stale, and a form posted WITHOUT JavaScript (no `next-action` header) to that route then never gets a response; it runs until the function time limit, for every restaurant (HANDOFF section 9l). The demo owner account is public (one-click sign-in), so anyone could arm the shell and send such posts: resource abuse on a free plan.

**Layer 1, in code (always on, no switch):** `proxy.ts` runs `lib/action-post-guard.ts` before next-intl and answers every `POST` to a page route WITHOUT the `next-action` header with **405** `Allow: GET, HEAD`, `Cache-Control: no-store`, body `JavaScript is required for this action.` (no redirect). `/api/*`, `/_next/*`, `/_vercel/*`, files with a dot and `/__*` are not affected; GET, HEAD and OPTIONS are unchanged. Browsers with JavaScript always send the header (React intercepts the submit and Next's `callServer` fetch sets it), so **staff tools and the customer menu require JavaScript**; a form submitted before the page has finished loading its scripts also gets the 405 page (rare; reloading fixes it). Tests: `scripts/test-action-post-guard.ts` (unit; through `scripts/with-server.ts` also HTTP) and `scripts/probe-action-hang.ts` (exits 0 with the guard).

**Layer 2, Vercel Firewall (optional, stops the request before any function runs):** Project → Firewall → custom rule, action **Deny**:
- **Method** *equals* `POST`
- AND **Request Path** *matches regex* `^/(en|fr|ar)/(kitchen|invite|r)(/|$)` (staff pages, invitations, customer menus)
- AND **Request Header** `next-action` **does not exist**.
Vercel's current docs (CLI firewall reference, checked 28 Nov 2026) list the header operators `ex` (exists) and `nex` (does not exist), with `key` for the header name and an optional `neg`; their own example is "requests without an Authorization header": `{"type":"header","op":"ex","key":"Authorization","neg":true}`. So "absent" IS expressible: `{"type":"header","op":"nex","key":"next-action"}`. Whether the dashboard editor labels it "does not exist" or "is missing" was not checked (the CLI `vercel firewall rules add --condition ...` takes the JSON form). Hobby allows **3 custom rules in total** (1 of them a rate-limit rule, section 8, already used by the ordering guard), so this rule takes the second slot. Start with **Log** for a day, then **Deny**. The in-code guard stays either way.

**When to remove the guard.** Only after a STABLE Next.js release contains PR #100740 ("Render complete HTML documents after MPA Server Actions"; on 28 Nov 2026 it is only in the 16.5 canaries, not in 16.4.6): upgrade in a throwaway copy, remove the guard THERE, build, and run `npx tsx scripts/with-server.ts scripts/probe-action-hang.ts`. It exits 1 while the bug exists. Only if it exits 0 without the guard (and the default scenarios c, d, e show no hang) may the guard be removed from the real app; keep the Firewall rule until then too.

---

## 9. Verify the deployment

1. **[Local] Environment values**, with the production values typed into hidden prompts (repeat the `Read-Host` lines for each variable; `check:env` prints only names, lengths and pass/fail):

   ```powershell
   $env:DOTENV_CONFIG_PATH = ".env.does-not-exist"
   $s = Read-Host "DATABASE_URL" -AsSecureString;  $env:DATABASE_URL = [System.Net.NetworkCredential]::new("", $s).Password
   $s = Read-Host "DIRECT_URL" -AsSecureString;    $env:DIRECT_URL = [System.Net.NetworkCredential]::new("", $s).Password
   $s = Read-Host "BETTER_AUTH_SECRET" -AsSecureString; $env:BETTER_AUTH_SECRET = [System.Net.NetworkCredential]::new("", $s).Password
   $s = Read-Host "CRON_SECRET" -AsSecureString;   $env:CRON_SECRET = [System.Net.NetworkCredential]::new("", $s).Password
   $env:BETTER_AUTH_URL = "https://your-domain"
   $env:NEXT_PUBLIC_SUPABASE_URL = "https://<prod-ref>.supabase.co"
   $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_..."
   npm run check:env
   Remove-Item Env:DATABASE_URL, Env:DIRECT_URL, Env:BETTER_AUTH_SECRET, Env:CRON_SECRET, Env:BETTER_AUTH_URL, Env:NEXT_PUBLIC_SUPABASE_URL, Env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, Env:DOTENV_CONFIG_PATH
   ```
2. **[Local] Smoke test** (read-only; its one POST is designed to be rejected):

   ```powershell
   $env:BASE_URL = "https://your-domain"
   npm run smoke                                   # basic checks
   # After creating tables (step 3 below): copy a table's code from the Tables page "Open link" URL
   $env:SLUG = "chez-example"; $env:TABLE_CODE = "<code>"; $env:RECIPE_PROBE = "<a word from a private recipe>"
   npm run smoke                                   # adds the menu and leak checks
   Remove-Item Env:BASE_URL, Env:SLUG, Env:TABLE_CODE, Env:RECIPE_PROBE
   ```

   With Cache Components, "not found" and "redirect to sign-in" are often streamed inside a 200 response rather than sent as a 404 or 3xx status; the smoke test accepts both forms.
2b. **[Local] Time zone and stock ledger against the PRODUCTION database** (both read-only: `SELECT` only; displayed times use the production Postgres's tz data, which can differ from the dev project's):

   ```powershell
   $env:DOTENV_CONFIG_PATH = ".env.does-not-exist"
   $s = Read-Host "Production DATABASE_URL" -AsSecureString; $env:DATABASE_URL = [System.Net.NetworkCredential]::new("", $s).Password
   npm run check:tz            # must exit 0 (database offsets correct); a Node tz WARNING here concerns only your local Node
   npm run check:inventory     # must exit 0: every ingredient's stock equals the sum of its movements
   npm run check:db-size       # must exit 0: database size under the fail threshold (read-only; see section 10b)
   Remove-Item Env:DATABASE_URL, Env:DOTENV_CONFIG_PATH
   ```

   This is as close to production as it gets locally: it checks the production database's tz rules, and the Intl column checks your local Node, not Vercel's. To see Vercel's own runtime (informational only; the app does not depend on its tz data), Vercel's docs say to run `node -v` in the build command or log `process.version` inside a function.
3. **[By hand]**
   - Sign in as the owner. Add tables on the **Tables** page.
   - Open the print sheet: there must be **no red warning** (it appears while `BETTER_AUTH_URL` is localhost, a private address or plain http). Print one QR.
   - **Scan it with a phone on mobile data (Wi-Fi off)**: it must open the menu for that table.
   - Place an order from the phone and watch it appear on the kitchen board **on a second device** without reloading (the realtime ping).
   - Open an Arabic page (`/ar/...`): right-to-left layout, Arabic font.
   - Invite a staff member and accept the invite in a private window.
4. **[Dashboard] Better Auth sees real client IPs** (after at least one sign-in on the production domain):
   - Vercel → project → **Logs**: search for `could not determine a client IP`. It must **not** appear. Better Auth logs it once per server instance when it falls back to one shared counter per path, which would let one person block everyone's sign-in for 10 s. If it appears, do not guess a fix: read section 11 first.
   - Supabase → **SQL Editor** (production):

     ```sql
     SELECT split_part(key, '|', 2) AS path, (split_part(key, '|', 1) = 'no-trusted-ip') AS shared_bucket, count
     FROM "rateLimit" ORDER BY "lastRequest" DESC LIMIT 10;
     ```

     Every `shared_bucket` must be `false`. The query hides the IP part of the key (it is personal data; Better Auth deletes old rows only when a later request opens a new window, and the daily keep-alive deletes rows with no request for more than a day, `lib/rate-limit-cleanup.ts`).
5. **Verify the keep-alive cron.**
   - **[Dashboard]** Vercel → project → **Settings → Cron Jobs**: the job `/api/keep-alive` with schedule `0 3 * * *` is listed and enabled. (Cron jobs run on **production** deployments only.)
   - **[Local] Trigger it once by hand** with the secret typed hidden (the output is only the status and `{"ok":true}`):

     ```powershell
     $s = Read-Host "CRON_SECRET" -AsSecureString
     $h = @{ Authorization = "Bearer " + [System.Net.NetworkCredential]::new("", $s).Password }
     (Invoke-WebRequest -UseBasicParsing -Uri "https://your-domain/api/keep-alive" -Headers $h).Content   # must print {"ok":true}
     Remove-Variable s, h
     ```

     Without the header it must answer **401** (the smoke test checks this). A **500** means the database query failed: Vercel's logs then show `keep-alive failed` with an error name and code only.
   - **[Dashboard] Logs**: Vercel → project → **Logs**, filter on `/api/keep-alive`: your manual call, and from the next day one run between 03:00 and 03:59 UTC, each with status 200. Vercel does not retry failed runs, so check this again after a few days.
   - **After one week**: Supabase must **not** have sent a "project will be paused" warning email, and the project must still show as active in the dashboard.
   - **The demo-reset cron** (`/api/demo-reset`, `0 6 * * *`): listed and enabled next to keep-alive. Vercel Hobby allows 100 cron jobs per project but each at most once a day, and only accurate to the hour (it fires anywhere between 06:00 and 06:59 UTC), so the two jobs are three hours apart. Trigger it once by hand like keep-alive (same snippet with `/api/demo-reset`; it takes about half a minute and must print `{"ok":true}`); without the header it answers **401** (the smoke test checks this). Then `npm run check:demo` against production (section 4 pattern) must pass, and in the logs `/api/demo-reset` must show one run a day with status 200. A `demo-reset failed` line names the error only (for example `DemoGuardError` if a non-demo restaurant took the slug `demo`).
   - **Sign in as each demo account on the deployed site** (`owner@demo.invalid`, `kitchen@demo.invalid`, `waiter@demo.invalid` with `DEMO_PASSWORD`): the owner sees the menu editor, stats, inventory, tables and team with the blue demo banner; kitchen and waiter see the board (with the banner) and get "not found" on the owner pages; regenerating or deleting a table and creating an invitation answer "This action is disabled in the demo." Note: right after the 06:00 reset the "today" stats are nearly empty (the cafe opens at 10:00): that is expected.
   - **The landing page and its demo buttons** (`https://your-domain/en`, `/fr`, `/ar`): each answers without an error; the Arabic page is right-to-left. Click each role button once (in a private window each time, so the sessions do not mix): **Owner** must land on `/<locale>/kitchen/demo/stats`, **Kitchen** and **Waiter** on `/<locale>/kitchen/demo`, signed in, with the demo banner. The QR code must open the demo menu of table 1 when scanned with a phone, and the text under it must show the real domain (it comes from `BETTER_AUTH_URL` at build time). Check both themes with the light/dark switch in the header and that the choice survives a reload. The contact items you set must appear in the Subscribe section (email as a mailto with a prefilled subject), the phone, its tel: link and WhatsApp (when enabled) only after the click, and the legal and privacy links in the footer when set. No page may say "portfolio". Clicking a role button more than 5 times within a minute must show "Too many demo sign-ins right now" (the in-app throttle). The smoke test checks the landing pages (3 forms each) and that `GET /api/demo-login` answers 405.
   - **This is an inference, not a documented guarantee:** Supabase says it pauses projects with *"too few user queries"* and that *"a few user requests to the database each day over the previous week is enough"*. That one Prisma query a day through the pooler counts as that activity is my reading of those sentences; Supabase does not define exactly what counts. The one-week check above is what confirms it. If a warning arrives anyway, open the project in the Supabase dashboard (which the docs list as activity) and revisit this.

6. **Cookies, headers, runtime and the realtime ping on the deployed domain** (all over **https**; locally, over plain http, the cookie has no `Secure` flag and no HSTS is sent, so these can only be checked here):
   - **[Browser] Session cookie:** sign in as a staff member, then DevTools → Application → Cookies → `https://your-domain`. The session cookie must be named **`__Secure-better-auth.session_token`** and show **Secure** ✓, **HttpOnly** ✓, **SameSite Lax**, **Path /**, an expiry about 7 days ahead. Better Auth 1.7.25 adds the `__Secure-` prefix and the `Secure` flag when its base URL is https; a cookie without them means `BETTER_AUTH_URL` is not the https domain: fix it before going further.
   - **[Local] Security headers** (`curl.exe`, not PowerShell's `curl` alias; prints headers only):

     ```powershell
     curl.exe -sI https://your-domain/en
     curl.exe -sI https://your-domain/en/invite/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
     ```

     Both must show `strict-transport-security` (Vercel adds it on custom domains, `max-age=63072000`, per Vercel's "Encryption" docs; the app does not set it), `x-content-type-options: nosniff`, `x-frame-options: DENY`, `content-security-policy: frame-ancestors 'none'`, `permissions-policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`, and **no** `x-powered-by`. `referrer-policy` must be `strict-origin-when-cross-origin` on `/en` and `no-referrer` on the invite path (and on `/en/r/<slug>/t/<code>`). Locally, `PROBE_EXPECT=after npx tsx scripts/with-server.ts scripts/probe-http.ts` checks all of these except HSTS.
   - **[Dashboard] Node.js runtime:** Vercel → project → **Settings → Build and Deployment → Node.js Version** must be **24.x** (`engines` in package.json pins it too). To see the exact version once, Vercel's docs say to run `node -v` in the build command (temporarily set it to `node -v && npm run build`, read the build log, then set it back). `npm run check:tz` recommends **24.22.1 or later** (the Morocco time-zone change of 2026-09-20); an older runtime only affects `Intl`, which the app does not use for displayed times (they come from the database's offsets, see 2b), so note the version and the warning status here rather than treating it as a failure.
   - **[By hand] Realtime ping behind the throttle:** with the kitchen board open on one device, place an order from a phone: it must appear within about 3 seconds without reloading (the first ping refreshes at once). Place two orders a second apart: both appear, and the board refreshes at most once every 3 seconds (`lib/refresh-throttle.ts`). Switch to another tab, place an order, come back: the board refreshes once when it becomes visible. If nothing appears within 30 seconds, the realtime ping is not arriving (the 30-second polling fallback still shows it): check section 5, item 6 (Realtime public access).

---

## 10. When something breaks

- **Roll back the code**: Vercel → Deployments → a previous good deployment → **Instant Rollback**. Hobby can roll back only to the **immediately previous** deployment. A rollback does **not** change environment variables and does **not** touch the database. Afterwards, automatic promotion of new deployments is paused: re-enable it from the deployment's menu once fixed.
- **Logs**: Vercel → project → **Logs** (runtime logs). The app logs failures with clear prefixes, for example `placeOrder failed`, `placeOrder limit hit` (a table hit an order cap), `table action failed`, `createInvite failed`, `acceptInvite failed`, `advanceOrder failed`, `keep-alive failed`, and Better Auth's `[Better Auth]` warnings. A sign-in answered with **429** `Too many requests` is Better Auth's rate limit (3 sign-in attempts per 10 s per IP); the user just waits a few seconds (`X-Retry-After` says how many). A `Missing environment variable ...` error means a variable is unset in that environment.
- **Supabase**: Logs and the **Security Advisor**.
- **"The demo is being reset" or slow requests around the daily reset (06:00 to 07:00 UTC): accepted risk.** While the demo reset runs (about half a minute), demo writes wait for it. A write that reaches the restaurant gate holds one database connection for at most about 3.5 s and then answers DEMO_RESETTING (the gate's wait is capped by a 3.5 s statement timeout: PostgreSQL applies its lock timeout to each lock acquisition attempt separately, so a lock timeout alone allowed about 6 s); a few single-statement demo writes (toggling availability or auto-hide, editing an ingredient or a recipe line, moving an order on) are not gated and hold one connection until the reset commits (25 to 60 s measured from a home connection; unmeasured on Vercel). Each server instance has a pool of 10 connections, so the risk depends on concurrency, not latency: about 10 concurrent ungated demo writes during a reset can occupy one instance's whole pool until the reset ends, and other requests on that instance (real restaurants included, if they share the deployment) wait for a connection. Even gated writes saturate the pool in a burst larger than the pool: reproduced 6 of 6 when overlap is forced; second-wave writes wait for the first wave's connections (each pinned for up to the 3 s gate), then wait up to 3 s themselves, so such a burst takes about two gate waits (about 6 s even at production latency); under saturation even trivial statements took 400 to 800 ms from a home connection. The test suite checks this behavior by accounting (where each write's time went), not by predicting latency. It is bounded by the gate's 3.5 s cap and by the short, unpublished reset window. **Since the demo write hook (Step 18) most of this is gone:** every staff and owner action in the demo passes one shared hook (`lib/staff.ts`, `lib/demo-write-gate.ts`): authorization, then `DEMO_RESTRICTED`, then the demo write throttle (60 changes per minute per visitor, keyed by an HMAC of the address; 30 per minute shared by visitors without one trustworthy address; 600 per minute for the whole demo), then a read-only check of the reset's lock (one statement on `pg_locks`). While a reset runs, a demo change answers "The demo is being reset" at once and holds a connection for about one statement, so neither the burst saturation nor the pinning by single-statement writes remains for writes that arrive during a reset; customer orders in the demo get the same check. What remains is the short window between that check and the reset taking its lock (a few round trips), still bounded by the gate's 3.5 s cap, or for the single-statement writes by the reset's length. If real restaurants use this deployment, the clean remedy is still a separate Supabase project for the demo. **Throttle (accepted):** a handful of visitors together can use up the demo's 600 changes per minute and block demo changes (not reads, not real restaurants) for up to a minute; the message is "Too many changes in a short time. Wait a minute and try again."

**Recurring checklist** (before each deploy, and monthly):

```powershell
npm audit --omit=dev
npm audit signatures
npm run check:tz      # dev database + local Node; for production, see section 9 step 2b
npm run check:inventory   # stock ledger integrity (dev); for production, see section 9 step 2b
```

**Weekly:** `npm run check:db-size` against PRODUCTION (the section 9 step 2b pattern; read-only, section 10b). It prints the database size, the sum over all databases of the project (the query Supabase's docs use) and the 10 largest tables; it warns at 250 MB and fails at 400 MB of the current database (`CHECK_DB_SIZE_WARN_MB` / `CHECK_DB_SIZE_FAIL_MB` override them). The demo is bounded by the size caps; real restaurants and Supabase's own tables (for example the realtime messages) are not.

Plus: Supabase **Security Advisor** clean, Dependabot alerts reviewed, and after every Prisma upgrade: `npm ls effect` (remove the `effect` override in `package.json` once Prisma's own dependency is 3.22.1 or later).

---

## 10b. Database size and read-only mode: runbook [Dashboard + Local]

**What Supabase's current docs say (read Nov 30, 2026; the pages show no date of their own; quotes from [Database size](https://supabase.com/docs/guides/platform/database-size) unless noted).** Two different limits, easy to confuse:

- **The 500 MB is a billing quota, not the read-only trigger.** "The 500 MB *database size* quota does not trigger it" (read-only mode); "The database size quota is a billing quota for your organization": exceeding it is a Fair Use matter (requests can be restricted with HTTP 402), and "it is based on the average daily database size over the billing period, not the live size".
- **The pages word the 500 MB differently.** The database-size page evaluates the quota per organization, summing all its projects, while the [pricing page](https://supabase.com/pricing) says "500 MB database size per project included" and the [billing page](https://supabase.com/docs/guides/platform/billing-on-supabase) says both "500 MB per project" (table) and "The quota is applied to your entire organization". The [compute page](https://supabase.com/docs/guides/platform/compute-and-disk) calls 500 MB the Nano instance's "Max DB Size (Recommended)". Plan on the strictest reading: 500 MB for the whole organization.
- **Read-only mode comes from the DISK.** "Free Plan projects have a fixed disk size of 2 GB. The disk does not autoscale." and "When disk usage reaches 95%, Supabase puts your database into read-only mode." (a "best-effort safeguard"); "When disk usage goes below 95%, Supabase turns off read-only mode automatically." The disk also holds WAL and logs: "On a 2 GB disk, WAL can fill the disk even when your database size is small." Only the database-size page describes this 95% behaviour; the pricing page does not mention database read-only mode. A full disk is worse: "If the disk becomes full, Postgres shuts down. It stays down until you upgrade to the Pro Plan." (Pro and higher have autoscaling disks; read-only there only after the autoscaling quota is used up.)
- **Symptoms:** writes fail with "cannot execute INSERT in a read-only transaction" (SQLSTATE **25006**, `read_only_sql_transaction`); in severe cases SQLSTATE 53100 (`disk_full`). In this app expect SERVER_ERROR answers and `... failed` log lines with code P2010 or a driver error, while reads keep working (expected from the code, never reproduced).
- **Measuring:** "Disk metrics refer to the storage usage reported by Postgres. These metrics are updated daily." (dashboard). `npm run check:db-size` measures the live database size; it cannot see the disk (WAL, logs).

**What to do (DO NOT run any recovery statement from this repository's scripts; these are manual steps, in this order):**

1. **[Dashboard]** Check the project's disk usage (project → Database → Settings / Reports) and whether the banner says read-only.
2. **[Local]** `npm run check:db-size` against production (section 9 step 2b pattern) to see which tables grew.
3. **If still running but read-only: reduce data.** The documented override, in the [Dashboard] SQL Editor (or `psql` over a direct connection), exactly as the docs show it:
   ```sql
   set session characteristics as transaction read write;
   ```
   ("This allows you to delete data from within the current session"; it "applies only to the current session".) Delete what can go, then reclaim space: `vacuum;` (a table at a time: `vacuum full <table name>;`, which "will lock the table until the operation concludes"). The docs' last step: `set default_transaction_read_only = 'off';`. Deleted rows do not free disk at once: "Postgres does not immediately reclaim the physical space used by dead tuples". Once usage is below 95%, Supabase leaves read-only mode by itself.
4. **Or upgrade [Dashboard]:** "Upgrade to the Pro Plan" (an 8 GB autoscaling disk), on the organization's billing page.
5. **If the disk is full and Postgres is down [Dashboard]:** "Upgrade to the Pro Plan", then "On the General settings page, select **Restart project**", then "Wait about 10 minutes for the project to recover."
6. **Afterwards [Local]:** `npm run check:db-size` and `npm run check:inventory` against production; `npm run check:demo` after the next demo reset.

Dashboard only: reading disk usage, the restart and the plan upgrade. Resizing the disk is a paid-plan step, also in the dashboard ("Disk size can also be manually expanded on the Database Settings page"; "disk expansions can occur only once every four hours"); the Free disk is fixed. The SQL steps can be run in the dashboard's SQL Editor or over a direct connection.

---

## 11. Better Auth rate limiting (how it is set up)

- **Rules (Better Auth defaults, production only):** 100 requests per 10 s per IP and path; **3 per 10 s** for `/sign-in/*` (also sign-up, change-password, change-email, which our allowlist blocks anyway). Off in development. Requests our route allowlist rejects never reach Better Auth and are not counted (the Vercel Firewall rule covers floods); server-side `auth.api` calls are never rate-limited.
- **Storage: the database** (`rateLimit: { storage: "database", modelName: "rateLimit" }` in `lib/auth.ts`), so counters are shared by every serverless instance and survive cold starts. Table `rateLimit` (`id`, `key` = `<ip>|<path>` unique, `count`, `lastRequest` = epoch ms), created by migration `20261123183304_add_rate_limit` with **RLS enabled** in the same migration. Each sign-in attempt costs one or two small queries.
- **Cleanup: none needed from us.** Better Auth deletes every row older than its longest window (60 s) each time a counter's window resets (verified locally: after 61 s one request removed all six stale rows). The table therefore holds only the last minute or so of active clients. There is no keep-alive or cron job in this project, and adding one only for this table is not worth it. If the table ever grows (check: `SELECT count(*) FROM "rateLimit";`), this is safe to run by hand: `DELETE FROM "rateLimit" WHERE "lastRequest" < (extract(epoch from now()) * 1000)::bigint - 86400000;` (rows untouched for a day).
- **Client IP: the default `x-forwarded-for`.** Better Auth uses it only when it holds exactly one address (without `trustedProxies`); otherwise every client shares one counter per path, and it logs *"Rate limiting could not determine a client IP and is falling back to a single shared per-path bucket"* (once per server instance). Vercel's docs say Vercel **overwrites** `x-forwarded-for` with the client's public IP to prevent spoofing, and that `x-real-ip` and `x-vercel-forwarded-for` are "identical" to it. Better Auth's `advanced.ipAddress.ipAddressHeaders` could point at another header, but neither documentation page says that one is safer or that any of them is always a single address. So the default is kept, and section 9 step 4 checks it after the first deploy.
- **If the warning appears in production:** the header held several addresses. Do not add `trustedProxies` ranges by guesswork (a wide range lets clients choose their own IP). Check what Vercel sends first, then set `advanced.ipAddress.ipAddressHeaders` to one header Vercel overwrites.
