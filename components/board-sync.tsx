"use client";

// Keeps the kitchen board alive through failures.
// - Every refresh first asks /api/board-status; router.refresh() only when the server answers. A refresh
//   with no server can end in a full page load and the browser's own error page.
// - A render that fails on the server sends data = null: the last good board stays, with a message.
// - Retries forever (short growing pauses, at most 30 s), at once when the network returns. Never reloads
//   the page. Signed out or removed from the team: one refresh, and the page redirects.
// - No good board for STALE_AFTER_MS, whatever the reason: the message shows. Old orders never look current.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { KitchenLive } from "@/components/kitchen-live";
import { RETRY_PAUSES_MS } from "@/lib/live-channel";
import { isolate } from "@/lib/bidi";

const ASK_TIMEOUT_MS = 10_000;
const STALE_AFTER_MS = 45_000; // the board refreshes every 30 s
const WATCH_EVERY_MS = 5_000;

export type BoardData = { restaurantId: string; privateChannel: boolean; updatedAt: string };
type Props = { slug: string; stamp: number; data: BoardData | null; children?: ReactNode };

export function BoardSync({ slug, stamp, data, children }: Props) {
  const t = useTranslations("Kitchen");
  const tSystem = useTranslations("System");
  const router = useRouter();

  const [last, setLast] = useState(data ? { data, children } : null);
  if (data && last?.data !== data) setLast({ data, children });
  // Set by the browser side (no network, no answer, too old); a new render from the server clears it.
  const [unreachable, setUnreachable] = useState(false);
  const [seen, setSeen] = useState(stamp);
  if (seen !== stamp) {
    setSeen(stamp);
    setUnreachable(false);
  }
  const ok = data !== null;
  const lost = !ok || unreachable;

  const sync = useRef({ ask: () => {}, rendered: (good: boolean) => void good });

  useEffect(() => {
    let stopped = false;
    let asking = false;
    let failures = 0;
    let retry: number | undefined;
    let goodAt = Date.now();
    let shownAt = Date.now();

    const cancel = () => {
      window.clearTimeout(retry);
      retry = undefined;
    };
    const schedule = () => {
      if (retry !== undefined || stopped) return;
      const pause = RETRY_PAUSES_MS[Math.min(failures, RETRY_PAUSES_MS.length - 1)];
      failures++;
      retry = window.setTimeout(() => {
        retry = undefined;
        void ask();
      }, pause);
    };
    const ask = async () => {
      if (asking || stopped) return;
      asking = true;
      const status = await fetch("/api/board-status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug }), cache: "no-store", signal: AbortSignal.timeout(ASK_TIMEOUT_MS) })
        .then((res) => res.status, () => 0);
      asking = false;
      if (stopped) return;
      if (status === 200 || status === 401 || status === 403) router.refresh();
      else {
        setUnreachable(true);
        schedule();
      }
    };

    sync.current = {
      ask: () => void ask(),
      rendered(good) {
        if (good) {
          goodAt = Date.now();
          failures = 0;
          cancel();
        } else schedule();
      },
    };

    const onOnline = () => {
      cancel();
      failures = 0;
      void ask();
    };
    const onOffline = () => {
      setUnreachable(true);
      schedule();
    };
    const onVisibility = () => {
      if (!document.hidden) shownAt = Date.now();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);
    const watch = window.setInterval(() => {
      const now = Date.now();
      // A screen just shown again gets a moment to refresh before it is called old.
      if (document.hidden || now - shownAt < ASK_TIMEOUT_MS || now - goodAt < STALE_AFTER_MS) return;
      setUnreachable(true);
      schedule();
    }, WATCH_EVERY_MS);

    return () => {
      stopped = true;
      cancel();
      window.clearInterval(watch);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [slug, router]);

  useEffect(() => {
    sync.current.rendered(ok);
  }, [stamp, ok]);

  const refresh = useCallback(() => sync.current.ask(), []);

  return (
    <>
      {lost && last && (
        <p role="alert" data-board-lost className="alert alert-error sticky top-2 z-20 mb-3 font-semibold">
          {t("lost", { time: isolate(last.data.updatedAt) })}
        </p>
      )}
      {last ? (
        last.children
      ) : (
        <div role="alert" data-board-failed className="glass mx-auto max-w-md p-6 text-center">
          <p className="font-semibold">{t("loadFailed")}</p>
          <button type="button" className="btn btn-primary mt-4" onClick={refresh}>
            {tSystem("retry")}
          </button>
        </div>
      )}
      {last && <KitchenLive restaurantId={last.data.restaurantId} slug={slug} privateChannel={last.data.privateChannel} onRefresh={refresh} />}
    </>
  );
}
