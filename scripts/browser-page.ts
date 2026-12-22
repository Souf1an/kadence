// The installed Edge, headless, with a temporary profile, driven over DevTools (only that process is
// stopped). Shared by the kitchen board's browser suites.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function openBrowser(port: number) {
  const profile = mkdtempSync(join(tmpdir(), "kadence-edge-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "about:blank"], { stdio: "ignore" });
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try {
      target = ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((t) => t.type === "page");
    } catch { /* not up yet */ }
  }
  if (!target) {
    edge.kill();
    throw new Error("no DevTools endpoint");
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res) => ws.addEventListener("open", res));
  let id = 0;
  const pending = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  const listeners: ((method: string, params: Record<string, never>) => void)[] = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) return pending.get(m.id)?.(m);
    for (const listener of listeners) listener(m.method, m.params);
  });
  const send = <T>(method: string, params: object = {}) =>
    new Promise<T>((res, rej) => {
      const i = ++id;
      const t = setTimeout(() => rej(new Error(`${method}: no answer in 30 s`)), 30_000);
      pending.set(i, (m) => { clearTimeout(t); if (m.error) rej(new Error(`${method}: ${m.error.message}`)); else res(m.result as T); });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send("Page.enable");
  await send("Network.enable");
  const evalJs = async <T>(expression: string) => (await send<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
  const offline = (value: boolean) => send("Network.emulateNetworkConditions", { offline: value, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const close = async () => {
    try { await send("Browser.close"); } catch { /* already gone */ }
    ws.close();
    edge.kill();
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* still locked: a temporary folder */ }
  };
  return { send, evalJs, offline, close, on: (listener: (method: string, params: Record<string, never>) => void) => void listeners.push(listener) };
}
