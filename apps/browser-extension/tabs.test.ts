import { afterEach, expect, test } from "bun:test";
import { until } from "../host/services/browser/own-computer.test-helpers.ts";
import { clears, type Standing, Tabs } from "./tabs.ts";

type Listener = (...given: never[]) => void;
const event = () => {
  const all = new Set<Listener>();
  return { addListener: (one: Listener) => { all.add(one); }, removeListener: (one: Listener) => { all.delete(one); }, comes: (...given: unknown[]) => { for (const one of all) one(...given as never[]); } };
};
const before = (globalThis as Record<string, unknown>)["chrome"];
afterEach(() => { (globalThis as Record<string, unknown>)["chrome"] = before; });

/** A Chrome with a window of its person's (1), and in it their tab 7. `openers`: which target Chrome calls the opener of a tab, once it is asked of it. */
function browser() {
  const tabs = new Map<number, number>([[7, 1]]), groups = new Map<number, number>(), sites = new Map<number, string>(), makes: { waits: Promise<void> } = { waits: Promise.resolve() }, onUpdated = event(), onDetach = event(), attached: number[] = [], openers = new Map<number, string>(), asks = new Map<number, Promise<void>>(), onCreated = event(), onRemoved = event(), onEvent = event();
  let made = 100;
  const chrome = {
    windows: { create: async () => { const id = made += 1; tabs.set(id, 2); return { id: 2, tabs: [{ id }] }; } },
    tabs: {
      onCreated, onRemoved, onUpdated, get: async (id: number) => { if (!tabs.has(id)) throw new Error("No tab with that id"); return { id, active: false, groupId: groups.get(id) ?? -1, windowId: tabs.get(id) }; }, query: async () => [], update: async () => undefined, group: async ({ tabIds: [id] }: { tabIds: [number] }) => { groups.set(id, 5); return 5; }, ungroup: async (id: number) => { groups.delete(id); },
      create: async ({ windowId }: { windowId: number }) => { const id = made += 1; tabs.set(id, windowId); await makes.waits; return { id }; },
      remove: async (id: number) => { if (tabs.delete(id)) onRemoved.comes(id); },
    },
    tabGroups: { update: async () => undefined },
    debugger: {
      onEvent, onDetach, attach: async ({ tabId }: { tabId: number }) => { attached.push(tabId); }, detach: async () => undefined,
      sendCommand: async ({ tabId }: { tabId: number }, method: string) => { if (method !== "Target.getTargetInfo") return {}; await asks.get(tabId); return { targetInfo: { targetId: `target ${tabId}`, url: sites.get(tabId) ?? "about:blank", openerId: openers.get(tabId) } }; },
    },
  };
  Object.assign(globalThis, { chrome });
  return {
    tabs, attached, openers, asks, groups, /** Chrome takes until then to make a tab */ makes,
    /** somebody goes somewhere in a tab */
    goesTo: (id: number, url: string): void => { sites.set(id, url); onUpdated.comes(id, { status: "loading" }); },
    /** somebody takes a tab out of its group */
    takesOut: (id: number): void => { groups.delete(id); onUpdated.comes(id, { groupId: -1 }); },
    /** Chrome lets go of a tab: as they have pressed "Cancel" in its bar, or for a moment */
    letsGo: (tabId: number, reason: string): void => { onDetach.comes({ tabId }, reason); },
    /** a page says that it opens a window, and a tab comes: in that window, and beside that one, which was in front there */
    opens: (by: number, id: number, windowId: number, openerTabId: number): void => { onEvent.comes({ tabId: by }, "Page.windowOpen", {}); tabs.set(id, windowId); onCreated.comes({ id, windowId, groupId: -1, active: true, openerTabId }); },
  };
}
/** The window of Ovis's with a page in it. */
async function open() {
  const chrome = browser(), known: (readonly Standing[])[] = [], tabs = new Tabs((all) => { known.push(all); });
  await tabs.opens();
  const { targetId } = await tabs.cdp.call("Target.createTarget");
  const keeper = known.at(-1)!.find(({ keeps }) => keeps)?.id, page = known.at(-1)!.find(({ keeps }) => !keeps)?.id;
  if (keeper === undefined || page === undefined) throw new Error("no page is there");
  chrome.attached.length = 0;
  return { ...chrome, all: tabs, /** as they are kept for the next one of these */ standing: () => known.at(-1)!, known: () => known.at(-1)!.map(({ id }) => id), keeper, page, target: targetId as string };
}

test("a window that a page of Ovis's opens is held, and one of the person's own is not even looked at", async () => {
  const { opens, openers, attached, known, keeper, page, target, all } = await open();
  openers.set(201, "target 7");
  opens(page, 201, 1, 7);
  openers.set(202, target);
  opens(page, 202, 2, page);
  await until(() => known().includes(202));
  // a pop-up has a window of its own
  openers.set(203, target);
  opens(page, 203, 3, page);
  await until(() => known().includes(203));
  expect([attached, known().toSorted((one, other) => one - other)]).toEqual([[202, 203], [keeper, page, 202, 203]]);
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
  await until(() => !known().includes(next));
  says.resolve();
  expect(await made).toBe("it did not");
  await until(() => known().includes(202));
  takesOut(202);
  await until(() => !known().includes(202));
  await all.ends();
  // both stand there still
  expect([...tabs.keys()].toSorted((one, other) => one - other)).toEqual([7, next, 202]);
});

test("one that they take out while the window of Ovis is closing stays", async () => {
  const { opens, openers, asks, takesOut, tabs, attached, page, target, all } = await open(), says = Promise.withResolvers<void>();
  openers.set(202, target);
  asks.set(202, says.promise);
  opens(page, 202, 2, page);
  await until(() => attached.includes(202));
  const ends = all.ends();
  takesOut(page);
  says.resolve();
  await ends;
  expect([...tabs.keys()]).toEqual([7, page]);
});

test("a page that is asked for as they press \"Cancel\" in Chrome's bar is none any more", async () => {
  const { letsGo, makes, tabs, attached, known, page, all } = await open(), made = Promise.withResolvers<void>();
  makes.waits = made.promise;
  const next = all.cdp.call("Target.createTarget").then(() => "it came", () => "it did not");
  letsGo(page, "canceled_by_user");
  const before = attached.length;
  made.resolve();
  expect([await next, attached.length, known()]).toEqual(["it did not", before, []]);
  // what stood open is theirs, and the empty ones are gone
  await until(() => tabs.size === 2);
  expect([...tabs.keys()]).toEqual([7, page]);
  await all.ends();
  expect([...tabs.keys()]).toEqual([7, page]);
});

test("a window of a page that they have taken out is theirs, also where Chrome had let go of that page for a moment", async () => {
  const { opens, openers, letsGo, takesOut, asks, tabs, known, page, target, all } = await open(), { targetId: other } = await all.cdp.call("Target.createTarget"), second = known().at(-2)!, says = Promise.withResolvers<void>();
  expect(other).toBe(`target ${second}`);
  // it is on its way back as they take it
  asks.set(page, says.promise);
  letsGo(page, "target_closed");
  takesOut(page);
  await until(() => !known().includes(page));
  says.resolve();
  openers.set(202, target);
  opens(second, 202, 2, page);
  await until(() => all.cdp !== undefined && tabs.has(202));
  openers.set(203, other as string);
  opens(second, 203, 2, second);
  await until(() => known().includes(203));
  expect(known().includes(202)).toBe(false);
  await all.ends();
  expect([...tabs.keys()].toSorted((one, two) => one - two)).toEqual([7, page, 202]);
});

test("the empty tab is theirs once they have gone somewhere in it, or have taken it out", async () => {
  for (const does of ["goes", "takes it out"]) for (const ends of ["the window is over", "the gate closes it", "they cancel"]) {
    const { goesTo, takesOut, letsGo, tabs, groups, keeper, page, known, all } = await open();
    if (does === "goes") goesTo(keeper, "https://news.test/");
    else {
      takesOut(keeper);
      await until(() => !known().includes(keeper));
    }
    if (ends === "the gate closes it") for (const targetId of [`target ${page}`, "keeper"]) await all.cdp.call("Target.closeTarget", { targetId });
    if (ends === "they cancel") letsGo(page, "canceled_by_user");
    await until(() => ends !== "they cancel" || !groups.has(keeper));
    await all.ends();
    expect([does, ends, [...tabs.keys()], groups.has(keeper), known()]).toEqual([does, ends, ends === "they cancel" ? [7, keeper, page] : [7, keeper], false, []]);
  }
});

test("of what an earlier one has left that is closed which is Ovis's still", async () => {
  const { tabs, groups, standing, page, keeper, opens, openers, target, known } = await open();
  // a pop-up has a window without a bar of tabs, and stands in no group
  openers.set(203, target);
  opens(page, 203, 3, page);
  await until(() => known().includes(203));
  await until(() => standing().every(({ group }) => group === 5));
  const left = standing().map((one) => one.id === 203 ? { id: 203 } : one);
  groups.delete(203);
  expect(left).toEqual([{ id: page, group: 5 }, { id: 203 }, { id: keeper, group: 5, keeps: true }]);
  // nobody was there to hear of it
  groups.delete(page);
  await clears([...left, { id: 999, group: 5 }]);
  expect([...tabs.keys()]).toEqual([7, page]);
});
