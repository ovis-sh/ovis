import { afterEach, expect, it, jest } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportPublicKey, generateKeyPair, importPublicKey } from "../shared/relay-e2ee.ts";
import type { RelaySocket } from "../shared/relay-channel.ts";
import { PC_ANSWER_MS } from "../shared/relay-channel.ts";
import { deriveServerId } from "../shared/relay-server-proof.ts";
import type { CompletionTracker } from "./completion.ts";
import { ACCOUNT_PC_CHECK_WINDOW_MS, ACCOUNT_PC_CHECKS_PER_WINDOW, MachineManager } from "./machines.ts";
import type { PushService } from "./push.ts";

const ends: (() => void)[] = [];
afterEach(() => { jest.useRealTimers(); for (const end of ends.splice(0).reverse()) end(); });

/** A relay that assigns the connection at once and never brings a PC: what a PC that does not answer looks like. */
class SilentRelay {
  binaryType: BinaryType = "arraybuffer";
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  closed: number | null = null;
  get readyState(): number { return this.closed === null ? 1 : 3; }
  send(): void {}
  close(code = 1000): void { if (this.closed === null) this.closed = code; }
}

it("waits as long for another PC of the account to answer as a device does, before it says nothing answered", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-account-pc-check-"));
  let assigned = false;
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("local offline"); }, { relaySocket: () => {
    const socket = new SilentRelay();
    queueMicrotask(() => { socket.onopen?.(new Event("open")); socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16) }) })); assigned = true; });
    return socket as unknown as RelaySocket;
  } });
  ends.push(() => { manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const key = generateKeyPair().publicKey;
  const pc = { server_id: deriveServerId(importPublicKey(exportPublicKey(key))), server_public_key: exportPublicKey(key), relay: "wss://relay.example", name: "Desk" };
  jest.useFakeTimers();
  let answer: unknown = null;
  void manager.checkAccountPcs([pc]).then((found) => { answer = found; });
  const deadline = Date.now() + 10_000;
  while (!assigned) { if (Date.now() > deadline) throw new Error("the relay was never asked"); await Promise.resolve(); jest.advanceTimersByTime(0); await new Promise((resolve) => setImmediate(resolve)); }
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  // past the 10 s it waited before, and short of what a device waits: still waiting
  jest.advanceTimersByTime(PC_ANSWER_MS - 1_000);
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  expect(answer).toBeNull();
  jest.advanceTimersByTime(2_000);
  for (let turn = 0; turn < 50 && answer === null; turn++) await new Promise((resolve) => setImmediate(resolve));
  expect(answer).toEqual([{ server_id: pc.server_id, state: "offline" }]);
});

it("coalesces concurrent checks across tabs, reuses cached states within a minute, and caps relay probes per minute", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-account-pc-budget-"));
  let now = 1_000_000;
  const opened: string[] = [];
  const held: (() => void)[] = [];
  let holdNext = true;
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("local offline"); }, {
    now: () => now,
    relaySocket: (url) => {
      opened.push(url);
      const socket = new SilentRelay();
      const finish = () => { socket.onclose?.(new CloseEvent("close", { code: 1006 })); };
      if (holdNext) held.push(finish);
      else queueMicrotask(finish);
      return socket as unknown as RelaySocket;
    },
  });
  ends.push(() => { manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const makePc = (index: number) => {
    const key = generateKeyPair().publicKey;
    return { server_id: deriveServerId(importPublicKey(exportPublicKey(key))), server_public_key: exportPublicKey(key), relay: "wss://relay.example", name: `PC ${index}` };
  };
  const pcs = Array.from({ length: ACCOUNT_PC_CHECKS_PER_WINDOW + 4 }, (_, index) => makePc(index));

  // 4 concurrent tabs asking for the same PC open exactly 1 relay socket
  const concurrent = Promise.all([
    manager.checkAccountPcs([pcs[0]!]),
    manager.checkAccountPcs([pcs[0]!]),
    manager.checkAccountPcs([pcs[0]!]),
    manager.checkAccountPcs([pcs[0]!]),
  ]);
  for (let turn = 0; turn < 20 && held.length === 0; turn++) await Promise.resolve();
  expect(opened).toHaveLength(1);
  held.splice(0).forEach((resolve) => resolve());
  const results = await concurrent;
  for (const result of results) expect(result).toEqual([{ server_id: pcs[0]!.server_id, state: "unreachable" }]);

  // repeating the same PC inside the 60s window returns the cached result without opening a relay socket
  holdNext = false;
  const cached = await manager.checkAccountPcs([pcs[0]!]);
  expect(cached).toEqual([{ server_id: pcs[0]!.server_id, state: "unreachable" }]);
  expect(opened).toHaveLength(1);

  // asking for all remaining PCs across multiple tabs stays capped at ACCOUNT_PC_CHECKS_PER_WINDOW probes in the window
  await Promise.all([
    manager.checkAccountPcs(pcs.slice(1)),
    manager.checkAccountPcs(pcs.slice(1)),
  ]);
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);

  // once the minute window elapses, previously throttled PCs can probe fresh
  now += ACCOUNT_PC_CHECK_WINDOW_MS;
  await manager.checkAccountPcs([pcs[ACCOUNT_PC_CHECKS_PER_WINDOW]!]);
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW + 1);
});

it("keeps the probe budget and in-flight coalescing across window signer changes, reuses cached support in startAccountPc, and never returns expired states when throttled", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-account-pc-r3-"));
  let now = 2_000_000;
  const opened: string[] = [];
  const held: (() => void)[] = [];
  let holdNext = true;
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("local offline"); }, {
    now: () => now,
    relaySocket: (url) => {
      opened.push(url);
      const socket = new SilentRelay();
      const finish = () => { socket.onclose?.(new CloseEvent("close", { code: 1006 })); };
      if (holdNext) held.push(finish);
      else queueMicrotask(finish);
      return socket as unknown as RelaySocket;
    },
  });
  ends.push(() => { manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const makePc = (index: number) => {
    const key = generateKeyPair().publicKey;
    return { server_id: deriveServerId(importPublicKey(exportPublicKey(key))), server_public_key: exportPublicKey(key), relay: "wss://relay.example", name: `PC ${index}` };
  };
  const batch = Array.from({ length: ACCOUNT_PC_CHECKS_PER_WINDOW }, (_, index) => makePc(index));

  // 1. Start 8 in-flight checks, then switch the window signer: must NOT clear in-flight coalescing or rolling budget
  const firstSigner = manager.watchWindowSigns({ send() {}, close() {} }, "a".repeat(122));
  const pendingFirst = manager.checkAccountPcs(batch);
  for (let turn = 0; turn < 20 && held.length < ACCOUNT_PC_CHECKS_PER_WINDOW; turn++) await Promise.resolve();
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);
  // Switching signer triggers dropWindowPcs(); requesting the same 8 PCs again must open 0 new sockets
  const secondSigner = manager.watchWindowSigns({ send() {}, close() {} }, "b".repeat(122));
  const pendingSecond = manager.checkAccountPcs(batch);
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);
  held.splice(0).forEach((resolve) => resolve());
  await Promise.all([pendingFirst, pendingSecond]);
  firstSigner();
  secondSigner();

  // 2. Concurrent startAccountPc calls while cached / budget spent open 0 extra sockets
  holdNext = false;
  const startCalls = await Promise.allSettled([
    manager.startAccountPc(batch[0]!),
    manager.startAccountPc(batch[0]!),
    manager.startAccountPc(batch[0]!),
    manager.startAccountPc(batch[0]!),
  ]);
  expect(startCalls.every((result) => result.status === "rejected")).toBe(true);
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);

  // 3. Expired cache entry ("outdated") must NOT be returned as fresh when budget is exhausted,
  // and deferred responses include retry_after_ms so clients schedule automatic recovery when capacity returns.
  const outdatedPc = makePc(99);
  const outdatedKey = `${outdatedPc.server_id}\n${outdatedPc.server_public_key}\n${outdatedPc.relay}`;
  (manager as unknown as { accountPcCheckCache: Map<string, { state: string; at: number }> }).accountPcCheckCache.set(outdatedKey, { state: "outdated", at: now - ACCOUNT_PC_CHECK_WINDOW_MS - 1_000 });
  const throttled = await manager.checkAccountPcs([outdatedPc]);
  expect(throttled).toEqual([{ server_id: outdatedPc.server_id, state: "unreachable", retry_after_ms: ACCOUNT_PC_CHECK_WINDOW_MS }]);
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);

  // 4. An expired "ready" entry hitting a full probe budget in startAccountPc must throw `throttled` with retryAfterMs
  //    rather than falsely reporting an online PC as `offline`.
  const readyPc = makePc(100);
  const readyKey = `${readyPc.server_id}\n${readyPc.server_public_key}\n${readyPc.relay}`;
  (manager as unknown as { accountPcCheckCache: Map<string, { state: string; at: number }> }).accountPcCheckCache.set(readyKey, { state: "ready", at: now - ACCOUNT_PC_CHECK_WINDOW_MS - 1_000 });
  const startErr = await manager.startAccountPc(readyPc).then(() => null, (error: unknown) => error);
  expect(startErr).toMatchObject({ name: "AccountPcError", failure: "throttled", retryAfterMs: ACCOUNT_PC_CHECK_WINDOW_MS });
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);
});
