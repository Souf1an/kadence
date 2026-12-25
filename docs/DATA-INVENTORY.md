# Data inventory

What personal data Kadence stores, where, for how long, and how it can be deleted. Facts about the code as of November 27, 2026 (cookies, browser storage and analytics: December 25, 2026); this is not legal advice and draws no legal conclusions. Update it whenever a model, cookie or retention rule changes.

## Who has data in Kadence

- **Staff** (owners, kitchen staff, waiters) have accounts.
- **Customers** have no account. They order from a table's QR code; an order is linked to the table, not to a person.

## Personal data in the database

| Table | What it holds | Who it is about |
|---|---|---|
| `user` | Name, email address (`image` exists but is unused) | Staff |
| `account` | One credential row per user with a password **hash** (never the password); no third-party sign-in tokens | Staff |
| `session` | Session token, client IP address, browser user-agent, expiry | Staff who signed in |
| `rateLimit` | Sign-in rate-limit counter keyed by client IP address and path (Better Auth) | Anyone who calls the sign-in endpoints |
| `ThrottleBucket` | Demo sign-in, demo write and order status counters (keys `demo-login:ip:<hash>`, `demo-write:ip:<hash>`, `order-status:ip:<hash>`, `order-status:order:<hash of address and order id>`, the shared `…:unknown` buckets for clients without one trustworthy address, and the `…:global` totals), keyed by a keyed hash (HMAC-SHA256) of the client IP address, never the address itself; a count and the start of its one-minute window only | Visitors using the one-click demo (sign-in, and every change they make in the demo restaurant), and customers following an order they placed |
| `Invitation` | Invitee email address, role, hash of the invitation token, who invited, dates | Invited staff |
| `Membership` | Which user belongs to which restaurant, with which role | Staff |
| `OrderItem.note` | Free text a customer may type for a dish | Whatever the customer writes |
| `StockMovement` | Which staff member recorded a stock change, optional free-text note | Staff |
| `MenuItem.recipeNotes` | Free text written by the owner (visible to owners and kitchen staff only) | Staff-written |

The one-click demo sign-in stores the browser user-agent in `session`, not the IP address.

Outside the database, the hosting provider keeps its own request logs (URL paths and request metadata) under its own retention rules.

## Cookies and browser storage

| Name | Kind | Set by | Purpose |
|---|---|---|---|
| `better-auth.session_token` | Cookie: HttpOnly, SameSite=Lax, Path=/, Max-Age 7 days | Better Auth, on staff sign-in | Keeps the staff member signed in. Over HTTPS its name gets the `__Secure-` prefix and the `Secure` flag. |
| `better-auth.session_data`, `better-auth.dont_remember` | Cookies (cleared on sign-out) | Better Auth | Better Auth's own session helpers |
| `NEXT_LOCALE` | Cookie | next-intl | Remembers the chosen language |
| `kadence-theme` | localStorage | The light/dark switch | `"light"` or `"dark"`; absent means "follow the device" |

No IndexedDB or third-party cookies are used. The customer menu uses sessionStorage: `kadence-glass` (lighter visuals on a slow phone), `kadence-basket:<slug>:<table code>` (the basket: dishes, choices, quantities, the customer's notes, the names and prices they saw, and the random key of a send not yet confirmed; removed once the order is confirmed, ignored 2 hours after its last use, gone when the tab closes; it leaves the phone only when the order is sent) and `kadence-order:<slug>:<table code>` (the sent order and its last known status, to show it).

## Analytics (public landing page only)

Vercel Web Analytics (`@vercel/analytics`) runs on `/fr`, `/en` and `/ar`, only in builds made by Vercel's production environment. Never on customer, staff, demo, sign-in, invitation or print pages. Page views only, no custom events. `lib/analytics-filter.ts` sends the landing address without query string or hash and drops everything else.

What Vercel says may be stored with each page view ([privacy policy](https://vercel.com/docs/analytics/privacy-policy)):

| Data | Here |
|---|---|
| Time of the event | yes |
| URL and dynamic path | `/fr`, `/en` or `/ar`; `/[locale]` |
| Referrer | the address the visitor came from, as the browser gives it, when it is another site |
| Query parameters | none: removed before sending |
| Geolocation (country, region, city) | yes, derived by Vercel |
| Device type, operating system and version, browser and version | yes |
| Analytics script version | yes |

Vercel states that it uses no third-party cookies, identifies a visitor by a hash of the incoming request and discards the visitor session after 24 hours. The page does not list an IP address among the stored data; it does not say how the request's IP is handled. Data stays viewable for at least 1 month on Hobby and 12 months on Pro, and Vercel may keep it longer ([limits](https://vercel.com/docs/analytics/limits-and-pricing)). Vercel Speed Insights is not used.

## Retention

| Data | Kept for |
|---|---|
| Sessions | Valid for 7 days. Deleted at sign-out; rows expired more than 30 days ago are deleted by the daily maintenance job (`/api/keep-alive`, `lib/session-cleanup.ts`). |
| `rateLimit` rows | Deleted by Better Auth when a later sign-in request starts a new counting window, and in any case by the daily maintenance job once their last request is more than one day old (`lib/rate-limit-cleanup.ts`). |
| `ThrottleBucket` rows | Deleted by the daily maintenance job once older than one day (sign-in and demo write buckets alike). |
| Users, memberships, invitations, orders (with notes), stock movements | Kept with no time limit (a removed member keeps only their name; see above). |
| Demo restaurant data, including the demo accounts' sessions | Replaced every day by the demo reset. |

## Deletion paths

Existing:

- Signing out deletes that session.
- The daily maintenance job deletes long-expired sessions, sign-in rate-limit rows idle for more than a day, and old throttle counters.
- The daily demo reset replaces all demo data.
- Owners can delete dishes, categories and tables without orders, and revoke invitations that were not accepted.
- Owners can remove a KITCHEN or WAITER member (Team page, `lib/member-removal-core.ts`): membership and all sessions deleted at once; if the person belongs to no other restaurant, their sign-in method (password hash) and reset tokens are deleted and their email is replaced by an unusable address; the name stays on the stock history and the user row is kept. Owners cannot be removed.

Not existing yet (done by hand in the database today):

- Deleting a staff account.
- Deleting orders and their customer notes.
