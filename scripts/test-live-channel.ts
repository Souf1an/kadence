// The browser side of the private kitchen channel (lib/live-channel.ts) with a fake clock, fake timers and a
// fake transport: renewal, retry, wake, one channel at a time. No database, no network.
//   npx tsx scripts/test-live-channel.ts
import {
  createLiveChannel, createTokenSource, RENEW_MARGIN_MS, RETRY_PAUSES_MS, type ChannelStatus, type TokenAnswer,
} from "../lib/live-channel";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const tick = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

function world() {
  let now = 0;
  let answer: TokenAnswer["kind"] | "throws" = "ok";
  let asked = 0;
  const source = createTokenSource(async () => {
    asked++;
    if (answer === "throws") throw new Error("offline");
    return answer === "ok" ? { kind: "ok", token: `t${asked}`, expiresInSeconds: 600 } : { kind: answer };
  }, () => now);
  type Fake = { state: string; closed: boolean; emit: (s: ChannelStatus) => void };
  const channels: Fake[] = [];
  let openNow = 0;
  let mostOpen = 0;
  let joins = 0;
  let auths = 0;
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const live = createLiveChannel({
    token: source,
    setAuth: async () => { auths++; },
    open: (onStatus) => {
      const fake: Fake = {
        state: "joining",
        closed: false,
        emit: (s) => { fake.state = s === "SUBSCRIBED" ? "joined" : s === "CLOSED" ? "closed" : "errored"; onStatus(s); },
      };
      channels.push(fake);
      mostOpen = Math.max(mostOpen, ++openNow);
      return {
        state: () => fake.state,
        close: async () => { fake.closed = true; openNow--; await Promise.resolve(); fake.emit("CLOSED"); },
      };
    },
    onJoined: () => { joins++; },
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (h) => { (h as { live: boolean }).live = false; },
  });
  return {
    live, source, channels, timers,
    last: () => channels[channels.length - 1],
    set: (a: typeof answer) => { answer = a; },
    advance: (ms: number) => { now += ms; },
    fire: async () => { const t = timers.find((x) => x.live); if (t) { t.live = false; t.fn(); } await tick(); },
    stats: () => ({ asked, joins, auths, openNow, mostOpen, pending: timers.filter((t) => t.live) }),
  };
}

async function main() {
  // Token source
  let w = world();
  check("first get asks the server", (await w.source.get()) === "t1" && w.stats().asked === 1);
  w.advance(600_000 - RENEW_MARGIN_MS - 1);
  check("still fresh: answered from memory", (await w.source.get()) === "t1" && w.stats().asked === 1);
  w.advance(1);
  check("inside the renewal margin: a new token before the old one expires", (await w.source.get()) === "t2" && w.stats().asked === 2);
  w.advance(600_000 - RENEW_MARGIN_MS);
  w.set("throws");
  check("server unreachable, token not yet expired: the old one is kept", (await w.source.get()) === "t2");
  w.advance(RENEW_MARGIN_MS);
  check("server unreachable, token expired: none", (await w.source.get()) === null);
  w.set("ok");
  const [x, y] = await Promise.all([w.source.get(), w.source.get()]);
  check("two calls at once make one request", x === y && x !== null && w.stats().asked === 5, `${x} ${y} ${w.stats().asked}`);
  w.advance(600_000 - RENEW_MARGIN_MS);
  w.set("denied");
  check("denied (removed, signed out): no token, even one not yet expired", (await w.source.get()) === null);

  // Channel
  w = world();
  await Promise.all([w.live.check(), w.live.check(), w.live.check()]);
  check("three checks at once open one channel", w.channels.length === 1, String(w.channels.length));
  w.last().emit("SUBSCRIBED");
  check("a join reloads the board once", w.stats().joins === 1);
  await w.live.check();
  check("a joined channel is kept; its token is handed over again", w.channels.length === 1 && w.stats().auths >= 2);
  w.advance(600_000 - RENEW_MARGIN_MS);
  await w.live.check();
  check("renewal: new token, same channel", w.channels.length === 1 && w.stats().asked === 2, `${w.stats().asked}`);

  w.last().emit("CHANNEL_ERROR");
  await tick();
  check("an error closes the channel and schedules one retry", w.channels[0].closed && w.stats().pending.length === 1 && w.stats().pending[0].ms === RETRY_PAUSES_MS[0]);
  await w.fire();
  check("the retry opens a new channel", w.channels.length === 2 && w.stats().openNow === 1);
  w.last().emit("CHANNEL_ERROR");
  await tick();
  check("the next pause is longer", w.stats().pending[0]?.ms === RETRY_PAUSES_MS[1], String(w.stats().pending[0]?.ms));
  await w.fire();
  w.last().emit("SUBSCRIBED");
  check("rejoined: the board reloads (missed pings)", w.stats().joins === 2);
  w.last().emit("CLOSED"); // the server closes it (expired token)
  await tick();
  check("closed by the server: replaced after the shortest pause", w.stats().pending[0]?.ms === RETRY_PAUSES_MS[0]);
  await w.fire();
  w.last().emit("SUBSCRIBED");

  const before = w.channels.length;
  await w.live.wake();
  await tick();
  check("wake replaces even a channel that still looks joined", w.channels.length === before + 1 && w.channels[before - 1].closed);
  check("never two channels at once", w.stats().mostOpen === 1, String(w.stats().mostOpen));
  w.channels[before - 1].emit("SUBSCRIBED");
  check("a late status from an old channel is ignored", w.stats().joins === 3, String(w.stats().joins));

  w.set("denied");
  w.advance(600_000);
  await w.live.check();
  check("no token any more (removed member): the channel is closed", w.stats().openNow === 0);
  const opened = w.channels.length;
  await w.fire();
  check("...and none is opened while there is no token", w.channels.length === opened);

  w.set("ok");
  await w.fire();
  check("token back: a channel again", w.stats().openNow === 1);
  await w.live.dispose();
  await tick();
  check("dispose closes the channel and cancels retries", w.stats().openNow === 0 && w.stats().pending.length === 0);
  const after = w.channels.length;
  await w.live.check();
  await w.live.wake();
  check("nothing happens after dispose", w.channels.length === after && w.stats().openNow === 0);

  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exitCode = failures ? 1 : 0;
}
void main();
