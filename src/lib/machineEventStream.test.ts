import { expect, it } from "bun:test";
import type { ServerMessage } from "../../shared/protocol.ts";
import { keepMachineEvents, type MachineEventSocket } from "./machineEventStream.ts";

it("hands the fallback the roster read the PC named when it ended the socket's events, and none when it named nothing", () => {
  const listeners = new Set<(message: ServerMessage) => void>();
  const socket: MachineEventSocket = {
    machineEventsAvailable: true, machineEventsNotify: false, outputStopped: false, connect: () => {}, setMachineEvents: () => {},
    on: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onDisconnect: () => () => {},
  };
  const tell = (message: ServerMessage): void => { for (const listener of [...listeners]) listener(message); };
  const fallbacks: (string | undefined)[] = [];
  const noop = (): void => {};
  for (const ended of [{ type: "machine-events-ended", use: "poll" }, { type: "machine-events-ended", use: "sse" }, { type: "machine-events-ended" }] as ServerMessage[]) {
    const stop = keepMachineEvents(socket, { opened: noop, lost: noop, closed: noop, message: noop, previous: () => undefined, unreadable: noop },
      (_handlers, use) => { fallbacks.push(use); return noop; });
    tell(ended);
    stop();
  }
  expect(fallbacks).toEqual(["poll", "sse", undefined]);
});

it("stays on the roster reads a PC named across its socket's reconnects: no new subscription to overflow, no loss told", () => {
  const listeners = new Set<(message: ServerMessage) => void>();
  const disconnects = new Set<() => void>();
  let available: boolean | null = true;
  const subscriptions: boolean[] = [];
  const socket: MachineEventSocket = {
    get machineEventsAvailable() { return available; }, machineEventsNotify: false, outputStopped: false, connect: () => {},
    setMachineEvents: (enabled) => { subscriptions.push(enabled); },
    on: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onDisconnect: (listener) => { disconnects.add(listener); return () => { disconnects.delete(listener); }; },
  };
  const tell = (message: ServerMessage): void => { for (const listener of [...listeners]) listener(message); };
  const said: string[] = [];
  const fallbacks: (string | undefined)[] = [];
  let stops = 0;
  const noop = (): void => {};
  const stop = keepMachineEvents(socket, { opened: () => said.push("opened"), lost: () => said.push("lost"), closed: noop, message: noop, previous: () => undefined, unreadable: noop },
    (_handlers, use) => { fallbacks.push(use); return () => { stops += 1; }; });
  expect(subscriptions).toEqual([true]);
  tell({ type: "machine-events-ended", use: "poll" } as ServerMessage);
  expect({ said, fallbacks, subscriptions }).toEqual({ said: ["opened", "lost"], fallbacks: ["poll"], subscriptions: [true] });
  // the socket drops and comes back, as a slow carrier's does: the reads stay, and the roster is not pushed again to overflow it
  available = null;
  for (const disconnect of [...disconnects]) disconnect();
  available = true;
  tell({ type: "features", features: ["machine-events"] } as unknown as ServerMessage);
  expect({ said, fallbacks, subscriptions, stops }).toEqual({ said: ["opened", "lost"], fallbacks: ["poll"], subscriptions: [true], stops: 0 });
  stop();
  expect(stops).toBe(1);
});

it("subscribes again after a reconnect when the PC named the stream, or nothing (a PC from before the roster read was named)", () => {
  for (const ended of [{ type: "machine-events-ended", use: "sse" }, { type: "machine-events-ended" }] as ServerMessage[]) {
    const listeners = new Set<(message: ServerMessage) => void>();
    const disconnects = new Set<() => void>();
    let available: boolean | null = true;
    const subscriptions: boolean[] = [];
    let stops = 0;
    const noop = (): void => {};
    const socket: MachineEventSocket = {
      get machineEventsAvailable() { return available; }, machineEventsNotify: false, outputStopped: false, connect: noop,
      setMachineEvents: (enabled) => { subscriptions.push(enabled); },
      on: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      onDisconnect: (listener) => { disconnects.add(listener); return () => { disconnects.delete(listener); }; },
    };
    const tell = (message: ServerMessage): void => { for (const listener of [...listeners]) listener(message); };
    const stop = keepMachineEvents(socket, { opened: noop, lost: noop, closed: noop, message: noop, previous: () => undefined, unreadable: noop },
      () => () => { stops += 1; });
    tell(ended);
    available = null;
    for (const disconnect of [...disconnects]) disconnect();
    available = true;
    tell({ type: "features", features: ["machine-events"] } as unknown as ServerMessage);
    // the socket carries the events again, in place of the fallback the end had opened
    expect({ subscriptions, stops }).toEqual({ subscriptions: [true, true], stops: 1 });
    stop();
  }
});

it("reads the roster once per notice from a PC that offers it, once more for a notice that came during the read, and drops a read answered after the end", async () => {
  const listeners = new Set<(message: ServerMessage) => void>();
  const subscriptions: [boolean, boolean][] = [];
  const socket: MachineEventSocket = {
    machineEventsAvailable: true, machineEventsNotify: true, outputStopped: false, connect: () => {},
    setMachineEvents: (enabled, notify) => { subscriptions.push([enabled, notify === true]); },
    on: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onDisconnect: () => () => {},
  };
  const tell = (message: ServerMessage): void => { for (const listener of [...listeners]) listener(message); };
  const reads: ((machines: unknown) => void)[] = [];
  const shown: string[][] = [];
  const noop = (): void => {};
  const stop = keepMachineEvents(socket, {
    opened: noop, lost: noop, closed: noop, previous: () => undefined, unreadable: noop,
    message: (event) => { if (event.type === "machines") shown.push(event.machines.map((machine) => machine.name)); },
    read: () => new Promise((resolve) => { reads.push(resolve); }),
  }, () => () => {});
  const pc = (name: string) => [{ id: "local", name, kind: "local", enabled: true, state: "connected", error: null, snapshot: null }];
  const settled = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };
  expect(subscriptions).toEqual([[true, true]]);
  tell({ type: "machines-changed", revision: 1 } as ServerMessage);
  tell({ type: "machines-changed", revision: 2 } as ServerMessage);
  tell({ type: "machines-changed", revision: 3 } as ServerMessage);
  expect(reads.length).toBe(1);
  reads[0]!(pc("A"));
  await settled();
  // notices 2 and 3 came while it was out: one read more, for both
  expect({ shown, reads: reads.length }).toEqual({ shown: [["A"]], reads: 2 });
  reads[1]!(pc("B"));
  await settled();
  expect({ shown, reads: reads.length }).toEqual({ shown: [["A"], ["B"]], reads: 2 });
  tell({ type: "machines-changed", revision: 4 } as ServerMessage);
  stop();
  reads[2]!(pc("Late"));
  await settled();
  expect(shown).toEqual([["A"], ["B"]]);
});

it("asks a PC that offers no notice for the roster itself, as before", () => {
  const subscriptions: [boolean, boolean][] = [];
  const socket: MachineEventSocket = {
    machineEventsAvailable: true, machineEventsNotify: false, outputStopped: false, connect: () => {},
    setMachineEvents: (enabled, notify) => { subscriptions.push([enabled, notify === true]); },
    on: () => () => {}, onDisconnect: () => () => {},
  };
  const noop = (): void => {};
  const stop = keepMachineEvents(socket, { opened: noop, lost: noop, closed: noop, message: noop, previous: () => undefined, unreadable: noop, read: async () => [] }, () => () => {});
  expect(subscriptions).toEqual([[true, false]]);
  stop();
});
