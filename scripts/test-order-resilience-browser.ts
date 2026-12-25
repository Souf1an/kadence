// Ordering and tracking on bad Wi-Fi in a real browser (headless Edge over DevTools), with SIMULATED
// failures: offline, a reply lost after the order was saved, a slow server, a double tap, a reload, another
// table. Throwaway restaurant, deleted in `finally`.
//
//   npx tsx scripts/with-server.ts scripts/test-order-resilience-browser.ts
//   RESILIENCE_SHOTS=<folder> ... (also saves 360 px screenshots)
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "../lib/prisma";
import { openBrowser, sleep } from "./browser-page";
import { purgeTestData } from "./test-cleanup";

const BASE = process.env.BASE_URL;
const SHOTS = process.env.RESILIENCE_SHOTS;
let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

async function main() {
  if (!BASE) throw new Error("run through scripts/with-server.ts");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  let restaurantId = "";
  const b = await openBrowser(9357);
  const js = b.evalJs;
  try {
    const r = await prisma.restaurant.create({ data: { name: "Retry", slug: `retry-test-${randomBytes(4).toString("hex")}` } });
    restaurantId = r.id;
    const table = (number: number) => prisma.diningTable.create({ data: { restaurantId, number, code: randomBytes(8).toString("hex").slice(0, 12) } });
    const [one, two] = [await table(1), await table(2)];
    const cat = await prisma.category.create({ data: { restaurantId, name: "Mains" } });
    const alpha = await prisma.menuItem.create({ data: { restaurantId, categoryId: cat.id, name: "Alpha soup", price: 5000, sortOrder: 0 } });
    const beta = await prisma.menuItem.create({ data: { restaurantId, categoryId: cat.id, name: "Beta tajine", price: 3000, sortOrder: 1 } });
    const orders = () => prisma.order.count({ where: { restaurantId } });

    // ---- The network, as the test wants it -------------------------------------------------------
    // lose: the server answers, the phone never gets it. holdReply: saved, the answer never arrives.
    // holdRequest: the request never reaches the server. statusDown: tracking updates fail.
    let mode: "" | "lose" | "holdReply" | "holdRequest" = "";
    let statusDown = false;
    let posts = 0;
    b.on((method, params) => {
      if (method !== "Fetch.requestPaused") return;
      const p = params as unknown as { requestId: string; request: { url: string }; responseStatusCode?: number; responseErrorReason?: string };
      const answered = p.responseStatusCode !== undefined || p.responseErrorReason !== undefined;
      const go = () => void b.send(answered ? "Fetch.continueResponse" : "Fetch.continueRequest", { requestId: p.requestId }).catch(() => {});
      const fail = () => void b.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "ConnectionReset" }).catch(() => {});
      if (p.request.url.endsWith("/api/order-status")) return statusDown ? fail() : go();
      if (!answered) {
        posts++;
        return mode === "holdRequest" ? undefined : go();
      }
      if (mode === "lose") return fail();
      if (mode !== "holdReply") go();
    });
    await b.send("Fetch.enable", { patterns: ["*/api/r/place-order", "*/api/order-status"].flatMap((urlPattern) => [{ urlPattern, requestStage: "Request" }, { urlPattern, requestStage: "Response" }]) });
    const errors: string[] = [];
    b.on((method, params) => {
      if (method === "Runtime.exceptionThrown") errors.push((params as unknown as { exceptionDetails: { text: string } }).exceptionDetails.text);
    });
    await b.send("Runtime.enable");
    await b.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });

    const until = async (expression: string, ms = 10_000) => {
      for (let t = 0; t < ms; t += 200) {
        if (await js<boolean>(expression).catch(() => false)) return true;
        await sleep(200);
      }
      return false;
    };
    const exists = (selector: string) => `!!document.querySelector(${JSON.stringify(selector)})`;
    const click = (selector: string) => js(`(document.querySelector(${JSON.stringify(selector)}).click(), true)`);
    const text = (selector: string) => js<string>(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
    const open = async (code = one.code, locale = "en") => {
      await b.send("Page.navigate", { url: `${BASE}/${locale}/r/${r.slug}/t/${code}` });
      await sleep(500);
      await until(exists(".cg-menu li"));
      await sleep(800); // hydration and the stored basket
    };
    const reload = async () => {
      await b.send("Page.reload");
      await sleep(500);
      await until(exists(".cg-menu li"));
      await sleep(800);
    };
    const reset = async () => {
      mode = "";
      await b.offline(false);
      await prisma.order.deleteMany({ where: { restaurantId } });
      await js("(sessionStorage.clear(), true)");
    };
    const openOrder = async () => {
      if (await js<boolean>(exists("dialog[open] [data-place-order]"))) return;
      await click(".cg-cartbar button");
      await until(exists("dialog[open] [data-place-order]"));
    };
    const basket = (code = one.code) => js<string>(`sessionStorage.getItem("kadence-basket:${r.slug}:${code}") ?? ""`);
    const addNote = async (note: string) => {
      await openOrder();
      await js(`([...document.querySelectorAll("dialog[open] .cg-line button")].find((x) => x.textContent === "Add a note").click(), true)`);
      await until(exists("dialog[open] textarea"));
      await js(`(() => { const t = document.querySelector("dialog[open] textarea"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, ${JSON.stringify(note)}); t.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
      await js(`([...document.querySelectorAll("dialog[open] button")].find((x) => x.textContent === "Save note").click(), true)`);
    };
    const place = () => click("dialog[open] [data-place-order]");
    const confirmed = () => until("!!document.querySelector('[data-confirmation]') && !document.querySelector('dialog[open]')");
    const problem = "dialog[open] [data-basket-problem]";
    const noCrash = () => js<boolean>(`!!document.querySelector(".cg-head") && !/Application error|This page couldn/i.test(document.body.textContent)`);
    const shot = async (name: string) => {
      if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), Buffer.from((await b.send<{ data: string }>("Page.captureScreenshot", { format: "png" })).data, "base64"));
    };

    console.log("\n== Offline before sending");
    await open();
    await click(".cg-act button");
    await addNote("no salt please");
    await b.offline(true);
    posts = 0;
    await place();
    check("says it was not sent, and offers Try again", (await until(exists(`${problem}[data-basket-problem="offline"]`))) && (await text(problem)).includes("was not sent") && (await text("dialog[open] [data-place-order]")).includes("Try again"));
    check("announced: the message is inside role=alert", await js<boolean>(`!!document.querySelector("dialog[open] [role=alert] [data-basket-problem]")`));
    check("nothing left the phone, no order, the basket and note stay, no error screen", posts === 0 && (await orders()) === 0 && (await text("dialog[open]")).includes("no salt please") && (await noCrash()));
    await shot("offline-en");
    await b.offline(false);
    await place();
    check("back online, Try again -> one order, confirmation, basket cleared", (await confirmed()) && (await orders()) === 1 && (await basket()) === "");

    console.log("\n== The reply is lost after the order was saved");
    await reset();
    await open();
    await click(".cg-act button");
    await openOrder();
    mode = "lose";
    await place();
    check("says we do not know, never 'sent' or 'not sent'", (await until(exists(`${problem}[data-basket-problem="unknown"]`))) && !/was (not )?sent/i.test(await text("dialog[open]")) && !(await js<boolean>(exists("[data-confirmation]"))));
    check("the server did save it", (await orders()) === 1);
    check("the basket is locked: no quantity, note or new dish can change it", await js<boolean>(`[...document.querySelectorAll(".cg-stepper button, .cg-act > button")].every((x) => x.disabled) && document.querySelectorAll("dialog[open] .cg-line button").length === 2`));
    await reload();
    check("after a reload it is still unknown, locked, with Try again on the page", (await until(exists(`[role=status] [data-basket-problem="unknown"] [data-basket-retry]`))) && (await js<boolean>(`document.querySelector(".cg-act > button, .cg-stepper button").disabled`)));
    await shot("unknown-en");
    mode = "";
    await click("[data-basket-retry]");
    check("DOUBLE ORDER: Try again -> confirmation, and still ONE order", (await confirmed()) && (await orders()) === 1, String(await orders()));

    console.log("\n== Double tap");
    await reset();
    await open();
    await click(".cg-act button");
    await openOrder();
    posts = 0;
    await js(`(() => { const x = document.querySelector("dialog[open] [data-place-order]"); x.click(); x.click(); return true; })()`);
    check(`two taps -> one request (${posts}) and one order`, (await confirmed()) && posts === 1 && (await orders()) === 1, `${posts} / ${await orders()}`);

    for (const [slow, saved, label] of [["holdReply", 1, "Slow server: saved, but no answer"], ["holdRequest", 0, "Slow network: the request never arrives"]] as const) {
      console.log(`\n== ${label}`);
      await reset();
      await open();
      await click(".cg-act button");
      await openOrder();
      mode = slow;
      const started = Date.now();
      await place();
      await sleep(10_000);
      check("after 10 s it is still sending, the button disabled", await js<boolean>(`document.querySelector("dialog[open] [data-place-order]").disabled`));
      const told = await until(exists(`${problem}[data-basket-problem="unknown"]`), 8_000);
      const seconds = (Date.now() - started) / 1000;
      check(`at about 15 s (${seconds.toFixed(1)} s): the unknown message, the basket kept, no error screen`, told && seconds > 13 && seconds < 19 && (await basket()).includes("Alpha") && (await noCrash()));
      check(`the database now holds ${saved}`, (await orders()) === saved);
      mode = "";
      await place();
      check("Try again is not stuck behind the first send -> confirmation, ONE order", (await confirmed()) && (await orders()) === 1, String(await orders()));
    }

    console.log("\n== Reload, Back and another table");
    await reset();
    await open();
    await click(".cg-act button"); // Alpha
    await click('[aria-label="Add Beta tajine"]');
    await addNote("well done");
    await reload();
    await openOrder();
    check("a reload keeps dishes and note", (await text("dialog[open]")).includes("well done") && (await text("dialog[open]")).includes("Beta tajine") && (await js<boolean>(`document.querySelectorAll("dialog[open] .cg-line").length === 2`)));
    await b.send("Page.navigate", { url: `${BASE}/en/privacy` });
    await until("location.pathname === '/en/privacy'");
    await js("(history.back(), true)");
    await until("location.pathname.includes('/r/') && !!document.querySelector('.cg-cartbar')");
    check("Back keeps the basket", await js<boolean>(`document.querySelector(".cg-cartbar")?.textContent.includes("80") ?? false`), await text(".cg-cartbar"));
    await open(two.code);
    check("another table: an empty basket", !(await js<boolean>(exists(".cg-cartbar"))) && (await basket(two.code)) === "");
    await prisma.menuItem.update({ where: { id: alpha.id }, data: { price: 5500 } });
    await prisma.menuItem.update({ where: { id: beta.id }, data: { isAvailable: false } });
    posts = 0;
    await open();
    const notice = await text("[role=status] [data-basket-changes]");
    check("after a reload the removed dish and the new price are told", notice.includes("Beta tajine") && notice.includes("no longer available") && notice.includes("50.00") && notice.includes("55.00"), notice);
    check("nothing was sent by itself", posts === 0 && (await orders()) === 0);
    await shot("changes-en");
    await reload();
    check("the notice survives a second reload until it is dismissed", await js<boolean>(exists("[data-basket-changes]")));
    await openOrder();
    check("the order shows the same notice and the new total", (await text("dialog[open] [data-basket-changes]")).includes("Beta tajine") && (await text("dialog[open] .cg-total")).includes("55.00"));

    console.log("\n== A price moves while the page is open");
    await prisma.menuItem.update({ where: { id: alpha.id }, data: { price: 6000 } });
    await place();
    check("not sent at the new price: told first", (await until(`(document.querySelector("dialog[open] [data-basket-changes]")?.textContent ?? "").includes("60.00")`)) && (await orders()) === 0, await text("dialog[open]"));
    await place();
    check("sending again, knowing the price, works at that price", (await confirmed()) && (await prisma.orderItem.findFirst({ where: { order: { restaurantId } } }))?.unitPrice === 6000);
    await prisma.menuItem.update({ where: { id: alpha.id }, data: { price: 5000 } });
    await prisma.menuItem.update({ where: { id: beta.id }, data: { isAvailable: true } });

    console.log("\n== Tracking: offline, then back");
    const confirmation = "[data-confirmation]";
    const current = `(document.querySelector('[aria-current="step"]')?.textContent ?? "")`;
    await sleep(3000); // the first status answer
    await b.offline(true);
    check("connection lost, with the time, inside role=status", (await until(exists("[role=status] [data-connection-lost]"), 3000)) && /Connection lost, last updated at \d{1,2}:\d{2}/.test(await text("[data-connection-lost]")), await text(confirmation));
    check("the last status stays on screen", (await text(confirmation)).includes("Received"));
    await shot("lost-en");
    await prisma.order.updateMany({ where: { restaurantId }, data: { status: "PREPARING", statusChangedAt: new Date() } });
    await b.offline(false);
    check("network back: updated at once, the message gone", await until(`${current}.includes("Preparing") && !document.querySelector("[data-connection-lost]")`, 5000));
    statusDown = true;
    await js(`(document.dispatchEvent(new Event("visibilitychange")), true)`);
    check("an update that fails while online says so too, and keeps Preparing", (await until(exists("[data-connection-lost]"), 5000)) && (await js<boolean>(`${current}.includes("Preparing")`)));
    statusDown = false;
    check("it retries by itself", await until(`!document.querySelector("[data-connection-lost]")`, 20_000));
    statusDown = true;
    await js(`(document.dispatchEvent(new Event("visibilitychange")), true)`);
    await until(exists("[data-connection-lost]"), 5000);
    statusDown = false;
    await js(`(document.dispatchEvent(new Event("visibilitychange")), true)`);
    check("coming back to the tab asks at once", await until(`!document.querySelector("[data-connection-lost]")`, 4000));
    statusDown = true;
    await b.send("Page.reload");
    await sleep(1500);
    check("a reload while updates fail keeps the last status heard", (await until(exists("[data-connection-lost]"), 8000)) && (await js<boolean>(`${current}.includes("Preparing")`)), await text(confirmation));
    statusDown = false;

    console.log("\n== French and Arabic at 360 px");
    for (const l of ["fr", "ar"]) {
      await reset();
      await open(one.code, l);
      await click(".cg-act button");
      await openOrder();
      mode = "lose";
      await place();
      await until(exists(problem));
      const fits = `document.documentElement.scrollWidth <= 360 && [...document.querySelectorAll("dialog[open], dialog[open] [data-basket-problem]")].every((e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= 360)`;
      check(`${l}: the message in the order fits, no raw key`, (await js<boolean>(fits)) && !(await text("dialog[open]")).includes("Basket."));
      await shot(`unknown-dialog-${l}`);
      await reload();
      check(`${l}: and on the page, ${l === "ar" ? "right to left" : "left to right"}`, (await js<boolean>(`document.documentElement.dir === "${l === "ar" ? "rtl" : "ltr"}" && document.documentElement.scrollWidth <= 360`)) && (await js<boolean>(exists("[data-basket-retry]"))));
      await shot(`unknown-page-${l}`);
    }
    check("no uncaught error in the pages", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    await b.close();
    if (restaurantId) await purgeTestData(prisma, { restaurantIds: [restaurantId] });
    check("cleanup: no test restaurant left", (await prisma.restaurant.count({ where: { id: restaurantId } })) === 0);
    await prisma.$disconnect();
  }
}

main()
  .catch((e) => { failures++; console.log(`FAIL  ${(e as Error).message}`); })
  .finally(() => {
    console.log(`\n${checks - failures} of ${checks} checks passed.`);
    if (failures) process.exit(1);
  });
