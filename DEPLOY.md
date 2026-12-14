# Deploying Kadence

A runbook for deploying Kadence to production: Vercel (Next.js 16) + Supabase Postgres (production project in **eu-west-1, Ireland**) + Prisma 7. First production deployment: **24 Nov 2026**. Second: **4 Dec 2026** (origin/main `5b4f6c0`: inventory, costs, demo mode, landing page, throttle, security headers, Vercel pool handling; C4 dump `prod-public-20261204-1556.dump`). This version (rewritten **10 Dec 2026**) is the checklist for the **third update**: every commit since `5b4f6c0` (kitchen board with tempo, warm staff screens, dish photos, customer glass menu with live order status, logo C icons, demo photo files, the demo fixes). Start with "Deploy checklist" below, then use the numbered sections as reference.

**Labels.** **[Dashboard]** and **[Local]** as below. **[Verified]** means checked against the code, a command or a dashboard, on the date given. **[Unverified]** means taken from docs, memory or reasoning and never observed in this setup: treat it as a hypothesis and check it where a step says so.

> **13 Dec 2026, landing-only deploy: `41f7546..4bea57d` pushed, deployment `4bea57d` READY in `dub1`, Node 24.x, aliased to `kadence-sandy.vercel.app`.** Five commits, the landing page only (`eb49fb3`, `3b7d28e`, `dc901fa`, `88260dd`, `4bea57d`): **no migration, no environment variable change, nothing under `prisma/` and no `vercel.json` change.** Verified live the same day with public, read-only checks: `npm run smoke` 15/15 and a headless-browser pass of the landing (fr/ar/en, light/dark, desktop/phone, 162/162; `kadence-handoff/ui-audit/landing-live-final/`). Not confirmed: Settings → Cron Jobs listing (the API does not return it). Rollback target for this deploy: the previous deployment, `41f7546`.
> **13 Dec 2026, post-deploy verification of `41f7546..4bea57d` COMPLETE [Verified by the owner, hands-on].** Checks A-D passed: the landing (fr/ar/en, WhatsApp prefill); staff sign-in; the Owner Sales chart and the on-tempo %; session cookie flags (`Secure`, `HttpOnly`, `SameSite=Lax`); a phone order from a QR code on mobile data, on the kitchen board within about 3 s with live status; the waiter view and Arabic mirroring. **Rate-limit SQL passed** (`kadence-handoff/post-deploy-sql.txt`): `demo_login_clients` 4, `order_status_clients` 2, `shared_unknown_rows` 0, no shared bucket. **The stricter query 2b is the standard check from now on** (step 4 and the `x-forwarded-for` row below).
> **14 Dec 2026 [Verified by the owner]: C14 PASSED.** Pushed `deploy-test` and `test/deploy-check`: no deployment was created for either; both branches were deleted, only `main` remains. **C15 POSTPONED (decision, owner):** the firewall rule "ordering flood guard" stays in **Log** mode. Do not switch it to Rate Limit until a beta restaurant has had a busy service and its Log hits are reviewed. Reason: customers in a restaurant share one IP on the restaurant Wi-Fi, and Moroccan mobile carriers use CGNAT (many phones behind one IP), so 60 requests per 10 minutes per IP could block real orders. When the switch is made, consider raising the limit to about 150 to 200 (section 8).
> **RULE: `scripts/probe-http.ts` must NEVER run against production.** It signs up a throwaway owner and restaurant in whatever database the environment points at, so against the live URL it would write to production. The live post-deploy check is `smoke.ts` (`$env:BASE_URL="https://kadence-sandy.vercel.app"; npm run smoke`: GET-only plus one sign-up POST that must be rejected), plus header checks with curl and a read-only browser pass. `probe-http` runs only against a local build and the local database (`scripts/with-localdb.ts` + `scripts/with-server.ts`).
>
> **LIVE SINCE 11 Dec 2026: the third update was pushed (C11) on Dec 11. Production runs `e15dba9`, built and deployed by Vercel** (confirmed by the owner in the Vercel dashboard, Dec 12). `origin/main` = `e15dba9`.
> - **Verified BEFORE the push, Dec 11 [Verified by the owner]:** C2 pre-flight (clean, at `e15dba9`); C3 (exactly the 2 pending); C5 settings confirmed; C5b `kadence-prod` Blob store connected, `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY` in **Production only**, no read-write token (the dev store `kadence-dev` was found connected to Production and Preview and was **disconnected**); C4 dump `prod-public-20261211-1752.dump`; C7 both migrations applied ("Database schema is up to date!"); C8 all checks true, Security Advisor clean, Realtime ON.
> - **C11:** the push and the Vercel deployment happened. What is recorded is only that production runs `e15dba9`; the other C11 *Verify* items (build log without missing-variable errors, Node 24.x, `dub1`, both crons listed) are not recorded: the next post-deploy verification reads them.
> - **NEVER run after the push:** C10 (demo reset by hand, `check:demo`, `check:inventory`, demo photos), C12 (deployment protection), C13 (post-deploy verification, including every Dec 4 carry-over: cookie flags, a real-phone realtime order, the `rateLimit`/`ThrottleBucket` SQL checks and the client-IP log search, the demo-reset duration and region, the C14 branch test). No C15 (first week) record either. **Everything new in the third update is [Unverified] on production:** dish photos (Blob with OIDC), live order status, tempo board, order times, per-client limits behind Vercel, the icons. The daily 06:00 UTC demo-reset cron should have rebuilt the demo with photos since Dec 12 **[Unverified]**.
> - **Rollback target: still the Dec 4 deployment of `5b4f6c0`** (Vercel → Deployments → Instant Rollback). The Dec 4 code on the migrated schema was rehearsed on Dec 10 (C7, section R7). After ANY rollback, delete the demo sessions (C11 Undo). **At the next push the target changes:** Hobby's Instant Rollback reaches only the previous production deployment, which will then be the Dec 11 deployment of `e15dba9`.
> - **The R8 fallback restore (Dec 11 dump) no longer applies:** the new code cannot run on the old schema. The Dec 11 dump is still on disk; delete it when the post-deploy verification has passed (C13).
> - **Owner decision (Dec 12): fix forward.** The next push gets ONE combined post-deploy verification (the Dec 11 code and the new pages together). After that push Instant Rollback reaches only the Dec 11 deployment, not Dec 4; if the verification finds a problem in the Dec 11 code, it is fixed with a new commit and push, not rolled back (no visitors yet).
> - **Contact values in Vercel, Production (owner, Dec 12):** set: `NEXT_PUBLIC_CONTACT_EMAIL`, `NEXT_PUBLIC_CONTACT_PHONE` (format checked: country code, no underscores), `NEXT_PUBLIC_CONTACT_WHATSAPP` (corrected on Dec 12 to exactly `true`; it held the phone number before), `NEXT_PUBLIC_PORTFOLIO_URL`. Not set: `NEXT_PUBLIC_LEGAL_URL`, `NEXT_PUBLIC_PRIVACY_URL`, so those footer links stay hidden. `NEXT_PUBLIC_*` values are built into the pages: these take effect with the next build (the push); changing them after the push needs a redeploy.
> - **Next push (landing, auth, the Sales chart fix; no migration):** `kadence-handoff/DEPLOY-DAY.md`. Its ONE post-deploy verification covers the Dec 11 code and the new pages.
> - **Rule (owner, Dec 11; still applies to the next push): no new migration unless the owner approves it.** A new migration would need its own rehearsal, dump and C7.
> - **Rule (owner, Dec 11): no beta restaurant is onboarded before the switch to Vercel Pro** (Hobby is non-commercial only, section 4 of the terms). The new landing page may go live on Hobby with "Free during the beta"; onboarding the first real restaurant waits for Pro.

**The Dec 4 deploy, results** (owner's notes, recorded 10 Dec 2026; **[Verified]** by the owner on Dec 4 unless marked):
- **Passed:** C2 pre-flight and secret scan; C3 (nine pending, PostgreSQL 17.12, database 12 MB); C4 dump (`prod-public-20261204-1556.dump`); C7 all nine migrations applied cleanly; C8 all 16 checks true, Supabase Security Advisor clean, Realtime ON; C9 backfill (0 ingredients); C10 demo seed (27.5 s), `check:demo` and `check:inventory` PASS; C11 push of `5b4f6c0`, built in `dub1`, both crons listed; C12 the public site answers 200.
- **Section 9, passed:** HSTS present on `kadence-sandy.vercel.app`; security headers and referrer policies correct; the action guard answers 405; smoke 15/15; both crons triggered by hand returned `{"ok":true}`; `check:demo`, `check:inventory` and `check:tz` PASS against production after the reset.
- **NOT done on Dec 4, carried over to this deploy's C13:** the session cookie flags; a realtime order from a real phone; the `rateLimit` and `ThrottleBucket` SQL checks and the "could not determine a client IP" log search; the demo-reset duration and region in the logs; the C14 branch test; the C15 firewall switch to Rate Limit.
- **Since Dec 4** (owner, Vercel logs, 10 Dec): the crons run; the demo reset ran today (newest demo order 10 Dec).

**Production as of 10 Dec 2026, before the Dec 11 deploy above** (from the dashboards on Dec 1, the Dec 4 results above, and the owner's log check of Dec 10):
- Vercel project `kadence`, team `soufiane-aitali`, **Hobby**. Production domain `kadence-sandy.vercel.app`, **no custom domain**. Throughout this runbook, `your-domain` means `kadence-sandy.vercel.app`. Live until Dec 11: the Dec 4 deployment of `5b4f6c0`, built in `dub1`. **Since Dec 11: `e15dba9`** (see the box at the top); the Dec 4 deployment is the Instant Rollback target.
- Database: Supabase Free, **eu-west-1 (Ireland)**, **PostgreSQL 17.12**, 12 MB on Dec 4; dev runs 17.11, the local rehearsal server 17.12. Session time zone UTC, pinned on the database by the owner on Dec 6.
- Migrations: **24 applied** (the nine of Dec 4 applied cleanly; the Dec 10 dump shows 24). **Pending in this update: exactly two** (section 4): `20261206210000_order_status_changed_at` and `20261208000000_menu_item_photo`. C3 and the rehearsal confirm.
- Set on Dec 4: functions in `dub1`, `vercel.json` deploys `main` only, `DEMO_PASSWORD` in Production, the demo restaurant seeded, the cost backfill run once (0 ingredients). The Node 24.x setting was not in the owner's notes **[Unverified]**: C5 checks it.
- **New in this update: dish photos.** A Vercel Blob store `kadence-prod`, created and connected in C5b (Production only, OIDC, no read-write token). Demo dish photos are NOT in Blob: 32 static files (16 photos x full + thumb, 3.1 MB) in `public/demo/dishes/`, shipped by the build; the demo reset points the demo dishes at them.
- Firewall: rule "ordering flood guard" still in **Log** mode (the C15 switch was not done on Dec 4).
- No real customer data (Dec 1; not re-checked). The demo stays in the production project. The GitHub repository is **private**.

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

## Deploy checklist: the third update (December 2026, in order)

Each step says what it does, who does it, the exact command or setting, how to verify, and how to undo. **POINT OF NO RETURN** marks the one step that cannot be undone without the backup. Production commands follow the golden rules above. **PRE** below means this preamble (production `DIRECT_URL`, typed hidden, with the dev `.env` disabled):

```powershell
$env:DOTENV_CONFIG_PATH = ".env.does-not-exist"
$s = Read-Host "Production DIRECT_URL (session pooler, 5432)" -AsSecureString
$env:DIRECT_URL = [System.Net.NetworkCredential]::new("", $s).Password
([uri]$env:DIRECT_URL).UserInfo.Split(":")[0]       # must print postgres.<PRODUCTION ref>
# ... the command of the step ...
Remove-Item Env:DIRECT_URL, Env:DOTENV_CONFIG_PATH
```

**C1. Rehearsal on a local copy** (section R, "Rehearsal for the third update"). *Does:* restores a fresh production dump locally and runs this update's sequence, with timings. *Who:* you (the dump) + command. *Verify:* `migrate status` lists exactly the two pending migrations, every later step passes, the timings table is filled. *Undo:* nothing; production was only read. **Gate: do not go on until this is done. PASSED 10 Dec 2026** (sequence and the Dec 4 code on the migrated copy; section R).

**C2. Pre-flight, full verify and secret scan** (section 1). *Does:* proves the code is sound and the history, which this push publishes, holds no secrets. *Who:* command. *Do:* section 1, and the full `npm run verify` on Supabase dev (its summary all PASS, or every failure explained). *Verify:* everything exits 0; the scan prints nothing except the documented placeholders. *Undo:* nothing changes.

**C3. Read production's state.** *Does:* records where production is, and the rollback target. *Who:* you + command, read-only. *Do:* [Dashboard] Vercel → Deployments: write down the URL of the current production deployment (the Instant Rollback target; expected: the Dec 4 build of `5b4f6c0`), and that it is READY. [Local] PRE with `npx prisma migrate status`. [Local] `npm run check:db-size` (section 9 step 2b pattern). *Verify:* exactly **two** pending: `20261206210000_order_status_changed_at` and `20261208000000_menu_item_photo`, everything else applied (exit code 1 is expected while migrations are pending). If the list differs, STOP and correct section 4 first. *Undo:* nothing changes.

**C5. Vercel settings (nothing new to add except C5b).** **Rule: deploy day has exactly ONE deployment, the push of C11.** Every setting is in place before it: Hobby's Instant Rollback reaches only the previous deployment, so a second deployment of the new code would take the Dec 4 code out of reach. *Does:* confirms the settings of Dec 4; nothing deploys. *Who:* you, [Dashboard]. *Do:* Settings → Environment Variables, scope Production: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` (exactly `https://kadence-sandy.vercel.app`), `CRON_SECRET`, `DEMO_PASSWORD`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` present; no `DIRECT_URL`, `NODE_ENV` or `BLOB_READ_WRITE_TOKEN`. Settings → Build and Deployment → Node.js Version **24.x**; Settings → Functions → region **Dublin (`dub1`)**. This update needs no other variable (checked against `.env.example` and every `process.env` in `lib` and `app`, 10 Dec 2026). *Verify:* as listed. *Undo:* nothing changed.

**C5b. Vercel Blob store for dish photos, with OIDC and NO long-lived token (before C11).** *Does:* gives production its own photo store; nothing deploys. *Who:* you, [Dashboard]. *Why OIDC works here (checked Dec 7, @vercel/blob 2.9.0):*
- Vercel's docs: "Connected projects authenticate with OpenID Connect (OIDC) by default" and "`BLOB_READ_WRITE_TOKEN` is a long-lived static token" ([Vercel Blob](https://vercel.com/docs/vercel-blob)); "When both are present, the SDK uses OIDC by default" ([Blob SDK](https://vercel.com/docs/vercel-blob/using-blob-sdk)).
- Our code (`lib/blob-store.ts`) calls `put`, `del` and `list` server-side and never passes a `token`, so the SDK resolves credentials itself. In 2.9.0 that order is: an explicit token, then OIDC (`VERCEL_OIDC_TOKEN` or the request's `x-vercel-oidc-token` header, with `BLOB_STORE_ID`), then `BLOB_READ_WRITE_TOKEN`. We do not use `handleUpload` (client uploads), the one method where the docs say "OIDC is not accepted".

*Do:*
1. Storage → Create → Blob. Name `kadence-prod`, access **Public** (it cannot be changed later), region Dublin if asked (`dub1`, as `vercel.json`).
2. **Leave "Add a read-write token env var to this connection" UNTICKED.** The docs: "This option adds the `BLOB_READ_WRITE_TOKEN` variable to your project" ([server upload](https://vercel.com/docs/vercel-blob/server-upload)).
3. Connect it to project `kadence` with **Production only**. The dashboard's default "connects the store to your project's Production and Preview environments": **untick Preview** (and Development). Then a `vercel env pull` can never bring this store's credentials to a local machine.
4. Copy nothing. Never connect the dev store `kadence-dev` to the project.

*Verify:* Settings → Environment Variables shows `BLOB_STORE_ID` in **Production only** and **no** `BLOB_READ_WRITE_TOKEN` anywhere. *Undo:* disconnect the store; uploads then answer "photo storage unavailable" and menus show the tinted tiles. **[Unverified]** that a Public store connected this way serves uploads with OIDC alone: first seen at the section 9 step 8 photo check after C11.

**C4. Backup: immediately before C7, not earlier.** (The labels are names; the order on the page is the order to follow.) *Does:* saves production as it is just before the migrations, so that C7 can be undone by the fallback restore (R8). Everything written after this dump is lost by a restore, and Free has no automatic backups. *Who:* you, in a PowerShell window you close afterwards. *Do:* `powershell -ExecutionPolicy Bypass -File scripts\localdb\dump-prod.ps1` (section R2). *Verify:* "dump OK", with `_prisma_migrations` included; write down the file name; its time is within minutes of C7. *Undo:* nothing changes.

**C7. Apply the two migrations. POINT OF NO RETURN for the database.** *Does:* adds `Order.statusChangedAt` (nullable timestamp) and the four `MenuItem` photo columns with the CHECK `MenuItem_photo_all_or_none` (section 4). Both are metadata-only (nullable, no default, no backfill): no table rewrite, a brief lock. *Who:* command. *Do:* PRE with `npx prisma migrate deploy`, then `npx prisma migrate status`. *Verify:* "Database schema is up to date!". *Undo:* the fallback restore of the C4 dump (section R8; loses everything written since), or a new migration that drops the columns; Prisma has no "down". **A migration is NOT atomic** (R5): `menu_item_photo` has two statements; if the CHECK fails after the columns were added, stop and follow "Deploy-day recovery" (R5) or R8. The Dec 4 code on the migrated schema: rehearsed on Dec 10 (section R, "R7 for the third update"): menu page, staff sign-in, menu forms, QR order and board all work.

**C8. Database checks.** *Does:* confirms RLS, grants, constraints and the trigger after the migrations. *Who:* you, Supabase SQL Editor. *Do:* section 5 (items 1 to 4 and 7 to 13), plus the new constraint, read-only:
```sql
SELECT conname, convalidated FROM pg_constraint WHERE conname = 'MenuItem_photo_all_or_none';   -- one row, convalidated = true
SELECT count(*) FROM information_schema.columns WHERE table_name = 'MenuItem' AND column_name IN ('imageUrl','thumbUrl','imageWidth','imageHeight');   -- 4
SELECT count(*) FROM information_schema.columns WHERE table_name = 'Order' AND column_name = 'statusChangedAt';   -- 1
```
*Verify:* every query returns what its text says. *Undo:* read-only.

**C11. Push (only on your explicit go).** *Does:* sends every unpushed commit to GitHub; Vercel builds and promotes `main`. *Who:* command. *Do:* `git push origin main`. *Verify:* a build starts; the build log shows no missing-variable error and Node 24.x; the deployment is READY and assigned to `kadence-sandy.vercel.app`; Settings → Functions still shows **Dublin (`dub1`)**; Settings → Cron Jobs lists `/api/keep-alive` and `/api/demo-reset`. *Undo:* Vercel → Deployments → Instant Rollback to the deployment written down in C3 (code only; afterwards re-enable automatic promotion). The database is not rolled back (the Dec 4 code ignores the new columns, see C7). **After ANY rollback, delete the demo sessions** (Supabase SQL Editor, production): `DELETE FROM "session" WHERE "userId" IN (SELECT id FROM "user" WHERE email LIKE '%@demo.invalid');` (not rehearsed). Photos uploaded with the new code stay in `kadence-prod` and their URLs in `MenuItem`; the old code does not show them.

**C10. Demo restaurant with photos (after C11).** *Does:* rebuilds the demo with this update's code: dish photos (the static files), realistic served times (about 89 % on tempo), `statusChangedAt` on its orders. *Who:* command. *Do:* trigger the demo reset by hand (section 9 step 5, `/api/demo-reset` with `CRON_SECRET`), or wait for the 06:00 UTC cron. Then, read-only, `npm run check:demo` and `npm run check:inventory` with the production `DATABASE_URL` and `DIRECT_URL` typed hidden (section 4 pattern; `check:demo` also checks the demo photo rows against the files in the local checkout, so run it from this commit; the URL check below covers the deployed copy). *Verify:* status 200 and `{"ok":true}`-style answer, both checks PASS; `https://kadence-sandy.vercel.app/demo/dishes/<a file in public/demo/dishes>` answers 200 with `content-type: image/webp`; the demo menu (owner menu editor and the customer menu of table 1) shows photos. *Undo:* the daily reset rebuilds the demo. Before this step the demo shows tiles (old reset, no photos): harmless.

**C12. Deployment protection** (section 8c). *Does:* makes sure visitors get the site, not a Vercel login. *Who:* you. *Verify:* a private window on `https://kadence-sandy.vercel.app/en` shows the site. *Undo:* put the setting back.

**C13. Post-deploy verification.** *Does:* checks the deployment end to end. *Who:* you + commands. *Do:* section 9, steps 1 to 8, the Dec 4 carry-overs, and the list below (new in this update; all **[Unverified]** on Vercel until done). *Undo:* roll back as in C11. **When everything passed, delete every dump** (they hold password hashes, sessions and e-mail addresses; the Dec 2 and Dec 4 dumps are still there): `Remove-Item C:\Users\soufi\Desktop\kadence-handoff\prod-*.dump, C:\Users\soufi\Desktop\kadence-handoff\prod-*.toc.txt, C:\Users\soufi\Desktop\kadence-handoff\dev-*.dump`.
- **Carried over from Dec 4 (not done then):** the session cookie flags (section 9 step 6, after a staff sign-in AND after a one-click demo sign-in); a realtime order from a real phone (section 9 step 3); the `rateLimit` and `ThrottleBucket` SQL checks and the "could not determine a client IP" log search (section 9 steps 4 and 7); the demo-reset duration and region in the logs (section 9 step 7, record the seconds in section 10c).
- **C14, carried over:** push two throwaway branches (`git push origin HEAD:refs/heads/deploy-test HEAD:refs/heads/test/deploy-check`), check that no deployment starts for either, then delete both (`git push origin --delete deploy-test test/deploy-check`).
- **Order times:** place one order on a real table (phone on mobile data): the board shows "Placed hh:mm" in the local (Morocco) time, the ticket starts at 0 min, and the Sales hour chart counts it in the right hour.
- **Live order status for the customer, on a real phone:** after ordering, the confirmation screen shows the status; advance the order on the board (Start preparing, Ready, Mark served) and watch it update on the phone without reloading.
- **Per-client limits behind Vercel:** the status endpoint and the demo throttle key on `x-forwarded-for`. Two phones (Wi-Fi and mobile data) get their own limits; section 9 step 7, row `x-forwarded-for`.
- **Kitchen board tempo:** with the board open, a new order shows the arrival beat once; a waiter account sees "To serve" first, then "In the kitchen"; Arabic board mirrors the tempo scale.
- **Demo freshness:** one demo sign-in from the landing page, then the demo board shows mostly on-tempo tickets (one drifting, one off tempo); Sales "On tempo" reads roughly 80 to 97 %, not 100 %.
- **Dish photos:** section 9 step 8 (real iPhone and real Android upload, replace, remove, HEIC on desktop refused, the keep-alive log line `dish-photo sweep: listed …, orphans 0, …, missing 0`).
- **Logo and icons:** the favicon, the apple-touch icon (Add to Home Screen on the iPhone) and `/manifest.webmanifest` answer 200.

**C15. The first week.** *Does:* watches the new pieces under real use. *Who:* you, [Dashboard]. *Do:* day 1 to 7: both crons show status 200 in the logs, the keep-alive line shows the dish-photo sweep counts; `npm run check:db-size` and `npm run check:inventory` against production; **weekly Vercel Blob usage** (section 10c: storage against 1 GB, transfer against 10 GB a month, operations); after a week no Supabase "will be paused" email. Carried over from Dec 4 (not done then): switch the "ordering flood guard" rule from Log to Rate Limit (429) after a few days of real traffic (section 8). *Undo:* switch the rule back to Log.

**Removed since the Dec 4 checklist (done then, one-time):** C6 (`vercel.json` `git.deploymentEnabled`, now in `main`), C9 (the cost backfill; reference in section 4), the first demo seed (the reset now rebuilds it: C10 above). C14 was NOT done on Dec 4: it is in C13 now. If C3 shows that any of them did not stick, stop and read the Dec 4 version of this file (`git show 5b4f6c0:DEPLOY.md`).

**Duration (estimate, not measured).** C1 about 30 minutes; C2 the verify run (2 to 3 hours, unattended); C3 to C8 about 45 minutes; C11 about 5 minutes of build; C10, C12 and C13 about 1 hour with two phones.

**Riskiest step: C7, `migrate deploy` on production.** Two small metadata-only migrations this time: 9.9 s on the copy (production adds about 90 to 100 ms per round trip). The next riskiest: photo uploads with OIDC on Vercel (C5b, never observed) and the live status updates on a real phone, both new and both off the critical path (a failure shows tiles or a static confirmation; ordering keeps working).

**Still [Unverified] when this was written:** the Dec 4 carry-overs (C13); Blob uploads with OIDC alone; the fallback restore on production and with a live app connected (section R8: rehearsed locally and on Supabase dev); every Vercel runtime behavior in section 9 step 7 that the Dec 4 deploy did not record.

---

## R. Rehearsal on a local copy (before the real deploy)

**Why.** The real `migrate deploy` is the only irreversible step. The rehearsal runs the exact production sequence on a copy, so that timings, surprises and the failure path are known before production is touched. **Status 2 Dec 2026:** R2 to R5, R7 and R8 have been run (timings in R4 and R8). `kadence_rehearsal` was dropped afterwards; `restore-rehearsal.ps1` recreates it. **Migrations are not atomic** (R5, R6).

**R0. Prerequisites** (to settle in the setup task):
- A local PostgreSQL of the **same major version as production**: **17**. Production runs 17.12 (owner, 1 Dec 2026), the dev Supabase project 17.11, the local server 17.12 on x86_64-windows (service `postgresql-x64-17`, port 5432) **[Verified]**. A PostgreSQL 18 is installed too (service stopped), and its tools are the ones on PATH: **always call the 17 tools by full path**: `C:\Program Files\PostgreSQL\17\bin\psql.exe`, `pg_dump.exe`, `pg_restore.exe`. `scripts\localdb\setup.ps1` does, and `scripts\with-localdb.ts` puts the 17 folder first on PATH for its command.
- A folder **outside the repository** for dumps (production data; never committed): `C:\Users\soufi\Desktop\kadence-handoff` (the scripts of R2 and R3 use it).
- Local database URLs for BOTH `DATABASE_URL` and `DIRECT_URL`, in a shell that never holds production values (except in R2). They live in `.env.localdb` (`kadence_test`) and `.env.localdb.rehearsal` (`kadence_rehearsal`), gitignored, written by `scripts\localdb\setup.ps1`, and are used only through `npx tsx scripts/with-localdb.ts [--target test|rehearsal] -- <command>`, which never touches `.env`. The "same project" guards of `prisma.config.ts`, `backfill-costs.ts` and `seed-demo.ts` accept local URLs unchanged **[Verified by reading, 1 Dec 2026]**: a URL that is not a Supabase pooler user is identified by its host name, so both resolve to `localhost`. They compare neither port nor database name, so the wrapper enforces that both URLs name the same local database and that it is the target's, and that the host is local.
- Supabase-only objects, created locally BEFORE the restore: the roles `anon`, `authenticated` and `service_role` (without them the two privilege migrations take their "role missing" branch and do nothing, so the rehearsal would not exercise them), and a stub for the function the order trigger calls: `CREATE SCHEMA IF NOT EXISTS realtime; CREATE OR REPLACE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean DEFAULT true) RETURNS void LANGUAGE sql AS 'SELECT';` (the demo reset skips the call through its flag, but any other order insert would fail without the stub). **Automated:** `scripts\localdb\setup.sql` (idempotent) creates the roles and the stub only, and is all that runs on a restored copy. The copy's privileges are NOT produced by the setup scripts: they come from the production dump alone. Supabase-style default privileges are in `setup-default-privileges.sql`, applied by `setup.ps1` to `kadence_test` only (a database built from empty), never to the rehearsal copy; nothing else is referenced by the migrations or scripts (searched 1 Dec 2026).

**R1. Rules.** Production is touched only in R2, read-only. Use a fresh PowerShell window for R2 and close it afterwards. Before every later command, print the masked ref or host and check it is the local one.

**R2. Dump production (read-only): `scripts\localdb\dump-prod.ps1`.** You run it yourself, in a PowerShell window you close afterwards (`powershell -ExecutionPolicy Bypass -File scripts\localdb\dump-prod.ps1`). **Run once by the owner on 2 Dec 2026: OK** (`prod-public-20261202-1407.dump`, 0.05 MB).
- **Which URL to paste:** production's **DIRECT_URL**, the SESSION-mode pooler URL: `postgresql://postgres.<project-ref>:<password>@aws-<n>-<region>.pooler.supabase.com:5432/postgres` (`.env.example`: "SESSION pooler (port 5432)"; section 3 step 3). Not the transaction pooler (port 6543; `pg_dump` needs session mode) and not the direct host `db.<ref>.supabase.co` (it can be IPv6-only; the script refuses both). The password may stay percent-encoded.
- **What it does:** prompts for the URL hidden; refuses a pasted DEV URL (it compares the project ref with the one in `.env`, never printing either); prints the masked ref and asks you to type `yes`; runs PostgreSQL 17's `pg_dump.exe` by full path, custom format, `--schema=public` only, with owners and privileges kept. `pg_dump` reads through one snapshot transaction and writes nothing to the server.
- **Output**, in `C:\Users\soufi\Desktop\kadence-handoff` (outside the repository): `prod-public-<yyyyMMdd-HHmm>.dump` and `prod-public-<yyyyMMdd-HHmm>.toc.txt` (`pg_restore --list`); it prints the size and checks that `_prisma_migrations` and table data are in the archive. It prints no secret: tool messages are scrubbed of IPs, host names and the user name.
- **This dump is also the C4 backup.** The same file is the only undo for C7 (the fallback restore, R8), so take a FRESH one right before C7 (checklist C4); a rehearsal dump is only as new as the day it was taken.
- **It contains password hashes and live session tokens** (tables `account` and `session`) and e-mail addresses. Never commit it (it lives outside the repository: keep it there), never copy it elsewhere, and delete old ones once a newer dump has restored cleanly. **After a successful deploy (C13 passed) delete ALL `prod-*.dump` and `dev-*.dump` files** in `kadence-handoff` (checklist C13).

**R3. Restore: `scripts\localdb\restore-rehearsal.ps1`** (`powershell -ExecutionPolicy Bypass -File scripts\localdb\restore-rehearsal.ps1 [-Dump <file>] [-Yes]`; default: the newest dump). **Run on 2 Dec 2026: OK.** It skips the archive's one `SCHEMA - public` creation entry (every new database has that schema; its COMMENT and ACL entries are restored) and ignores no error. It is local only: it reads `.env.localdb.rehearsal`, refuses unless that URL is local and names exactly `kadence_rehearsal`, drops and recreates that database, reruns `scripts\localdb\setup.sql`, then restores with PostgreSQL 17's `pg_restore.exe` by full path.
- **Owners and privileges:** `--no-owner` (every object belongs to the local `postgres`, as on Supabase), privileges KEPT, and they come from the dump alone (no default privileges are set up on the copy), so the privilege migrations act on production's real ACLs. The three API roles come from `setup.sql`; any other role the archive mentions is found from `pg_restore`'s own "role X does not exist" errors, created as a NOLOGIN stub, and the restore is repeated (at most 3 repeats). Any other restore error stops the script (log in `kadence-handoff\restore-<stamp>.log`).
- It prints the public table count, how many migrations production had applied, tables without RLS, the stub roles it created and the phase timings for the R4 table. Then run `npx tsx scripts/with-localdb.ts --target rehearsal -- npx prisma migrate status` and record which migrations production had applied (this is also the answer to "which migrations does production have").

**Rehearsal for the third update (C1): PASSED 10 Dec 2026.** Dump `prod-public-20261210-2257.dump` (253,951 bytes, taken by the owner on Dec 10; it now holds the demo), restored to `kadence_rehearsal` (R3), then everything through `npx tsx scripts/with-localdb.ts --target rehearsal -- <command>`. Times include about 3 s of `npx` and wrapper start-up.

| Step | Command | Result | Seconds |
|---|---|---|---|
| restore | `restore-rehearsal.ps1 -Dump <file> -Yes` | 26 public tables, **24 migrations applied**, every table with RLS, no stub roles; drop, create, setup.sql 5.1 s, `pg_restore` 2.0 s | 14.5 |
| migrate status | `npx prisma migrate status` | **exactly the two** pending: `20261206210000_order_status_changed_at`, `20261208000000_menu_item_photo`; exit code 1 (expected) | 25.2 |
| migrate deploy | `npx prisma migrate deploy` | both applied | 9.9 |
| migrate status | `npx prisma migrate status` | "Database schema is up to date!" | 6.8 |
| C8 queries | the three queries of checklist C8 (`psql`) | `MenuItem_photo_all_or_none` validated (`t`); 4 photo columns; 1 `statusChangedAt` | 3.3 |
| demo reset with photos | `npm run demo:seed` (the same `lib/demo-seed.ts` as `/api/demo-reset`) | done: 24 dishes, 1130 orders, 10,004 stock movements | 11.9 |
| check:demo | `npm run check:demo` | PASS (includes the demo photos) | 5.8 |
| check:photos | `npm run check:photos` | PASS, no dish photo orphans (the dev Blob store; the demo's `/public` files are ignored by design) | 16.8 |
| check:inventory | `npm run check:inventory` | PASS | 5.1 |
| build | `npm run build` | OK | 79.3 |
| smoke | `npx tsx scripts/with-server.ts scripts/smoke.ts`, `SLUG=demo`, `TABLE_CODE` of demo table 1 | 21 PASS, 0 FAIL, 1 SKIP (recipe leak probe: no `RECIPE_PROBE`); server log: no errors | 11.1 |

**R7 for the third update: the Dec 4 code (`5b4f6c0`) on the migrated copy (rollback safety), 10 Dec 2026.** Same copy, after the steps above (so the demo dishes carry photo URLs and the orders `statusChangedAt`). `5b4f6c0` in a git worktree outside the repository, `npm ci` with its own lockfile (376 s), `npx prisma generate` by hand (this npm version skips install scripts), an EMPTY `.env` (its runner passes `--env-file=.env`; every value came from `with-localdb.ts --target rehearsal`), its own scripts:

| Path | Command (in the worktree) | Result | Seconds |
|---|---|---|---|
| build | `npm run build` | OK | 82.1 |
| menu page by table code, and the public checks | `scripts/smoke.ts`, `SLUG=demo`, `TABLE_CODE` of demo table 1 | 21 PASS, 0 FAIL, 1 SKIP (no `RECIPE_PROBE`) | 13.1 |
| staff sign-in, menu forms, QR order, board | `scripts/test-demo-browser.ts` (headless Edge, two runs) | 19/19: demo sign-in through the real owner button; category and dish created through the real forms; an order placed as a customer; the board shows it and it advances to PREPARING through the real button; every action POST answered 200; zero rows left; the demo's stock ledger still verifies | 73.7 |

Server logs: no database or Prisma error. The only errors were 4 lines of the known `Date.now()` prerender log on `/[locale]/r/[slug]/t/[code]`, a Dec 4 code issue fixed on Dec 6 (not schema-related; the new code logged none). **Conclusion: Instant Rollback to the Dec 4 deployment after C7 is safe for these paths** (locally, not on Vercel). Not tested with the old code: owner pages other than the menu forms, invitations, sign-out, crons, Realtime (the local Supabase address is a dummy). Not rehearsed this time: the failure drill (R5) and the fallback restore (R8); both are the Dec 2 runs below and apply unchanged.

**R4. The sequence, on the copy (the Dec 4 deploy). Rehearsed Dec 2 (2026)** on the dump `prod-public-20261202-1407.dump` (47,811 bytes: 1 restaurant, 1 user, 4 orders), all through `npx tsx scripts/with-localdb.ts --target rehearsal -- <command>`. Every step passed. Times include about 3 s of `npx` and wrapper start-up.

| Step | Command | Result | Seconds |
|---|---|---|---|
| restore | `restore-rehearsal.ps1 -Yes` | drop, create, setup.sql 3.1 s; `pg_restore` 1.0 s | 4.1 |
| migrate status | `npx prisma migrate status` | exactly the nine of section 4 pending; `20261124192048` applied; **exit code 1** (see note 3) | 6.4 |
| migrate deploy | `npx prisma migrate deploy` | applied | 4.9 |
| migrate status | `npx prisma migrate status` | "up to date" | 4.6 |
| backfill, dry run | `npx tsx scripts/backfill-costs.ts --dry-run` | 0 ingredients | 3.4 |
| backfill, real, then again | `npx tsx scripts/backfill-costs.ts` | "changed: 0" both times | 3.3, 3.2 |
| demo seed, dry run | `npm run demo:seed -- --dry-run` | counts printed | 3.0 |
| demo seed | `npm run demo:seed` | done | 4.6 |
| check:inventory | `npm run check:inventory` | PASS | 3.0 |
| check:demo | `npm run check:demo` | PASS | 3.1 |
| check:db-size | `npm run check:db-size` | PASS, 15.7 MB (the local copy, not production's size) | 4.0 |
| SQL checks | section 5 items 2 to 4 and 7 to 13 | every "must" condition met (see note 4) | 1.8 |
| build | `npm run build` | OK | 65.1 |
| smoke | `npx tsx scripts/with-server.ts scripts/smoke.ts` with `SLUG` and `TABLE_CODE` of the demo | 21 PASS, 0 FAIL, 1 SKIP (recipe leak probe: no `RECIPE_PROBE`) | 7.2 |

Local timings are a floor: production adds network latency (about 90 to 100 ms per round trip from the home connection **[Verified]**), and the demo seed took about 25 s from home. A server build under the wrapper inlines dummy `NEXT_PUBLIC_*` values: rebuild before any later run against Supabase. The failure drill is R5 and the OLD code on the new schema is R7.

**Notes from the rehearsal**
1. **Production's default privileges already grant `anon` and `authenticated` nothing** (read from the dump and the unmigrated copy): `postgres`'s default privileges in `public` name neither role, no public table is granted to them, and `anon`, `authenticated` and `service_role` cannot execute `notify_orders_changed()`. So `revoke_order_ping_execute` and `revoke_default_function_sequence_privileges` should find nothing to remove on production. (`supabase_admin`'s own default privileges do name them; they concern only objects `supabase_admin` creates.)
2. **The backfill is a no-op today:** production has no ingredients (the tables are created by these migrations), so it checks 0 and changes nothing.
3. **`prisma migrate status` exits 1 while migrations are pending.** That is expected in C3 and before C7, not a failure.
4. **Section 5 item 13 on the copy** returned its two rows with only `postgres=…`: no `service_role=` entry, unlike the "expected" text (taken from the dev project). Production's function and sequence defaults had none before the migrations either. The conditions that matter (two rows, no `anon=` or `authenticated=`) were met.
5. **First attempt, same day:** the restore applied `setup.sql` with Supabase-style default privileges, which `pg_restore` never revokes, so items 2, 8 and 12 showed grants that production does not have. Fixed: the restore now applies roles and the `realtime.send` stub only, and the default privileges live in `setup-default-privileges.sql`, for `kadence_test` only.

**R5. Failure drill (run 2 Dec 2026, on a fresh restore).** Before `migrate deploy`, a table `ChoiceRecipeLine` was created by hand, so the FOURTH statement of `20261125192932_add_recipes` had to fail.
- **Result:** `add_inventory_ledger` and `add_dish_options` applied; `add_recipes` failed (`P3018`, database code `42P07`, `relation "ChoiceRecipeLine" already exists`); the six later migrations stayed pending; running `migrate deploy` again was refused (`P3009`).
- **The failed migration was NOT atomic.** Left behind: the enum value `CONSUMPTION`, the column `Restaurant.autoHideOutOfStock` and the table `RecipeLine` (everything before the failing statement; nothing after it). Its `_prisma_migrations` row had `finished_at` NULL, `rolled_back_at` NULL, `applied_steps_count` **0** (do not trust that number) and the error in `logs`.
- **Second check, no enum involved:** a table `StockMovement` created by hand made `add_inventory_ledger` fail; its enum type `StockMovementType` and table `Ingredient` stayed. So treat EVERY migration as non-atomic.
- **Recovery that worked** (below): undo by hand, `resolve --rolled-back`, `migrate deploy` (all applied), `migrate status` "up to date", `check:inventory` PASS, `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma` "No difference detected", section 5 queries as in R4.

**Deploy-day recovery, if `migrate deploy` fails in C7**
1. **Stop.** Do not run `deploy` again, do not push. Write down the migration name, database error code and message from the `P3018` output. A dropped connection counts as a failure too: run `migrate status` (PRE) to find where it stopped.
2. **Find what was applied.** Open that migration's `migration.sql` and check each statement's object in the Supabase SQL Editor, in order, until the first one that is missing: tables `SELECT to_regclass('public."Name"');`, columns in `information_schema.columns`, constraints in `pg_constraint`, indexes `to_regclass('public."Name"')`, enum values `SELECT enum_range(NULL::"TypeName");`.
3. **Undo exactly those, in reverse order, in one transaction** (`BEGIN; ... COMMIT;`). Drop only what THIS migration created, after checking that a table to be dropped is empty. Never edit a migration file. Postgres cannot drop an enum value: rebuild the type. The SQL that worked for the drill's `add_recipes` case (without the drill's own injected table):
   ```sql
   BEGIN;
   DROP TABLE "RecipeLine";
   ALTER TABLE "Restaurant" DROP COLUMN "autoHideOutOfStock";
   ALTER TYPE "StockMovementType" RENAME TO "StockMovementType_failed";
   CREATE TYPE "StockMovementType" AS ENUM ('RESTOCK', 'WASTE', 'STOCKTAKE');
   ALTER TABLE "StockMovement" ALTER COLUMN "type" TYPE "StockMovementType" USING "type"::text::"StockMovementType";
   DROP TYPE "StockMovementType_failed";
   COMMIT;
   ```
4. **Remove the cause** (whatever the error names).
5. With PRE: `npx prisma migrate resolve --rolled-back <migration name>`, then `npx prisma migrate deploy`, then `npx prisma migrate status` ("up to date").
6. `npm run check:inventory` and the section 5 queries (section 9 step 2b pattern).
- If you cannot work out a safe undo, stop there: the old site's code ignores the new objects (inference for a PARTIAL state; R7 tested the complete one), so there is time to prepare it. Use the fallback restore (R8) instead. `resolve --applied` after finishing a migration by hand was NOT rehearsed.
- Only the two cases above were drilled. Undo SQL for the other migrations has not been written, on purpose: the general answer is the fallback restore (R8). `CREATE OR REPLACE FUNCTION` and `REVOKE` statements can be run again, so the function and privilege migrations should need no undo (inference).

**R6. Are the migrations transactional? NO (shown by R5, Prisma 7.10.1).** None of the 10 migrations contains `BEGIN`, `COMMIT` or `START TRANSACTION` as transaction control, and Prisma did not wrap the two drilled ones in a transaction: statements before the failing one stayed committed. The earlier assumption that each file commits or rolls back as a whole was wrong. All 10 applied cleanly on the dev project and on the copy of production.

**R7. The old code on the new schema, and Instant Rollback (run 2 Dec 2026).** Fresh restore, `migrate deploy`, then `origin/main` (`d7697ef`) built in a git worktree outside the repository (`npm ci` with its own lockfile) and started on port 3100 through `with-localdb.ts --target rehearsal`; driven in headless Edge, with a throwaway KITCHEN account.

| Path | Result |
|---|---|
| Public menu page by table code | OK |
| QR order | accepted |
| Staff sign-in | OK |
| Orders dashboard, advance one order | OK, moved to the next column |

No server errors. The only browser errors were the refused WebSocket to the dummy local Supabase address (Realtime was therefore NOT tested; neither was the real `realtime.send`).

**Is Instant Rollback safe after C7?** For those four paths, **yes** (locally, not on Vercel). Conditions and limits:
- **It must still target the 24 Nov deployment.** Hobby can only go back to the immediately previous deployment: a second deploy of the new code (for example after changing a variable) removes the old code as a target.
- **After C10 (demo seeded)** the old code knows nothing about demo restrictions, and demo sessions issued by the new code stay valid in the database, with the owner's full rights over the demo restaurant. After ANY rollback, delete them (not rehearsed): `DELETE FROM "session" WHERE "userId" IN (SELECT id FROM "user" WHERE email LIKE '%@demo.invalid');`
- **Data written by the new code** (dish options, line notes, stock) is ignored by the old code: an order with options would show without them (inference, not tested).
- **Not tested:** the owner pages (menu editor, tables, team), invitations, sign-out, keep-alive, the demo restaurant under old code, and what Vercel does with the cron jobs on a rollback.

**R8. Fallback restore: empty `public` and restore the pre-migration dump (rehearsed locally and on Supabase dev, 2 Dec 2026).**

**For a real emergency only.** The restore holds exclusive locks on every table until it commits, so **the site stalls for about a minute** (the transaction took 54.5 s and 62.5 s on dev from home; production holds less data and was not measured), and every write made after the dump is lost.

**Which recovery.**
- **Quick recovery (R5):** `migrate deploy` failed, you can name every object the failed migration left, the undo SQL is short (the drilled `add_recipes` case is written out), the cause can be removed, and you want to finish the deploy today. Nothing already written is lost.
- **Fallback (here):** anything else. The partial state is unclear, the failed migration is not the drilled one and its undo is not obvious, a recovery step fails, C8 or C9 shows damage you cannot explain, or you give up on today's deploy and want the database as it was. **It loses everything written after the dump** (orders from the live site included).
- **Not for a code problem:** if the migrations succeeded and only the new code misbehaves, roll back the code (C11); the old code runs on the new schema (R7).
- **After the push (C11):** roll back the code FIRST. The new code cannot run on the old schema.

**Command (yourself, from the repository root, in a PowerShell window you close afterwards):**
```powershell
powershell -ExecutionPolicy Bypass -File scripts\localdb\fallback-restore.ps1 -Dump C:\Users\soufi\Desktop\kadence-handoff\prod-public-<yyyyMMdd-HHmm>.dump
```
1. Hidden prompt: paste the **SESSION pooler** URL (the `DIRECT_URL` value, port 5432). It refuses port 6543, the direct host, any non-pooler host and the dev project.
2. It prints the masked ref, pooler region, database, and the dump's name and time. Check all of them, then type `yes`. Anything else cancels without connecting.
3. In **one transaction** (`psql --single-transaction`, 10 s lock timeout) it runs `scripts\localdb\empty-public.sql` (drops every object in `public`, no `CASCADE`; the schema and its ACL stay; it also removes `postgres`'s default grants in `public` to `anon`, `authenticated` and `service_role`, which the dump's own default-privilege entries then grant again, so the restored objects do not pick up extra grants), then the SQL that `pg_restore --no-owner` generates from the dump. If anything fails, nothing changes. Skipped archive entries: the schema's creation, comment and ACL, and `supabase_admin`'s default privileges (never touched).

**Then** (PRE preamble): `npx prisma migrate status` must list the migrations that were pending at C3 (the two of section 4 for the third update) as pending again (exit code 1 is expected); section 5 items 2 to 4 and 13 (items 7 to 10 and 12 concern objects that no longer exist); open the live site's menu and place an order. To try the deploy again: fix the cause, take a NEW dump (C4), then C7.

**Rehearsed locally** on a fresh restore of the production dump, after `migrate deploy` (24 applied; superuser):

| Step | Result | Seconds |
|---|---|---|
| fallback restore (whole command) | 16 tables, 15 migrations applied | 7.3 (transaction 1.0) |
| compared with the fresh, unmigrated copy | identical: schema dump, data dump, default privileges, schema ACL and comment, row counts, section 5 output | |
| `migrate status` | the same nine pending | |
| `migrate deploy` again | up to date; `check:inventory` PASS; `migrate diff` "No difference detected" | 4.8 |
| failure injected during the restore half | exit 1; schema, data and privileges unchanged | |
| from a half-migrated state (17 applied, R5's injection) | identical to the fresh copy; `deploy` then succeeds | |

**Rehearsed on Supabase dev** (`-DevTest`, a dev dump restored over dev itself; `postgres` is not a superuser there; session pooler; PostgreSQL 17.11):
- First run: no errors, 54.5 s, but NOT identical: `service_role` gained EXECUTE on `notify_orders_changed()` (dev's default privileges grant it on every new function, and a dump never revokes). Fixed in `empty-public.sql`, reproduced and checked locally, the grant revoked on dev by hand.
- Second run, new dump: OK, 62.5 s (whole command 70.8 s), no permission errors; row counts, section 5 output, object and default privileges, constraints and indexes identical; `check:inventory` PASS; `migrate status` up to date. `check:demo` failed only because the dev demo had not been reset that day (it failed the same way on the dump taken before any fallback).
- On dev the restored state equalled the state before: undoing a real migration there was not part of it (that is the local table above).

**Still not verified:** production itself; lock waits and behavior with the live app connected; whether the running old deployment needs anything afterwards (its pooled connections saw the objects replaced); the production prompt path beyond its refusals and the "no" answer (the dev-project refusal was not exercised). A permission error rolls everything back; then stop and read the message. Only `public` is restored (the dump holds nothing else).

---

## 0. What this deployment is: a free-tier setup for a product under construction

Kadence is presented as a **JC PROD product under construction** (live demo, subscriptions not open yet). This runbook sets it up on **Vercel Hobby** and **Supabase Free**, with test data only. That shapes the setup:

1. **Vercel Hobby is for non-commercial use only.** Vercel's [Terms of Service](https://vercel.com/legal/terms), section 4 "Hobby Plan": *"You shall only use the Services under a Hobby plan for your personal or non-commercial use."* **The landing page now presents Kadence as a commercial product of JC PROD**, so whether Hobby is allowed for it is a real question: **decide the hosting plan (Hobby, Vercel Pro or another host) BEFORE the site is made public**, and read the current terms yourself (not legal advice; not checked against Vercel since 24 Nov 2026). At the latest, the **first restaurant that pays** requires a paid plan (checklist below). **Decided 1 Dec 2026: stay on Hobby for now, move to Pro before any paying customer; the demo stays in the production Supabase project for now** (a separate project for it needs a paid organization while dev and production are both active, section 10c).
2. **Supabase Free projects pause when inactive.** Per Supabase's [Free project pausing](https://supabase.com/docs/guides/platform/free-project-pausing) page: *"Supabase pauses Free Plan projects that show low activity over a 7-day period"*, with *"A warning email roughly one week before the pause takes effect"*. *"You can restore a paused project for up to 1 year after it was paused"* (from the dashboard; (one image on Supabase's [upgrading](https://supabase.com/docs/guides/platform/upgrading) page still says "90 Days Remaining"; the text on both pages says 1 year)). The daily keep-alive cron (section 7 and section 9 step 5) is there to prevent the pause. Free also has **no automatic backups**.
3. **One function region.** Hobby allows a single region ([docs](https://vercel.com/docs/functions/configuring-functions/region)). `vercel.json` sets `dub1` (Dublin, AWS eu-west-1), the same region as the production database: that is all this app needs.
4. **One firewall rate-limit rule** on Hobby (section 8).
5. **Cron at most once a day, at an imprecise time.** Per Vercel's [cron usage and pricing](https://vercel.com/docs/cron-jobs/usage-and-pricing): Hobby crons run *"Once per day"* with *"Per-hour (±59 min)"* precision: *"a cron job configured as `0 1 * * *` (every day at 1 am) will trigger anywhere between 1:00 am and 1:59 am."* A more frequent schedule makes the **deployment fail**. Vercel also does not retry a failed cron run. Ours is `0 3 * * *` (03:00–03:59 UTC, off-peak in Morocco).
6. **A separate production Supabase project.** Never point the deployment at the development database.
7. **Better Auth rate limiting [Done in code].** Counters are stored in the database (`rateLimit` table). One check remains after the first deploy: section 9, step 4.
8. **Staff tools and the customer menu require JavaScript [Done in code].** Form posts without the `next-action` header are refused with 405 (workaround for vercel/next.js#99756; section 8b, with an optional Firewall rule as a second layer).

**What changes when a real customer arrives** (before the first paying restaurant uses it):

- [ ] **Paid hosting plan** (Vercel Pro or another host): Hobby's terms exclude commercial use. **Owner rule (Dec 11): switch to Pro BEFORE the first beta restaurant is onboarded** (the landing may say "Free during the beta" on Hobby; onboarding waits).
- [ ] **Paid database plan with backups** (Supabase Pro: daily backups kept 7 days, no inactivity pausing); then the keep-alive cron is no longer needed.
- [ ] **Your own domain, set up BEFORE printing any QR code.** Every QR code contains the full URL; codes printed for `something.vercel.app` all break when you move to your own domain.

---

## 1. Pre-flight checks [Local]

Start every shell with `eval "$(fnm env --shell bash)"` and check that `node -v` starts with v24; check that ports 3000 and 3100 are free (HANDOFF standing rules).

```powershell
npm ci
npm run check:messages
npx tsc --noEmit
npx eslint lib app components scripts
npm run check:contrast
npm run check:styles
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

**`npm run verify`** runs the full suite in 49 steps (static checks, both npm audits, unit, database, server and heavy suites, landing, smoke, inventory/demo/size checks, leftover finder; about 2.5 hours; `-- --list`, `-- --only a,b`). The owner's run on 5cc920b passed 46 of 49 and the three failures were fixed by 615d26e (cross-spawn) and a7388e4 (test-reorder), checked individually **[Verified]**, so no full rerun is required before this deploy. `verify` does not replace the production-side checks below.

**`npm audit signatures` [Unverified]:** 342 of the 746 entries in `package-lock.json` have no integrity hash **[Verified by count]**; whether that command passes with them has not been checked. If it fails, report it; do not edit the lockfile to make it pass.

**Session time zone (UTC).** On Dec 6, 2026 the owner set `ALTER DATABASE postgres SET timezone TO 'UTC'` on BOTH Supabase dev and production, by hand in the SQL Editor, and confirmed it in `pg_db_role_setting`. The app also asks for UTC on every connection (`lib/db-session.ts`, `-c timezone=UTC`), but the Supabase pooler ignores startup options, so on Supabase this database setting is what keeps sessions in UTC. Since Dec 6 `check:tz` also fails unless the app connection's session is UTC and a Date parameter round-trips unchanged. Do not remove the setting; re-apply it to any new or restored Supabase project before the app connects.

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

## 2. GitHub (done): the private repository and pushes

The private repository exists and `origin/main` is the code Vercel built on 24 Nov (`d7697ef`). Pushing is `git push origin main`, only on the owner's explicit go (checklist step C11) and only after the secret scan of section 1 is clean: all the new commits go out with their whole history. The repository is private now; if it ever becomes public, its whole history becomes public too.

**[Dashboard]** Recommended: in the repo's **Settings → Code security**, enable **Dependabot security updates**. When reviewing its pull requests, remember: Prisma must stay on 7.x (Prisma 8 is incompatible with Better Auth's adapter).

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

**Backup first.** On a brand-new project there is nothing to lose. For every later migration: Supabase Free has no automatic backups, so export first with the dump of checklist step C4 / section R2 (`pg_dump`; Supabase's docs recommend `supabase db dump`, but whether the Supabase CLI is installed here is unknown). Production has no real customer data (1 Dec 2026), yet the dump is still the only undo for a migration. Write down the time.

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

**Expected pending on production for the third update: TWO migrations** (written 10 Dec 2026 from the repository; the rehearsal of section R and `migrate status` in checklist step C3 are the truth), in this order:
1. `20261206210000_order_status_changed_at`: `Order.statusChangedAt TIMESTAMP(3)`, nullable, no default, no backfill (NULL = the order has not moved since it was placed; the board then uses `createdAt`). Metadata-only.
2. `20261208000000_menu_item_photo`: `MenuItem.imageUrl`, `thumbUrl` (TEXT), `imageWidth`, `imageHeight` (INTEGER), all nullable, then the CHECK `MenuItem_photo_all_or_none` (all four set with both sides 1 to 1200, or all four NULL). Every existing row has four NULLs, so the CHECK validates at once. Two statements: not atomic (R6).

Neither touches RLS, grants, functions or the trigger. Old code ignores both (it never names the columns). No backfill, no seed step: the demo reset of checklist C10 fills both for the demo.

**History: the nine migrations of the Dec 4 deploy** (applied then; listed for reference, in the order they ran):
1. `20261124223318_add_inventory_ledger`: ingredients and stock movements.
2. `20261125154436_add_dish_options`: dish option groups and choices, their translations, order-line choice snapshots and `OrderItem.note`; two CHECK constraints on `priceDelta`.
3. `20261125192932_add_recipes`: `RecipeLine`, `ChoiceRecipeLine`, `Restaurant.autoHideOutOfStock` (default false), the index `StockMovement_orderId_idx`, the enum value `CONSUMPTION`, and two CHECK constraints on `quantity`.
4. `20261125204141_add_ingredient_costs`: `Ingredient.avgCostMicro`, `StockMovement.valueCentimes` and `unitCostMicro`, `Order.costComplete` (all nullable), and five CHECK constraints (columns only, no RLS change).
5. `20261125221200_add_restaurant_is_demo`: `Restaurant.isDemo` (default false; column only).
6. `20261125230000_order_ping_skip_flag`: replaces the realtime trigger FUNCTION `notify_orders_changed()` with the same body plus an early return when the transaction-local setting `kadence.skip_order_ping` is `on` (used only by the demo reset). The trigger itself, SECURITY DEFINER, `search_path` and privileges are unchanged.
7. `20261126090000_revoke_order_ping_execute`: revokes EXECUTE on `notify_orders_changed()` from `anon`, `authenticated` and `service_role` (Supabase's default privileges grant it to them directly; `REVOKE ... FROM PUBLIC` does not remove those grants). Triggers do not check EXECUTE when they fire, so the realtime ping keeps working. Each role is checked in `pg_roles` first, so it replays on a plain shadow database.
8. `20261126221057_add_throttle_bucket`: the `ThrottleBucket` table (our own fixed-window throttle for the one-click demo sign-in `/api/demo-login`; keys are HMAC hashes, never raw IPs), RLS enabled in the same migration, CHECK `count >= 0`.
9. `20261127180000_revoke_default_function_sequence_privileges`: changes only DEFAULT privileges (`pg_default_acl`) for objects that `postgres` creates LATER in `public`: new functions no longer grant EXECUTE, and new sequences no longer grant USAGE/SELECT/UPDATE, to `anon` and `authenticated` (Supabase's defaults did). `service_role` and every EXISTING object are unchanged. Each role is checked in `pg_roles` first, so it replays on a plain shadow database.

They were all additive or behavior-preserving (new tables, new columns with defaults or nullable, one new enum value, one function body with an opt-in early return, a privilege revoke on a trigger function, default privileges for future objects), so code that predates them keeps working. Each enables RLS on its new tables in the same migration (checked in section 5, items 3, 7, 8 and 12). On Dec 4 they ran with the block above, then the cost backfill and the first demo seed below (both one-time; kept as reference).

**Reference (run once on Dec 4): the cost backfill** (after migration 4 of the history list): `scripts/backfill-costs.ts` computes each ingredient's average cost from its existing costed restocks. It never invents values for old consumption and waste movements (they stay "unknown") and never touches `Order.costComplete`. It refuses to run unless `DATABASE_URL` and `DIRECT_URL` are BOTH set and point at the same project, so set both, to the PRODUCTION values (transaction pooler and session pooler, same project ref):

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

**Reference (run once on Dec 4; since then the daily reset rebuilds it): the demo restaurant** (after migrations 5 and 6, and after the backfill): `npm run demo:seed` creates "Café Atlas" (slug `demo`, `isDemo`), its three PUBLIC demo accounts (`owner@`, `kitchen@`, `waiter@demo.invalid`) and 30 days of history; the daily cron `/api/demo-reset` keeps it fresh afterwards. It refuses to run unless both URLs point at the same project, and refuses to touch a restaurant with slug `demo` that is not marked `isDemo`. `DEMO_PASSWORD` (at least 16 characters, its OWN value, never a reused secret; it is never shown anywhere: only the server uses it, in `/api/demo-reset` and the one-click demo sign-in `/api/demo-login`) must be the SAME value you put in Vercel (section 7):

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

**Rollback, honestly.** Prisma migrations are **forward-only**: there is no "down" command. If a migration is wrong, the fix is a **new** migration that undoes it, or the fallback restore of the dump taken just before it (section R8; loses everything written since). A Vercel rollback (section 10) only rolls back **code**, never the database. That is why schema changes should be backwards-compatible: add first, remove later. A failed migration leaves its earlier statements behind (not atomic); the rehearsed recovery with `prisma migrate resolve` is in section R5.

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
13. **Default privileges for future objects** (after `revoke_default_function_sequence_privileges`). Must return exactly TWO rows for owner `postgres` (types `S` = sequences and `f` = functions), and neither `acl` may contain `anon=` or `authenticated=` (expected: `postgres=…/postgres service_role=…/postgres`). On the copy of production (rehearsal, 2 Dec 2026) both rows show only `postgres=…`, with no `service_role=` entry. Rows owned by `supabase_admin` are Supabase's own and are not changed by this migration:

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

1. (Done on 24 Nov: project `kadence`, team `soufiane-aitali`; only for a new project.) **Add New → Project → Import** the GitHub repository. Framework preset: **Next.js** (auto-detected). Leave the build and install commands at their defaults: `npm install` runs `postinstall` (`prisma generate`), then `npm run build`.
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

   **State on 1 Dec 2026:** production has `DATABASE_URL`, `BETTER_AUTH_SECRET`, `CRON_SECRET`, `BETTER_AUTH_URL`, `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (set by the owner **[Verified]**). Missing: `DEMO_PASSWORD` and the seven optional values `NEXT_PUBLIC_CONTACT_EMAIL`, `_CONTACT_PHONE`, `_CONTACT_WHATSAPP`, `_PORTFOLIO_URL`, `_REPO_URL`, `_LEGAL_URL`, `_PRIVACY_URL`. A search of the code (`app`, `lib`, `components`, `proxy.ts`, `next.config.ts`, `prisma.config.ts`) on 1 Dec found exactly these names, no other and no mismatch **[Verified]**. `DIRECT_URL` is read only by scripts and the Prisma config and must stay out of Vercel.

   - Do **not** add `DIRECT_URL` (only Prisma migrate commands need it, on your machine) and do **not** add `NODE_ENV` (setting it can make the install skip devDependencies and break `prisma generate`).
   - **EVERY `NEXT_PUBLIC_` value (the Supabase pair and the seven contact variables) is PUBLIC and inlined at BUILD time** (and the landing page is prerendered): add them in Vercel BEFORE the build, and redeploy after any change. An invalid or missing value is simply not shown (never a placeholder); `npm run check:env` prints a WARN for invalid ones. They are never committed (`.env.example` has the names only).
   - **What fails where [Verified in code, 1 Dec 2026].** The production BUILD fails only when `NEXT_PUBLIC_SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` is missing (`next.config.ts`). `DATABASE_URL`, `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` are checked at runtime (`requireInProduction`): the build can succeed and requests then fail. `DEMO_PASSWORD` is read only when the demo seed, `/api/demo-reset` or `/api/demo-login` runs (missing or under 16 characters is an error there and nowhere else); a missing `CRON_SECRET` makes both crons answer 401. The optional `NEXT_PUBLIC_*` values are never required, but they are inlined at build time, so add them BEFORE the build.
   - **Changing a variable never affects an existing deployment.** Redeploy after every change.
   - Generate the secret locally (prints a 44-character random string; paste it straight into Vercel):

     ```powershell
     $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)
     ```

     For `CRON_SECRET` use hex instead (64 characters, letters and digits only, safe in an HTTP header as Vercel's docs ask):

     ```powershell
     $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString("x2") })
     ```
3. **Region**: the repo's `vercel.json` sets `"regions": ["dub1"]`. Vercel's [region table](https://vercel.com/docs/regions) lists `dub1` as **eu-west-1, Dublin, Ireland**, the same AWS region as the production Supabase project (Vercel: *"Functions should be executed in the same region as your database, or as close to it as possible"*; the default is Washington, `iad1`). If the Supabase project is ever in another region, change this to the matching Vercel code first. After the first deploy, confirm it under Settings → Functions. Hobby allows a single region. **This update moves the functions from `fra1` (Frankfurt, what the 24 Nov deployment uses; origin/main's `vercel.json` says `fra1`) to `dub1`**, next to the eu-west-1 database, so queries no longer cross Europe **[Verified: the two `vercel.json` files and the database region]**. Check after the deploy (checklist C11, section 9 step 7): Settings → Functions shows Dublin, and runtime logs of a request show the `dub1` region.
4. **Deploy only `main` (no preview deployments).** By default every push to another branch builds a preview, and those builds **fail** here: the Preview scope has no environment variables (on purpose: previews must never get the production database). The simplest fix is Vercel's documented [`git.deploymentEnabled`](https://vercel.com/docs/project-configuration/git-configuration) setting in `vercel.json`:

   ```json
   "git": { "deploymentEnabled": { "**": false, "main": true } }
   ```

   The docs say branch names accept minimatch patterns and that *"If a branch matches multiple rules and at least one rule is `true`, a deployment will occur"*, so `main` deploys and every other branch is skipped. The pattern is `**` because a minimatch `*` does not match `/`, so branches such as `dependabot/...` would match no rule and deploy by default (checked locally with minimatch 3.1.5; that Vercel matches the same way is **[Unverified]** until C14). The docs show no main-only example, so this exact combination is inferred from those two rules: **after adding it, push test branches once, one with a slash in its name (checklist C14), and check that no deployment starts, and that `main` still deploys.** **It is added in the deploy checklist (step C6) as its own commit BEFORE the push of `main`.** Failure mode if the inference is wrong: `main` would not build either, which shows at once after the push (no build starts); undo by reverting that commit, or use the dashboard alternative below. The test-branch check is checklist step C14. Alternative (dashboard): Settings → **Build and Deployment** → **Ignored Build Step** → "Only build production"; skipped builds then show as **Canceled** (and still count as deployments). Cron jobs run on production deployments only either way.

   If you later want previews: give the Preview scope its own variables pointing at the **development** database, with its own `BETTER_AUTH_SECRET` (sign-in on preview URLs is untested).
5. **Deploy.** (Done on 24 Nov.) There is no custom domain yet: production is `kadence-sandy.vercel.app`. When one is added: **Settings → Domains → Add**, follow the DNS instructions at your registrar, wait for the certificate, set `BETTER_AUTH_URL` to it and **redeploy**; print no QR code before that.

---

**Content Security Policy (not set yet).** The app has ONE inline script: the theme initializer in the `<head>` of `app/[locale]/layout.tsx` (`lib/theme.ts`, rendered through `components/inline-script.tsx`), which sets the light/dark theme before the first paint. A strict CSP (`script-src` without `'unsafe-inline'`) BLOCKS it: the page would then flash the default theme and ignore a stored choice. If you add a CSP later, give this script a nonce (Next.js guide "Content Security Policy": a per-request nonce from the proxy, read with `headers()`; note that reading headers makes pages dynamic) or allow its exact SHA-256 hash in `script-src`, and re-run `scripts/test-theme.ts`.

---

## 8. Vercel Firewall: a loose flood guard for public ordering [Dashboard]

The app already limits orders per table and per restaurant in the database. The firewall adds a **per-IP** guard against floods. Keep it **loose**: every customer in a restaurant shares one public IP.

Checked against Vercel's current docs on 24 Nov 2026 ([rate limiting](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) and the rule configuration reference):

- **Status 1 Dec 2026 (owner, dashboard):** this rule already exists as "ordering flood guard", active, in **Log** mode, with the settings below; Vercel's managed rule sets are on in log mode. The step now is only to switch it to Rate Limit after real traffic (checklist C15). What follows describes the rule.
- Project → **Firewall** → custom rule with a **Rate Limit** action.
- **Conditions** (both must match):
  - **Request Path** *contains* `/r/` (covers `/r/...` and `/en|fr|ar/r/...`; ordering is a server action, which POSTs to the **page URL**, not to `/api`);
  - **AND Method** *equals* `POST`.
- **Rate limit settings**: algorithm **Fixed Window**; **Time Window** 600 s (10 min); **Request Limit** 60; **key**: IP.
- **Postponed (owner, 14 Dec 2026):** keep **Log** until a beta restaurant has had a busy service and the Log hits are reviewed (restaurant Wi-Fi and Moroccan mobile CGNAT put many real customers behind one IP). When switching, consider raising the limit from 60 to about 150 to 200 per 10 minutes.
- **Action**: it is **Log** now. After the deploy, watch the Firewall **traffic** view for a few days; if real ordering stays well below the limit, switch THIS rule's action to **Rate Limit (429)** (edit the rule, do not add a second one: Hobby allows one).
- **Changes only take effect after Review Changes → Publish.** Saving a rule without publishing does nothing.
- Optional extra condition: **Server Action Name**. Documented, not verified for our action names; leave it out unless you check what name Vercel sees for the order action.
- Hobby limits: **1** rate-limit rule (out of 3 custom rules), so this is the only one; time window 10 s to 10 min; keys **IP** and **JA4**; **counters are per region**, so the limit can be slightly exceeded.
- **Never read client IPs in application code** unless the app runs behind Vercel (which overwrites `x-forwarded-for`); anywhere else that header can be forged.
- **The one-click demo sign-in `POST /api/demo-login` is a good candidate for the same flood guard.** The app already throttles it in the database (5 per minute per client, keyed by an HMAC of the IP; 10 per minute for clients without a single trustworthy address; 30 per minute in total; `lib/throttle.ts`), and the firewall would stop floods before they reach a function. Hobby allows only ONE rate-limit rule, so this means widening the existing rule rather than adding one: an extra condition group **Request Path** *equals* `/api/demo-login` AND **Method** *equals* `POST`, combined with OR with the ordering conditions. Whether Hobby's rule editor offers OR between condition groups was NOT checked; if it does not, keep the ordering rule as it is (the in-app throttle still applies).
- **The order status lookup `POST /api/order-status`** (the customer's confirmation screen, every 15 s) is limited in the database, per minute: **12** per address and order, **1200** per address (a restaurant's customers share one), **3000** in total; over any of them it answers 429 and the screen asks again later (`lib/order-status.ts`). Each lookup writes up to three `ThrottleBucket` counters; the daily keep-alive deletes the old ones. The firewall rule above does not need to cover it.
- The app reads `x-forwarded-for` only for its own throttle (demo sign-in, demo writes, the order status endpoint): it trusts the header only when it holds exactly ONE address (Vercel's docs: "we currently overwrite the X-Forwarded-For header and do not forward external IPs"); otherwise the request shares the `unknown` bucket. Raw IPs are never stored or logged (`ThrottleBucket.key` holds only the hash).

## 8b. Form posts without JavaScript: the guard, and a Firewall rule as a second layer [Done in code / Dashboard]

**Why.** Workaround for [vercel/next.js#99756](https://github.com/vercel/next.js/issues/99756) on Next.js 16.4.x with Cache Components: all restaurants' pages of one route share ONE cached page shell; a successful action that revalidates it makes it stale, and a form posted WITHOUT JavaScript (no `next-action` header) to that route then never gets a response; it runs until the function time limit, for every restaurant (HANDOFF section 9l). The demo owner account is public (one-click sign-in), so anyone could arm the shell and send such posts: resource abuse on a free plan.

**Layer 1, in code (always on, no switch):** `proxy.ts` runs `lib/action-post-guard.ts` before next-intl and answers every `POST` to a page route WITHOUT the `next-action` header with **405** `Allow: GET, HEAD`, `Cache-Control: no-store`, body `JavaScript is required for this action.` (no redirect). `/api/*`, `/_next/*`, `/_vercel/*`, files with a dot and `/__*` are not affected; GET, HEAD and OPTIONS are unchanged. Browsers with JavaScript always send the header (React intercepts the submit and Next's `callServer` fetch sets it), so **staff tools and the customer menu require JavaScript**; a form submitted before the page has finished loading its scripts also gets the 405 page (rare; reloading fixes it). Tests: `scripts/test-action-post-guard.ts` (unit; through `scripts/with-server.ts` also HTTP) and `scripts/probe-action-hang.ts` (exits 0 with the guard).

**Layer 2, Vercel Firewall (optional, stops the request before any function runs):** Project → Firewall → custom rule, action **Deny**:
- **Method** *equals* `POST`
- AND **Request Path** *matches regex* `^/(en|fr|ar)/(kitchen|invite|r)(/|$)` (staff pages, invitations, customer menus)
- AND **Request Header** `next-action` **does not exist**.
Vercel's current docs (CLI firewall reference, checked 28 Nov 2026) list the header operators `ex` (exists) and `nex` (does not exist), with `key` for the header name and an optional `neg`; their own example is "requests without an Authorization header": `{"type":"header","op":"ex","key":"Authorization","neg":true}`. So "absent" IS expressible: `{"type":"header","op":"nex","key":"next-action"}`. Whether the dashboard editor labels it "does not exist" or "is missing" was not checked (the CLI `vercel firewall rules add --condition ...` takes the JSON form). Hobby allows **3 custom rules in total** (1 of them a rate-limit rule, section 8, already used by the ordering guard), so this rule takes the second slot. Start with **Log** for a day, then **Deny**. The in-code guard stays either way. **Status 1 Dec 2026: this rule does not exist yet** (optional).

**When to remove the guard.** Only after a STABLE Next.js release contains PR #100740 ("Render complete HTML documents after MPA Server Actions"; on 28 Nov 2026 it is only in the 16.5 canaries, not in 16.4.6): upgrade in a throwaway copy, remove the guard THERE, build, and run `npx tsx scripts/with-server.ts scripts/probe-action-hang.ts`. It exits 1 while the bug exists. Only if it exits 0 without the guard (and the default scenarios c, d, e show no hang) may the guard be removed from the real app; keep the Firewall rule until then too.

---

## 8c. Deployment protection: the public site must not ask for a Vercel login [Dashboard]

**Observed 1 Dec 2026 (owner, one look):** the project's protection is "all deployments except custom domains", and in a private window `https://kadence-sandy.vercel.app` shows the site, so the production domain is public today **[Verified once]**.

**Why it matters.** The landing page, the public demo and every table QR code open the production domain. A Vercel login wall in front of it would make them all useless, for customers and for you on a phone.

**What should stay protected.** Preview deployments and, by my reading of Vercel's docs **[Unverified]**, the unique per-deployment URLs (`kadence-<hash>-….vercel.app`). So: use only the production domain for smoke tests, QR codes and `BETTER_AUTH_URL`; to test a unique deployment URL from the command line, `vercel curl <path> --deployment <url>` handles protection (Vercel CLI docs).

**Check after every deploy (checklist C12).** In a private window, open `https://kadence-sandy.vercel.app/en`: it must show the site. From PowerShell, `curl.exe -sI https://kadence-sandy.vercel.app/en` must not answer 401 and must not redirect to a vercel.com login.

**If it asks for a login.** Settings → **Deployment Protection** → **Vercel Authentication** → choose the scope that protects previews but excludes the production domain (in Vercel's wording as I know it, "Standard Protection"; the exact label is **[Unverified]**, read what the dashboard says it covers), not the scope that covers all deployments. Save, then repeat the check; whether a redeploy is needed is not known. Do not enable Password Protection (Vercel's docs say it may incur charges).

**Crons.** Vercel calls the production deployment. Whether the crons run normally while protection is on for other URLs is **[Unverified]**: the by-hand trigger and the log check of section 9 step 5 decide it.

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
   - **[Dashboard] Node.js runtime:** Vercel → project → **Settings → Build and Deployment → Node.js Version** must be **24.x** (`engines` in package.json pins it too). Read the version from the build log of the C11 deployment if it is printed there; do NOT redeploy on deploy day to find it (C5: one deployment). On a later day, Vercel's docs say to run `node -v` in the build command (temporarily set it to `node -v && npm run build`, read the build log, then set it back). `npm run check:tz` recommends **24.22.1 or later** (the Morocco time-zone change of 2026-09-20); an older runtime only affects `Intl`, which the app does not use for displayed times (they come from the database's offsets, see 2b), so note the version and the warning status here rather than treating it as a failure.
   - **[By hand] Realtime ping behind the throttle:** with the kitchen board open on one device, place an order from a phone: it must appear within about 3 seconds without reloading (the first ping refreshes at once). Place two orders a second apart: both appear, and the board refreshes at most once every 3 seconds (`lib/refresh-throttle.ts`). Switch to another tab, place an order, come back: the board refreshes once when it becomes visible. If nothing appears within 30 seconds, the realtime ping is not arriving (the 30-second polling fallback still shows it): check section 5, item 6 (Realtime public access).

7. **Things never verified on Vercel (all **[Unverified]** until this step passes).** Local runs cannot show these; each needs the deployed domain:

   | What | Check | Pass |
   |---|---|---|
   | **Function region** (`dub1`, new) | Vercel → Settings → Functions; Logs → open one request: its region | Dublin / `dub1`, not `fra1`. Note a page's server time before and after: it should drop |
   | **Node version** | Build log; Settings → Build and Deployment | 24.x (the dashboard said 26.x on 1 Dec; `engines` should override it, not yet observed) |
   | **HSTS** | `curl.exe -sI https://kadence-sandy.vercel.app/en` | `strict-transport-security` present. Vercel's docs promise it on custom domains; on `*.vercel.app` it was not checked. If absent here, note it and re-check on the custom domain later |
   | **`__Secure-` cookie** | Step 6, first bullet. Repeat after a one-click demo sign-in (`/api/demo-login` is a separate path) | `__Secure-better-auth.session_token`, Secure, HttpOnly, SameSite Lax |
   | **`x-forwarded-for`** | Step 4 (log search and `rateLimit` query). For the demo throttle: sign in once on Wi-Fi and once on mobile data, then `SELECT count(DISTINCT "key") FILTER (WHERE "key" LIKE 'demo-login:ip:%') AS demo_login_clients, count(DISTINCT "key") FILTER (WHERE "key" LIKE 'order-status:ip:%') AS order_status_clients, count(*) FILTER (WHERE "key" LIKE '%:unknown') AS shared_unknown_rows FROM "ThrottleBucket";` (query 2b; the old `count(DISTINCT key)` always reads 2 because every request also writes a `:global` key) | no `could not determine a client IP`; every `shared_bucket` false; `demo_login_clients` >= 2, `order_status_clients` >= 2 from two networks, `shared_unknown_rows` 0 |
   | **Next.js action guard** | `curl.exe -si -X POST https://kadence-sandy.vercel.app/en`; then place a normal order in a browser | 405, `Allow: GET, HEAD`, body "JavaScript is required for this action."; the browser order works. Do not run `probe-action-hang.ts` against production |
   | **Pool behavior** (`attachDatabasePool`, 10 connections per instance) | Supabase → Reports → Database connections; logs after 20 parallel read-only GETs of the demo menu and after the first demo reset | no `P2024`, `P2028`, "too many clients" or `demo-reset failed` lines; connections stay well under the plan's limit (read it in Database → Settings; section 10c) |
   | **Prisma timeout guard** | A timeout cannot be forced safely on production. Search the logs for `P2028` and "transaction had already ended"; run `npm run check:inventory` after day 1 and weekly | none, or only rare `P2028`; inventory exits 0 (it would catch a leaked statement committing) |
   | **Demo reset on Vercel** | Trigger `/api/demo-reset` by hand (step 5); read its duration in the logs | status 200, well under 120 s (the transaction limit); record the seconds in section 10c |
   | **Deployment protection** | Section 8c | the production domain is public |

8. **Dish photos on production** (owner account of a REAL restaurant, never the demo; the store is C5b's `kadence-prod`, OIDC):
   - **iPhone (Safari):** owner menu editor → a dish → Edit → Add photo → take or pick a photo (iPhone photos are HEIC; Safari decodes them itself) → move the square → Save photo. *Pass:* "Photo saved.", the row shows the thumbnail, the customer menu still works.
   - **Android (Chrome):** the same with a camera photo. *Pass:* the same.
   - **Replace, then Remove** on one of them. *Pass:* "Photo removed.", the row shows the tinted tile again; the old file URLs answer 404 within a few minutes (the CDN may keep a copy up to a month by design; the URL is never reused).
   - **A desktop browser with a HEIC file** (Edge or Chrome on Windows cannot decode HEIC). *Pass:* "This photo format isn't supported. Use JPEG, PNG or WebP.", nothing uploaded.
   - **Logs:** the next keep-alive run prints `dish-photo sweep: listed …, orphans 0, …, missing 0`. Vercel → Storage → `kadence-prod` shows the files and the usage.
   - Any failure: the photo stays off and menus show tiles; nothing else depends on it.

---

## 10. When something breaks

- **Roll back the code**: Vercel → Deployments → a previous good deployment → **Instant Rollback**. Hobby can roll back only to the **immediately previous** deployment. A rollback does **not** change environment variables and does **not** touch the database. **After ANY rollback, delete the demo sessions** with the SQL of section R7. Afterwards, automatic promotion of new deployments is paused: re-enable it from the deployment's menu once fixed.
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

**Weekly: Vercel Blob usage** (dish photos). [Dashboard] Vercel → Usage (or the store's page): storage against 1 GB, data transfer against 10 GB a month, simple operations against 10K and advanced operations against 2K a month (Hobby). Over any of them, Vercel blocks the store for 30 days with no charge: menus keep working and show the tinted tiles instead of photos, and uploads answer "photo storage unavailable". At 80% of any limit, tell the owner before the month ends. Also read the daily keep-alive log line `dish-photo sweep: listed …, orphans …, deleted …, missing …` (Vercel → Logs, `/api/keep-alive`): `missing` above 0 means a row points at a file that is gone.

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

## 10c. Free-plan limits that can bite (Vercel Hobby, Supabase Free)

Values below are **[Unverified]** unless marked: none was re-read in the vendors' docs when this was written (1 Dec 2026).

| Limit | What is known | Risk and check |
|---|---|---|
| **Function duration** | The comment in `app/api/demo-reset/route.ts` says Hobby with Fluid compute has a default and maximum of 300 s; the route sets `maxDuration = 300` **[Verified in code]**. | A no-JavaScript form post would run until that limit (section 8b), which is why the guard exists. Crons: once a day, any time within the hour, no retry on failure. |
| **Demo reset runtime** | 25 to 60 s from the home connection, longest 59.8 s in the Dec 1 verify, at about 90 to 100 ms per round trip **[Verified]**. Its transaction limit is 120 s, idle limit 60 s (`lib/demo-seed.ts`, `lib/tx-idle.ts`) **[Verified in code]**. | On Vercel `dub1` to Ireland it was never measured; expected shorter. If it fails, the transaction rolls back, the route answers 500, the log shows `demo-reset failed`, and the demo keeps the previous day's data until the next run. Record the real duration here after C13: ____ s. |
| **Connections** | `pg` pool of 10 per instance (`lib/prisma.ts`) **[Verified in code]**. Supabase's pooler and Postgres limits for the free compute: about 200 pooler clients and about 60 direct connections, from memory. | Fluid compute shares one instance between concurrent requests, so far fewer instances than requests; many instances at 10 each could still exceed the pooler's own backend pool. Symptoms: `P2024`, `P2028`, "too many clients". Check in the dashboard (Database → Settings and Reports) and with section 9 step 7. |
| **Database size** | 500 MB billing quota (read it as the whole organization), read-only mode at 95% of the fixed 2 GB disk (section 10b). Dev: 135.2 MB on Dec 1; `StockMovement` 62.4 MB for 4.7 MB of data, probably bloat from daily resets **[Verified, HANDOFF]**. | Watch `StockMovement` in production weekly with `npm run check:db-size`; the demo is capped by the size caps, real restaurants and Supabase's own tables are not. |
| **Other Hobby and Free limits** | One function region; 3 custom firewall rules, 1 of them rate-limit; crons once a day; Instant Rollback only to the previous deployment; Hobby is non-commercial; Supabase Free pauses after about 7 inactive days and has no backups. A separate Supabase project for the demo hits the "two free projects" limit while dev and production are both active (the account's projects and plan were not checked). | Plan and decisions: section 0. |

---

## 11. Better Auth rate limiting (how it is set up)

- **Rules (Better Auth defaults, production only):** 100 requests per 10 s per IP and path; **3 per 10 s** for `/sign-in/*` (also sign-up, change-password, change-email, which our allowlist blocks anyway). Off in development. Requests our route allowlist rejects never reach Better Auth and are not counted (the Vercel Firewall rule covers floods); server-side `auth.api` calls are never rate-limited.
- **Storage: the database** (`rateLimit: { storage: "database", modelName: "rateLimit" }` in `lib/auth.ts`), so counters are shared by every serverless instance and survive cold starts. Table `rateLimit` (`id`, `key` = `<ip>|<path>` unique, `count`, `lastRequest` = epoch ms), created by migration `20261123183304_add_rate_limit` with **RLS enabled** in the same migration. Each sign-in attempt costs one or two small queries.
- **Cleanup: mostly Better Auth's own, plus the daily keep-alive.** Better Auth deletes every row older than its longest window (60 s) each time a counter's window resets (verified locally: after 61 s one request removed all six stale rows). The table therefore holds only the last minute or so of active clients. The daily `/api/keep-alive` cron also deletes rows idle for more than a day (`lib/rate-limit-cleanup.ts`; the key holds a raw IP, so this is also a privacy measure), together with old throttle buckets and sessions expired more than 30 days. If the table ever grows (check: `SELECT count(*) FROM "rateLimit";`), this is safe to run by hand: `DELETE FROM "rateLimit" WHERE "lastRequest" < (extract(epoch from now()) * 1000)::bigint - 86400000;` (rows untouched for a day).
- **Client IP: the default `x-forwarded-for`.** Better Auth uses it only when it holds exactly one address (without `trustedProxies`); otherwise every client shares one counter per path, and it logs *"Rate limiting could not determine a client IP and is falling back to a single shared per-path bucket"* (once per server instance). Vercel's docs say Vercel **overwrites** `x-forwarded-for` with the client's public IP to prevent spoofing, and that `x-real-ip` and `x-vercel-forwarded-for` are "identical" to it. Better Auth's `advanced.ipAddress.ipAddressHeaders` could point at another header, but neither documentation page says that one is safer or that any of them is always a single address. So the default is kept, and section 9 step 4 checks it after the first deploy.
- **If the warning appears in production:** the header held several addresses. Do not add `trustedProxies` ranges by guesswork (a wide range lets clients choose their own IP). Check what Vercel sends first, then set `advanced.ipAddress.ipAddressHeaders` to one header Vercel overwrites.
