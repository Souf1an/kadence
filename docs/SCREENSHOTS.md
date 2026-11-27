# Screenshot shot list

Capture these from the deployed site (or a local production build with the demo seeded: `npm run demo:seed`, `npm run build`, `npm run start`). Save them as PNG in `docs/screenshots/` with exactly these file names, then uncomment the gallery in `README.md`.

Rules for every shot:
- Use only the demo restaurant (Café Atlas). No personal data anywhere in the frame (browser profile pictures, bookmarks, other tabs, notifications included). Build with your real contact variables only if you want them visible; otherwise build without them.
- Sign in through the landing page's role buttons; never type or show the demo password.
- Set the theme with the page's own light/dark switch (or the device setting before touching it), not with browser extensions.
- Crop the browser chrome or use a clean window; no developer tools open.
- Desktop shots at 1440 × 900 CSS pixels; mobile shots at 390 × 844 (device toolbar, iPhone 12-class), device pixel ratio 2.
- Every page supports both themes; QR codes (landing, print sheet) stay black on white in dark mode too.

| File | Route | Role | Language | Theme | Viewport | What must be visible |
|---|---|---|---|---|---|---|
| `01-landing-mobile-light.png` | `/en` | none (signed out) | English | Light | 390 × 844 | Header with language switcher, theme toggle and "Staff sign-in", the under-construction line, the hero title, "Try the live demo" and "Subscribe"; nothing cut off horizontally |
| `02-customer-options-dialog.png` | `/en/r/demo/t/demotable1` | customer (signed out) | English | Light | 390 × 844 | The dish dialog for **Bolognese** open: the required "Pasta type" group with Bucatini (+5 MAD), Spaghetti, Linguine, a short note typed (for example "no parmesan"), the live price and "Add to order" |
| `03-kitchen-board-note.png` | `/en/kitchen/demo` | kitchen | English | Light | 1440 × 900 | The three columns New / Preparing / Ready with orders, at least one ticket with its option snapshot and a highlighted customer note (place an order with a note at table 1 first) |
| `04-owner-stats-costs.png` | `/en/kitchen/demo/stats?range=30d` | owner | English | Light | 1440 × 900 | KPI cards, the sales-per-day chart and the "Costs and margin" section with cost of goods, gross margin and the cost coverage line |
| `05-inventory.png` | `/en/kitchen/demo/inventory` | owner | English | Light | 1440 × 900 | The low-stock summary, the ingredient list with average costs, and a few movements including "Used in an order" lines |
| `06-menu-arabic-rtl-dark.png` | `/ar/r/demo/t/demotable1` | customer (signed out) | Arabic | Dark | 390 × 844 | The customer menu right to left in the dark theme: Arabic dish names, prices with Latin digits, the cart bar at the bottom (add one dish first) |
| `07-landing-demo-section.png` | `/fr#demo` | none (signed out) | French | Light | 1440 × 900 | "Essayer la démo": the rules box, the three role cards ("Se connecter côté …") and the customer card with the QR code (black on white) and its URL |
| `08-menu-editor-options.png` | `/en/kitchen/demo/menu` | owner | English | Light | 1440 × 900 | One dish's edit panel open with its Options section (groups and choices) and the recipe/cost line |
| `09-landing-mobile-dark.png` | `/en` | none (signed out) | English | Dark | 390 × 844 | The same view as 01 in the dark theme: warm near-black background with the soft chili/saffron/olive glow, glass header and hero |
| `10-dish-dialog-dark.png` | `/en/r/demo/t/demotable1` | customer (signed out) | English | Dark | 390 × 844 | The Bolognese dialog of 02 in the dark theme (glass dialog over the dimmed menu) |
| `11-landing-subscribe-dark.png` | `/ar#subscribe` | none (signed out) | Arabic | Dark | 1440 × 900 | The Subscribe section in Arabic: "قيد الإنشاء: لم يُفتح الاشتراك بعد.", the email link and the "Show phone number" button (do NOT click it unless the number may appear) |

| `12-kitchen-board-dark.png` | `/en/kitchen/demo` | kitchen | English | Dark | 1440 × 900 | The board in the dark theme: status badges with text (New / Preparing / Ready), large table numbers, a highlighted note, the Recipe expander |
| `13-owner-stats-dark-ar.png` | `/ar/kitchen/demo/stats?range=30d` | owner | Arabic | Dark | 1440 × 900 | Stats right to left in the dark theme: the range picker, KPI cards and the sales-per-day chart legible |

Optional extras: the printable QR sheet in print preview (`/en/kitchen/demo/tables/print`, owner, A4: black on white whatever the theme), and the sign-in page in both themes (`/fr/sign-in`).
