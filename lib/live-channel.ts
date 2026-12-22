// The browser side of the PRIVATE kitchen channel: keeps one subscription alive with a fresh token.
// Pure (token request, transport, clock and timers are injected): scripts/test-live-channel.ts drives it
// with fakes. Not "use client"; no React; no key or secret here.
//
// Rules:
// - At most ONE channel at a time: every change goes through one queue, and the old channel is closed
//   before the next one is opened.
// - The token is renewed while it still has RENEW_MARGIN_MS left.
// - A channel that errors or closes is replaced, with growing pauses. After a sleep or a lost network
//   (wake) it is always replaced.
// - Every successful join calls onJoined: the board reloads once, so pings missed meanwhile cost nothing.
//   The 30-second refresh of the board is separate and does not depend on any of this.

export const RENEW_MARGIN_MS = 3 * 60_000;
export const RETRY_PAUSES_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
export const CHECK_EVERY_MS = 30_000;

export type TokenAnswer =
  | { kind: "ok"; token: string; expiresInSeconds: number }
  | { kind: "denied" } // signed out, removed from the team, or the private channel is not set up
  | { kind: "unavailable" }; // network or server trouble: ask again later

export type TokenSource = { get: () => Promise<string | null> };

export function createTokenSource(request: () => Promise<TokenAnswer>, now: () => number): TokenSource {
  let token: string | null = null;
  let expiresAt = 0;
  let asking: Promise<string | null> | null = null;
  const ask = async () => {
    const asked = now();
    const answer = await request().catch((): TokenAnswer => ({ kind: "unavailable" }));
    if (answer.kind === "ok") {
      token = answer.token;
      expiresAt = asked + answer.expiresInSeconds * 1000;
    } else if (answer.kind === "denied") {
      token = null;
      expiresAt = 0;
    }
    return token && expiresAt > now() ? token : null;
  };
  return {
    get() {
      if (token && expiresAt - now() > RENEW_MARGIN_MS) return Promise.resolve(token);
      asking ??= ask().finally(() => { asking = null; });
      return asking;
    },
  };
}

export type ChannelStatus = "SUBSCRIBED" | "TIMED_OUT" | "CLOSED" | "CHANNEL_ERROR";
export type OpenChannel = { state: () => string; close: () => Promise<unknown> };

export type LiveChannelDeps = {
  token: TokenSource;
  /** Hands the current token to the realtime connection. */
  setAuth: () => Promise<unknown>;
  open: (onStatus: (status: ChannelStatus) => void) => OpenChannel;
  onJoined: () => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export type LiveChannel = {
  /** Open if needed, and renew the token. Call at start and every CHECK_EVERY_MS. */
  check: () => Promise<void>;
  /** After a sleep or a lost network: replace the channel. */
  wake: () => Promise<void>;
  dispose: () => Promise<void>;
};

export function createLiveChannel(deps: LiveChannelDeps): LiveChannel {
  let current: { channel: OpenChannel; id: number } | null = null;
  let made = 0;
  let failures = 0;
  let retry: unknown = null;
  let disposed = false;
  let queue: Promise<void> = Promise.resolve();

  const serial = (job: () => Promise<void>) => (queue = queue.then(job).catch(() => scheduleRetry()));

  const cancelRetry = () => {
    if (retry !== null) deps.clearTimer(retry);
    retry = null;
  };
  function scheduleRetry() {
    if (disposed || retry !== null) return;
    const pause = RETRY_PAUSES_MS[Math.min(failures, RETRY_PAUSES_MS.length - 1)];
    failures++;
    retry = deps.setTimer(() => {
      retry = null;
      void ensure();
    }, pause);
  }

  const drop = async () => {
    const old = current;
    current = null; // first, so the old channel's CLOSED is ignored
    await old?.channel.close();
  };

  const ensure = () => serial(async () => {
    if (disposed) return;
    if (!(await deps.token.get())) {
      await drop();
      scheduleRetry();
      return;
    }
    if (disposed) return;
    await deps.setAuth();
    if (disposed) return;
    const state = current?.channel.state();
    if (state === "joined" || state === "joining") return;
    await drop();
    const id = ++made;
    const channel = deps.open((status) => {
      if (disposed || current?.id !== id) return;
      if (status === "SUBSCRIBED") {
        failures = 0;
        cancelRetry();
        deps.onJoined();
      } else {
        void serial(async () => {
          if (current?.id !== id) return;
          await drop();
          scheduleRetry();
        });
      }
    });
    current = { channel, id };
  });

  return {
    check: ensure,
    wake() {
      cancelRetry();
      failures = 0;
      void serial(drop);
      return ensure();
    },
    dispose() {
      disposed = true;
      cancelRetry();
      return (queue = queue.then(drop).catch(() => {}));
    },
  };
}
