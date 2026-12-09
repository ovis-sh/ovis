import { afterEach, describe, expect, it } from "bun:test";
import { type EventFrame, HerdrError, herdrMayListen, herdrRpc, type SubscribeHandlers, subscribeEvents } from "./client.ts";
import { type HerdrWire, serveWire, type WireReply } from "./wire.ts";

const ADDRESS = "/nonexistent/ovis-wire-test/herdr-core.sock";

let unserve: (() => void) | null = null;
afterEach(() => { unserve?.(); unserve = null; });

/** A runtime served in this process that answers from `answer` and hands each subscription's handlers to the test. */
function served(answer: (method: string, params: Record<string, unknown>) => WireReply | Promise<WireReply> = () => ({ result: null })) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const subscribers: { handlers: SubscribeHandlers; closed: boolean }[] = [];
  const wire: HerdrWire = {
    call: async (method, params) => { calls.push({ method, params }); return answer(method, params); },
    subscribe: (_subscriptions, handlers) => {
      const subscriber = { handlers, closed: false };
      subscribers.push(subscriber);
      return { close: () => { subscriber.closed = true; } };
    },
  };
  unserve = serveWire(ADDRESS, wire);
  return { calls, subscribers };
}

describe("a call to a runtime served in this process", () => {
  it("asks the sender's guard only on a later turn of the event loop than the call", async () => {
    served();
    const order: string[] = [];
    setImmediate(() => order.push("turn"));
    const call = herdrRpc("test.call", {}, ADDRESS, 1000, () => { order.push("guard"); return true; });
    order.push("caller");
    await call;
    expect(order).toEqual(["caller", "turn", "guard"]);
  });

  it("sends nothing when the guard refuses, as cancelled", async () => {
    const { calls } = served();
    await expect(herdrRpc("test.call", {}, ADDRESS, 1000, () => false)).rejects.toMatchObject({ code: "cancelled", fromReply: false });
    expect(calls).toEqual([]);
  });

  it("sends nothing when its time runs out while the sender is confirmed", async () => {
    const { calls } = served();
    const confirmed = Promise.withResolvers<boolean>();
    await expect(herdrRpc("test.call", {}, ADDRESS, 20, undefined, () => confirmed.promise)).rejects.toMatchObject({ code: "timeout" });
    confirmed.resolve(true);
    // a call made after it reaches the wire only once the late confirm could have sent the first
    await herdrRpc("test.after", {}, ADDRESS);
    expect(calls.map((call) => call.method)).toEqual(["test.after"]);
  });

  it("tells the runtime's refusal as a reply, as herdr's", async () => {
    served(() => ({ error: { code: "pane_not_found", message: "no pane t9" } }));
    const refused = await herdrRpc("test.call", {}, ADDRESS).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(HerdrError);
    expect(refused).toMatchObject({ code: "pane_not_found", message: "no pane t9", fromReply: true });
  });

  it("gives the runtime and the caller each a copy of their own", async () => {
    const kept = { panes: ["t1"] };
    const { calls } = served(() => ({ result: kept }));
    const params = { pane_id: "t1", nested: { lines: 3 } };
    const answer = await herdrRpc<{ panes: string[] }>("test.call", params, ADDRESS);
    answer.panes.push("t2");
    params.nested.lines = 4;
    expect(kept).toEqual({ panes: ["t1"] });
    expect(calls[0]!.params).toEqual({ pane_id: "t1", nested: { lines: 3 } });
  });

  it("is listened for at its address, which no socket backs", async () => {
    served();
    expect(await herdrMayListen(ADDRESS)).toBe(true);
  });
});

describe("an events subscription to a runtime served in this process", () => {
  function subscribe() {
    const told: string[] = [];
    const closed = Promise.withResolvers<void>();
    const subscription = subscribeEvents([{ type: "pane.created" }], {
      onStarted: () => told.push("started"),
      onEvent: (frame: EventFrame) => told.push(`event ${String(frame.data?.["pane_id"])}`),
      onError: (error) => told.push(`error ${error instanceof HerdrError ? error.code : error.message}`),
      onClose: () => { told.push("closed"); closed.resolve(); },
    }, ADDRESS);
    return { told, closed: closed.promise, subscription };
  }

  it("tells the start, the events in order and the end once, none before subscribing returns", async () => {
    const { subscribers } = served();
    const { told, closed } = subscribe();
    const wire = subscribers[0]!.handlers;
    wire.onStarted?.();
    wire.onEvent({ event: "pane.created", data: { pane_id: "t1" } });
    wire.onEvent({ event: "pane.created", data: { pane_id: "t2" } });
    wire.onError?.(new HerdrError("bad_frame", "too long", true));
    wire.onClose?.();
    wire.onClose?.();
    expect(told).toEqual([]);
    await closed;
    expect(told).toEqual(["started", "event t1", "event t2", "error bad_frame", "closed"]);
  });

  it("tells nothing once the subscriber closed it, and closes the runtime's side", async () => {
    const { subscribers } = served();
    const { told, subscription } = subscribe();
    subscribers[0]!.handlers.onStarted?.();
    subscription.close();
    subscribers[0]!.handlers.onEvent({ event: "pane.created", data: { pane_id: "t1" } });
    subscribers[0]!.handlers.onClose?.();
    // a second subscription's end is told after anything the first could still have told
    const second = subscribe();
    subscribers[1]!.handlers.onClose?.();
    await second.closed;
    expect(told).toEqual([]);
    expect(subscribers[0]!.closed).toBe(true);
  });

  it("keeps a handler that throws off the runtime's stack, and tells the next event", async () => {
    const { subscribers } = served();
    const seen: string[] = [];
    const closed = Promise.withResolvers<void>();
    subscribeEvents([{ type: "pane.created" }], {
      onEvent: (frame) => {
        seen.push(String(frame.data?.["pane_id"]));
        if (frame.data?.["pane_id"] === "t1") throw new Error("a subscriber's bug");
      },
      onClose: () => closed.resolve(),
    }, ADDRESS);
    const wire = subscribers[0]!.handlers;
    expect(() => {
      wire.onEvent({ event: "pane.created", data: { pane_id: "t1" } });
      wire.onEvent({ event: "pane.created", data: { pane_id: "t2" } });
      wire.onClose?.();
    }).not.toThrow();
    await closed.promise;
    expect(seen).toEqual(["t1", "t2"]);
  });

  it("hands each event over as a copy of its own", async () => {
    const { subscribers } = served();
    const frames: EventFrame[] = [];
    const closed = Promise.withResolvers<void>();
    subscribeEvents([{ type: "pane.created" }], { onEvent: (frame) => frames.push(frame), onClose: () => closed.resolve() }, ADDRESS);
    const data: Record<string, unknown> = { pane_id: "t1", core_status_time: undefined };
    subscribers[0]!.handlers.onEvent({ event: "pane.created", data });
    data["pane_id"] = "t9";
    subscribers[0]!.handlers.onClose?.();
    await closed.promise;
    expect(frames).toEqual([{ event: "pane.created", data: { pane_id: "t1" } }]);
  });
});
