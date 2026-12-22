/** A PC with a real relay service, two real relays on this machine in the place of Ovis's, and pages with their own transport. */
import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBunRelay } from "../../relay/bun.ts";
import { openRelayTransport } from "../../web/src/lib/relay/transport.ts";
import type { MuxClock } from "../../../packages/mux/relay-mux-engine.ts";
import { decodeOffer, type RelayOffer } from "../../../packages/mux/relay-offer.ts";
import { memoryDeviceStore } from "../../../packages/mux/relay-carrier.test-helpers.ts";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../../../packages/protocol/relay-regions.ts";
import { createServer } from "../index.ts";
import { RelayService } from "./service.ts";
import { bounded } from "./test-helpers.ts";

const cleanup: (() => unknown)[] = [];
export async function cleanUp(): Promise<void> { for (const step of cleanup.splice(0).reverse()) await step(); }

/** A page's clock runs this many times as fast: its waits are the real ones, and a test does not take as long. */
export const FASTER = 5;
export const fastClock: MuxClock = {
  now: () => performance.now() * FASTER,
  setTimeout: (run, ms) => { const timer = setTimeout(run, ms / FASTER); return () => clearTimeout(timer); },
};

export async function until(check: () => boolean, ms: number): Promise<number | null> {
  const from = performance.now();
  while (!check()) {
    if (performance.now() - from > ms) return null;
    await Bun.sleep(10);
  }
  return performance.now() - from;
}

export function setUp({ regional = false }: { readonly regional?: boolean } = {}) {
  const relays: Record<string, ReturnType<typeof startBunRelay> | undefined> = { [GLOBAL_RELAY]: startBunRelay({ port: 0 }), [SEOUL_RELAY]: startBunRelay({ port: 0 }) };
  cleanup.push(() => Promise.all(Object.values(relays).map((relay) => relay?.stop() ?? Promise.resolve())));
  // port 1: refused at once, as with no network
  const local = (url: string, reachable = true): string => {
    const target = new URL(url);
    return `ws://127.0.0.1:${reachable ? relays[target.origin]?.port ?? 1 : 1}${target.pathname}${target.search}`;
  };
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-back-"));
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
  let network = true;
  /** Ovis starts on the PC, with the same identity each time. */
  const startPc = async () => {
    const sockets = new Set<WebSocket>();
    const service = new RelayService({
      stateDir, relay: GLOBAL_RELAY, regionalRelays: regional ? [SEOUL_RELAY] : [], probe: async (relay) => relay === GLOBAL_RELAY ? 150 : 20,
      connect: (url) => { const socket = new WebSocket(local(url, network)); sockets.add(socket); return socket; },
    });
    const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, accountOpensAll: false });
    let running = true;
    const stop = async (): Promise<void> => { if (!running) return; running = false; await service.shutdown(); await app.stop(); };
    cleanup.push(stop);
    const base = `http://127.0.0.1:${app.port}`;
    const post = (path: string) => fetch(`${base}/api/relay${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });
    expect((await post("/start")).status).toBe(200);
    const onlineOn = (relay: string): boolean => service.status().phase === "online" && service.status().relay === relay;
    expect(await until(() => onlineOn(regional ? SEOUL_RELAY : GLOBAL_RELAY), 10_000)).not.toBeNull();
    return {
      stop, onlineOn,
      offer: async (): Promise<RelayOffer> => decodeOffer(((await (await post("/offer")).json()) as { url: string }).url)!,
      loseNetwork: (): void => { network = false; for (const socket of sockets) (socket as WebSocket & { terminate(): void }).terminate(); },
      findNetwork: (): void => { network = true; },
    };
  };
  const store = memoryDeviceStore();
  /** the page's sockets that connect or are open now, by the relay they go to; how long each closed one lasted; and the longest time without one */
  const waiting = new Map<WebSocket, string>();
  const lasted: number[] = [];
  let since: number | null = null;
  let longest = 0;
  const openPage = async (offer: RelayOffer, clock?: MuxClock) => {
    const page = await bounded(openRelayTransport(offer, { store, label: "page", ...(clock ? { clock } : {}), socket: (url) => {
      const socket = new WebSocket(local(url));
      if (since !== null) longest = Math.max(longest, performance.now() - since);
      since = null;
      waiting.set(socket, new URL(url).origin);
      const from = performance.now();
      socket.addEventListener("close", () => { waiting.delete(socket); lasted.push(performance.now() - from); if (waiting.size === 0) since = performance.now(); });
      return socket as never;
    } }));
    cleanup.push(() => page.close());
    expect((await page.fetch("/api/health")).status).toBe(200);
    return page;
  };
  return { startPc, openPage, lasted, waitsAt: () => [...waiting.values()].sort(), stopRelay: async (relay: string) => { const was = relays[relay]; relays[relay] = undefined; await was?.stop(); }, longestWithoutASocket: () => longest };
}
