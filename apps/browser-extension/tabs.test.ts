import { afterEach, expect, test } from "bun:test";
import { until } from "../host/services/browser/own-computer.test-helpers.ts";
import { Tabs } from "./tabs.ts";

type Listener = (...given: never[]) => void;
const event = () => {
  const all = new Set<Listener>();
  return { addListener: (one: Listener) => { all.add(one); }, removeListener: (one: Listener) => { all.delete(one); }, comes: (...given: unknown[]) => { for (const one of all) one(...given as never[]); } };
};
const before = (globalThis as Record<string, unknown>)["chrome"];
afterEach(() => { (globalThis as Record<string, unknown>)["chrome"] = before; });

/** A Chrome with a window of its person's (1), and in it their tab 7. `openers`: which target Chrome calls the opener of a tab, once it is asked of it. */
function browser() {
  const tabs = new Map<number, number>([[7, 1]]), out = new Set<number>(), onUpdated = event(), attached: number[] = [], openers = new Map<number, string>(), asks = new Map<number, Promise<void>>(), onCreated = event(), onRemoved = event(), onEvent = event();
  let made = 100, groups = 0;
  const chrome = {
    windows: { create: async () => { const id = made += 1; tabs.set(id, 2); return { id: 2, tabs: [{ id }] }; } },
    tabs: {
      onCreated, onRemoved, onUpdated, get: async (id: number) => ({ id, active: false, groupId: out.has(id) ? -1 : 1, windowId: tabs.get(id) }), query: async () => [], update: async () => undefined, group: async () => groups += 1, ungroup: async () => undefined,
      create: async ({ windowId }: { windowId: number }) => { const id = made += 1; tabs.set(id, windowId); return { id }; },
      remove: async (id: number) => { if (tabs.delete(id)) onRemoved.comes(id); },
    },
    tabGroups: { update: async () => undefined },
    debugger: {
      onEvent, onDetach: event(), attach: async ({ tabId }: { tabId: number }) => { attached.push(tabId); }, detach: async () => undefined,
      sendCommand: async ({ tabId }: { tabId: number }, method: string) => { if (method !== "Target.getTargetInfo") return {}; await asks.get(tabId); return { targetInfo: { targetId: `target ${tabId}`, openerId: openers.get(tabId) } }; },
    },
  };
  Object.assign(globalThis, { chrome });
  return {
    tabs, attached, openers, asks,
    /** somebody takes a tab out of its group */
    takesOut: (id: number): void => { out.add(id); onUpdated.comes(id, { groupId: -1 }); },
    /** a page says that it opens a window, and a tab comes: in that window, and beside that one, which was in front there */
    opens: (by: number, id: number, windowId: number, openerTabId: number): void => { onEvent.comes({ tabId: by }, "Page.windowOpen", {}); tabs.set(id, windowId); onCreated.comes({ id, windowId, groupId: -1, active: true, openerTabId }); },
  };
}
/** The window of Ovis's with a page in it. */
async function open() {
  const chrome = browser(), known: (readonly number[])[] = [], tabs = new Tabs((all) => { known.push(all); });
  await tabs.opens();
  const { targetId } = await tabs.cdp.call("Target.createTarget");
  const [keeper, page] = known.at(-1)!.toSorted((one, other) => one - other);
  if (keeper === undefined || page === undefined) throw new Error("no page is there");
  chrome.attached.length = 0;
  return { ...chrome, all: tabs, known: () => known.at(-1), keeper, page, target: targetId as string };
}

test("a window that a page of Ovis's opens is held, and one of the person's own is not even looked at", async () => {
  const { opens, openers, attached, known, keeper, page, target, all } = await open();
  openers.set(201, "target 7");
  opens(page, 201, 1, 7);
  openers.set(202, target);
  opens(page, 202, 2, page);
  await until(() => known()!.includes(202));
  // a pop-up has a window of its own
  openers.set(203, target);
  opens(page, 203, 3, page);
  await until(() => known()!.includes(203));
  expect([attached, known()!.toSorted((one, other) => one - other)]).toEqual([[202, 203], [keeper, page, 202, 203]]);
  await all.ends();
});

test("one that is on its way as the window of Ovis closes is closed with it", async () => {
  const { opens, openers, asks, tabs, attached, known, page, target, all } = await open(), says = Promise.withResolvers<void>();
  openers.set(202, target);
  asks.set(202, says.promise);
  opens(page, 202, 2, page);
  await until(() => attached.includes(202));
  const ends = all.ends();
  says.resolve();
  await ends;
  expect([[...tabs.keys()], known()]).toEqual([[7], []]);
});

test("one that the person takes out of the group is theirs, also while Chrome is still letting the gate at it", async () => {
  const { opens, openers, asks, takesOut, tabs, attached, known, page, target, all } = await open(), says = Promise.withResolvers<void>();
  // a window that a page has opened, and a page that an agent has asked for
  openers.set(202, target);
  asks.set(202, says.promise);
  opens(page, 202, 2, page);
  await until(() => attached.includes(202));
  const next = Math.max(...tabs.keys(), 101) < 200 ? 0 : Math.max(...[...tabs.keys()].filter((id) => id < 200)) + 1;
  asks.set(next, says.promise);
  const made = all.cdp.call("Target.createTarget").then(() => "it came", () => "it did not");
  await until(() => attached.includes(next));
  takesOut(next);
  await until(() => !known()!.includes(next));
  says.resolve();
  expect(await made).toBe("it did not");
  await until(() => known()!.includes(202));
  takesOut(202);
  await until(() => !known()!.includes(202));
  await all.ends();
  // both stand there still
  expect([...tabs.keys()].toSorted((one, other) => one - other)).toEqual([7, next, 202]);
});
