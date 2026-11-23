// Tests table codes, table management, QR rendering and code-based ordering against
// the real database, inside throwaway restaurants created (and deleted) by this script.
// Real data is never read or touched.
// Run: npx tsx --env-file=.env scripts/test-tables.ts
import { randomBytes } from "node:crypto";
import jsQR from "jsqr";
import { Prisma } from "../app/generated/prisma/client";
import { prisma } from "../lib/prisma";
import { placeOrder } from "../lib/place-order";
import { getAppUrl } from "../lib/app-url";
import { QUIET_ZONE, qrSvgPath, tableUrl } from "../lib/qr";
import { ALPHABET, generateTableCode, isValidTableCode } from "../lib/table-code";
import { addTable, addTables, deleteTable, regenerateCode } from "../lib/tables-core";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  (expected ${String(expected)}, got ${String(actual)})`}`);
}
const err = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : r.error);

// Parse our own SVG path ("M x y h len v1 h-len z" per run) back into a pixel grid.
function rasterizePath(path: string, size: number): boolean[][] {
  const grid = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  for (const m of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    const [x, y, len] = [Number(m[1]), Number(m[2]), Number(m[3])];
    for (let i = 0; i < len; i++) grid[y][x + i] = true;
  }
  return grid;
}

// Grid -> RGBA pixels (scale px per module) -> jsQR.
function decode(grid: boolean[][], scale = 4): string | null {
  const w = grid.length * scale;
  const rgba = new Uint8ClampedArray(w * w * 4);
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const v = grid[Math.floor(y / scale)][Math.floor(x / scale)] ? 0 : 255;
      rgba.set([v, v, v, 255], (y * w + x) * 4);
    }
  }
  return jsQR(rgba, w, w)?.data ?? null;
}

async function main() {
  const suffix = randomBytes(4).toString("hex");
  const ids: string[] = [];

  try {
    // ---- 1. Code generation (no database) ------------------------------------
    console.log("\n1. Codes");
    check("ALPHABET has exactly 32 characters", ALPHABET.length, 32);
    check("ALPHABET characters are distinct", new Set(ALPHABET).size, 32);
    const many = Array.from({ length: 10_000 }, generateTableCode);
    check("10,000 codes are unique", new Set(many).size, 10_000);
    check("10,000 codes pass isValidTableCode", many.every(isValidTableCode), true);
    check("codes are 10 chars from ALPHABET", many.every((c) => c.length === 10 && [...c].every((ch) => ALPHABET.includes(ch))), true);
    check("backfill-style 12 hex chars is valid", isValidTableCode("0a1b2c3d4e5f"), true);
    for (const bad of ["5", "short", "UPPERCASE12", "has-dash-12", "x".repeat(17), "../../etc"]) {
      check(`invalid format rejected: ${JSON.stringify(bad)}`, isValidTableCode(bad), false);
    }

    // ---- 2. getAppUrl (no database) ------------------------------------------
    console.log("\n2. getAppUrl");
    const saved = process.env.BETTER_AUTH_URL;
    const cases: [string, string, boolean][] = [
      ["http://localhost:3000", "http://localhost:3000", false],
      ["https://kadence.example/", "https://kadence.example", true],
      ["https://kadence.example//", "https://kadence.example", true],
      ["http://kadence.example", "http://kadence.example", false],
      ["https://127.0.0.1", "https://127.0.0.1", false],
      ["https://[::1]:3000", "https://[::1]:3000", false],
      ["https://192.168.1.10", "https://192.168.1.10", false],
      ["https://10.0.0.5", "https://10.0.0.5", false],
      ["https://172.20.1.1", "https://172.20.1.1", false],
      ["https://172.32.0.1", "https://172.32.0.1", true],
      ["https://cafe.local", "https://cafe.local", false],
    ];
    for (const [input, url, isPublic] of cases) {
      process.env.BETTER_AUTH_URL = input;
      const r = getAppUrl();
      check(`getAppUrl(${input}) -> ${url}, public=${isPublic}`, `${r.url} ${r.isPublic}`, `${url} ${isPublic}`);
    }

    // Missing BETTER_AUTH_URL: localhost fallback in development, loud failure in production.
    const env = process.env as Record<string, string | undefined>;
    const savedNodeEnv = env.NODE_ENV;
    delete env.BETTER_AUTH_URL;
    env.NODE_ENV = "development";
    check("missing URL in development -> localhost fallback", getAppUrl().url, "http://localhost:3000");
    env.NODE_ENV = "production";
    let thrown = "";
    try {
      getAppUrl();
    } catch (e) {
      thrown = e instanceof Error ? e.message : String(e);
    }
    check("missing URL in production -> throws naming BETTER_AUTH_URL", thrown.includes("BETTER_AUTH_URL"), true);
    if (savedNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = savedNodeEnv;
    process.env.BETTER_AUTH_URL = saved;

    // ---- 3. QR rendering (no database) ---------------------------------------
    console.log("\n3. QR");
    check("tableUrl encodes slug and code", tableUrl("https://x.example", "a b", "c/d"), "https://x.example/r/a%20b/t/c%2Fd");
    const sampleUrl = tableUrl("https://kadence.example", "chez-fatima", generateTableCode());
    const qr = qrSvgPath(sampleUrl);
    const grid = rasterizePath(qr.path, qr.size);
    const edge = [...grid.slice(0, QUIET_ZONE), ...grid.slice(-QUIET_ZONE)].flat()
      .concat(grid.flatMap((row) => [...row.slice(0, QUIET_ZONE), ...row.slice(-QUIET_ZONE)]));
    check(`quiet zone of ${QUIET_ZONE} modules is all white`, edge.some(Boolean), false);
    check("SVG path decodes (jsQR) to the exact URL", decode(grid), sampleUrl);

    // ---- Setup: throwaway restaurants ----------------------------------------
    const a = await prisma.restaurant.create({ data: { name: "TT A", slug: `tt-test-a-${suffix}` } });
    const b = await prisma.restaurant.create({ data: { name: "TT B", slug: `tt-test-b-${suffix}` } });
    const big = await prisma.restaurant.create({ data: { name: "TT Big", slug: `tt-test-big-${suffix}` } });
    ids.push(a.id, b.id, big.id);
    const cat = await prisma.category.create({ data: { name: "Test", restaurantId: a.id } });
    const dish = await prisma.menuItem.create({
      data: { name: "Dish", price: 1000, restaurantId: a.id, categoryId: cat.id },
    });
    const tablesOf = async (restaurantId: string) =>
      prisma.diningTable.findMany({ where: { restaurantId }, orderBy: { number: "asc" } });
    const tableAt = async (restaurantId: string, number: number) =>
      prisma.diningTable.findFirstOrThrow({ where: { restaurantId, number } });

    // ---- 4. addTable ----------------------------------------------------------
    console.log("\n4. addTable");
    check("add table 1", err(await addTable(a.id, 1)), "ok");
    check("duplicate number 1 -> NUMBER_TAKEN", err(await addTable(a.id, 1)), "NUMBER_TAKEN");
    for (const bad of [0, 1000, -3, 1.5, Number.NaN, "5", null]) {
      check(`number ${JSON.stringify(bad)} -> NUMBER_INVALID`, err(await addTable(a.id, bad)), "NUMBER_INVALID");
    }
    check("new table code is valid", isValidTableCode((await tableAt(a.id, 1)).code), true);

    // Forced code collision: the first generated code already exists, so it must retry.
    const taken = (await tableAt(a.id, 1)).code;
    const fresh = generateTableCode();
    const sequence = [taken, fresh];
    check("code collision is retried", err(await addTable(a.id, 9, () => sequence.shift()!)), "ok");
    check("retried table got the fresh code", (await tableAt(a.id, 9)).code, fresh);
    await prisma.diningTable.deleteMany({ where: { restaurantId: a.id, number: 9 } });

    // ---- 5. addTables fills gaps ----------------------------------------------
    console.log("\n5. addTables");
    await addTable(a.id, 2);
    await addTable(a.id, 4);
    check("add 2 with tables 1,2,4 existing", err(await addTables(a.id, 2)), "ok");
    check("numbers are now 1,2,3,4,5", (await tablesOf(a.id)).map((t) => t.number).join(","), "1,2,3,4,5");
    for (const bad of [0, 51, 2.5, "3", null]) {
      check(`count ${JSON.stringify(bad)} -> COUNT_INVALID`, err(await addTables(a.id, bad)), "COUNT_INVALID");
    }

    // ---- 6. 200-table limit (all or nothing) -----------------------------------
    console.log("\n6. Table limit");
    await prisma.diningTable.createMany({
      data: Array.from({ length: 195 }, (_, i) => ({ restaurantId: big.id, number: i + 1, code: generateTableCode() })),
    });
    check("195 + 10 -> TABLE_LIMIT", err(await addTables(big.id, 10)), "TABLE_LIMIT");
    check("...and nothing was created", await prisma.diningTable.count({ where: { restaurantId: big.id } }), 195);
    check("195 + 5 -> ok", err(await addTables(big.id, 5)), "ok");
    check("now exactly 200 tables", await prisma.diningTable.count({ where: { restaurantId: big.id } }), 200);
    check("one more with addTable -> TABLE_LIMIT", err(await addTable(big.id, 201)), "TABLE_LIMIT");
    check("one more with addTables -> TABLE_LIMIT", err(await addTables(big.id, 1)), "TABLE_LIMIT");

    // ---- 7. regenerateCode ------------------------------------------------------
    console.log("\n7. regenerateCode");
    const t3 = await tableAt(a.id, 3);
    check("regenerate table 3", err(await regenerateCode(a.id, t3.id)), "ok");
    const t3after = await tableAt(a.id, 3);
    check("code changed", t3after.code !== t3.code, true);
    check("new code is valid", isValidTableCode(t3after.code), true);
    check("old code no longer resolves", await prisma.diningTable.count({ where: { code: t3.code } }), 0);
    const seq2 = [(await tableAt(a.id, 1)).code, generateTableCode()];
    check("regenerate retries on code collision", err(await regenerateCode(a.id, t3.id, () => seq2.shift()!)), "ok");

    // ---- 8. Cross-tenant ---------------------------------------------------------
    console.log("\n8. Cross-tenant");
    const t2 = await tableAt(a.id, 2);
    check("regenerate A's table with B's id -> NOT_FOUND", err(await regenerateCode(b.id, t2.id)), "NOT_FOUND");
    check("...A's code unchanged", (await tableAt(a.id, 2)).code, t2.code);
    check("delete A's table with B's id -> NOT_FOUND", err(await deleteTable(b.id, t2.id)), "NOT_FOUND");
    check("...A's table still exists", await prisma.diningTable.count({ where: { id: t2.id } }), 1);

    // ---- 9. placeOrder with codes -------------------------------------------------
    console.log("\n9. placeOrder");
    const items = [{ id: dish.id, quantity: 1 }];
    await addTable(b.id, 1);
    const bTable = await tableAt(b.id, 1);
    const t1 = await tableAt(a.id, 1);
    const place = async (tableCode: string, slug = a.slug) => {
      const r = await placeOrder({ slug, tableCode, items });
      return r.ok ? "ok" : r.error;
    };
    check("order with the table's code succeeds", await place(t1.code), "ok");
    check("another restaurant's valid code -> INVALID_ORDER", await place(bTable.code), "INVALID_ORDER");
    check("old (regenerated) code -> INVALID_ORDER", await place(t3.code), "INVALID_ORDER");
    check("well-formed unknown code -> INVALID_ORDER", await place("zzzzzzzzzz"), "INVALID_ORDER");

    // Invalid-format codes must be rejected before any database call. Spy on the lookup
    // placeOrder does first; a valid-format code is the positive control for the spy.
    const delegate = prisma.restaurant as unknown as { findUnique: (...args: unknown[]) => unknown };
    const original = delegate.findUnique;
    let lookups = 0;
    delegate.findUnique = (...args: unknown[]) => {
      lookups++;
      return original.apply(delegate, args);
    };
    try {
      await place("zzzzzzzzzz");
      const spyWorks = lookups === 1;
      check("spy control: a valid-format code reaches the database", spyWorks, true);
      if (spyWorks) {
        lookups = 0;
        for (const bad of ["5", "../../etc", "x".repeat(40), "DROP TABLE"]) await place(bad);
        check("invalid-format codes -> no database lookup", lookups, 0);
        check("invalid-format code -> INVALID_ORDER", await place("5"), "INVALID_ORDER");
      } else {
        console.log("NOTE  spy did not observe placeOrder's queries; 'no DB lookup' is unproven");
      }
    } finally {
      delegate.findUnique = original;
    }

    // ---- 10. deleteTable --------------------------------------------------------
    console.log("\n10. deleteTable");
    check("table with orders -> TABLE_HAS_ORDERS", err(await deleteTable(a.id, t1.id)), "TABLE_HAS_ORDERS");
    check("...table still exists", await prisma.diningTable.count({ where: { id: t1.id } }), 1);
    // The race fallback in deleteTable relies on the foreign key raising P2003.
    let fkCode: unknown = "no error";
    try {
      await prisma.diningTable.delete({ where: { id: t1.id } });
    } catch (e) {
      fkCode = e instanceof Prisma.PrismaClientKnownRequestError ? e.code : String(e);
    }
    check("raw delete of a table with orders raises P2003", fkCode, "P2003");
    const t5 = await tableAt(a.id, 5);
    check("table without orders -> deleted", err(await deleteTable(a.id, t5.id)), "ok");
    check("...gone", await prisma.diningTable.count({ where: { id: t5.id } }), 0);
    check("unknown id -> NOT_FOUND", err(await deleteTable(a.id, "does-not-exist")), "NOT_FOUND");
  } catch (error) {
    failures++;
    console.error("FAIL  unexpected error:", error);
  } finally {
    // ---- Cleanup, in foreign-key order -------------------------------------------
    const where = { restaurantId: { in: ids } };
    await prisma.orderItem.deleteMany({ where: { order: where } });
    await prisma.order.deleteMany({ where });
    await prisma.menuItem.deleteMany({ where });
    await prisma.category.deleteMany({ where });
    await prisma.diningTable.deleteMany({ where });
    await prisma.restaurant.deleteMany({ where: { id: { in: ids } } });

    const remaining = {
      restaurants: await prisma.restaurant.count({ where: { slug: { startsWith: "tt-test-" } } }),
      tables: await prisma.diningTable.count({ where }),
      categories: await prisma.category.count({ where }),
      menuItems: await prisma.menuItem.count({ where }),
      orders: await prisma.order.count({ where }),
      orderItems: await prisma.orderItem.count({ where: { order: where } }),
    };
    console.log("\nRows remaining for test restaurants:", remaining);
    if (Object.values(remaining).some((n) => n !== 0)) {
      failures++;
      console.log("FAIL  cleanup left rows behind");
    }
    await prisma.$disconnect();
  }

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
