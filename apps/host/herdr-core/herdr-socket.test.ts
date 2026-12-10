import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EventFrame, herdrRpc, type SubscribeHandlers, subscribeEvents } from "../herdr/client.ts";
import type { HerdrWire } from "../herdr/wire.ts";
import { startHerdrCoreAdapter } from "./herdr-socket.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** The adapter's socket in a folder of its own, in front of a stand-in wire; nothing is served in this process, so the client dials it. */
async function adapter(): Promise<{ socket: string; calls: string[]; subscribed: Promise<SubscribeHandlers> }> {
  const dir = mkdtempSync(join(tmpdir(), "ovis-adapter-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const calls: string[] = [];
  const subscribed = Promise.withResolvers<SubscribeHandlers>();
  const wire: HerdrWire = {
    call: async (method) => { calls.push(method); return method === "test.refused" ? { error: { code: "pane_not_found", message: "no pane" } } : { result: { answered: method } }; },
    subscribe: (_subscriptions, handlers) => { subscribed.resolve(handlers); return { close: () => {} }; },
  };
  const socket = join(dir, "herdr-core.sock");
  const started = await startHerdrCoreAdapter(wire, socket);
  cleanups.push(() => started.stop());
  return { socket, calls, subscribed: subscribed.promise };
}

describe("herdr-core's adapter socket", () => {
  it("answers a request from the wire, and its refusal as herdr's", async () => {
    const { socket, calls } = await adapter();
    expect(await herdrRpc<{ answered: string }>("test.call", {}, socket)).toEqual({ answered: "test.call" });
    await expect(herdrRpc("test.refused", {}, socket)).rejects.toMatchObject({ code: "pane_not_found", fromReply: true });
    expect(calls).toEqual(["test.call", "test.refused"]);
  });

  it("streams a subscription's acknowledgement and events from the wire", async () => {
    const { socket, subscribed } = await adapter();
    const started = Promise.withResolvers<void>();
    const told = Promise.withResolvers<EventFrame>();
    const subscription = subscribeEvents([{ type: "pane.created" }], { onStarted: () => started.resolve(), onEvent: (frame) => told.resolve(frame) }, socket);
    cleanups.push(() => subscription.close());
    const wire = await subscribed;
    wire.onStarted?.();
    await started.promise;
    wire.onEvent({ event: "pane.created", data: { pane_id: "t1" } });
    expect(await told.promise).toEqual({ event: "pane.created", data: { pane_id: "t1" } });
  });

  it("refuses a second adapter on a live socket and leaves the first answering", async () => {
    const { socket } = await adapter();
    const second = startHerdrCoreAdapter({ call: async () => ({ result: null }), subscribe: () => ({ close: () => {} }) }, socket);
    await expect(second).rejects.toThrow(/still listening/);
    expect(await herdrRpc<{ answered: string }>("test.call", {}, socket)).toEqual({ answered: "test.call" });
  });

  it("replaces a socket file a killed server left behind", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-adapter-dead-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const dead = join(dir, "herdr-core.sock");
    const gone = Bun.spawn([process.execPath, "-e", `Bun.listen({ unix: ${JSON.stringify(dead)}, socket: { data() {} } }); console.log("up")`], { stdout: "pipe" });
    cleanups.push(async () => { gone.kill("SIGKILL"); await gone.exited; });
    await gone.stdout.getReader().read();
    gone.kill("SIGKILL");
    await gone.exited;
    expect(existsSync(dead)).toBe(true);
    const started = await startHerdrCoreAdapter({ call: async () => ({ result: "fresh" }), subscribe: () => ({ close: () => {} }) }, dead);
    cleanups.push(() => started.stop());
    expect(await herdrRpc<string>("test.call", {}, dead)).toBe("fresh");
  });
});
