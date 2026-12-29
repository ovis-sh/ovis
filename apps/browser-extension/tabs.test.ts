import { afterEach, expect, jest, test } from "bun:test";
import { until } from "../host/services/browser/own-computer.test-helpers.ts";
import { clears, type Standing, Tabs } from "./tabs.ts";

type Listener = (...given: never[]) => void;
const event = () => {
  const all = new Set<Listener>();
  return { addListener: (one: Listener) => { all.add(one); }, removeListener: (one: Listener) => { all.delete(one); }, comes: (...given: unknown[]) => { for (const one of [...all]) one(...given as never[]); } };
};
const before = (globalThis as Record<string, unknown>)["chrome"];
afterEach(() => {
  jest.useRealTimers();
  (globalThis as Record<string, unknown>)["chrome"] = before;
});

interface Tab { window: number; group: number; url: string; /** which target Chrome calls its opener, once it is asked of it */ opener?: string | undefined; /** its page asks whether it is to be left, which its debugger answers, or its person */ asks?: boolean }

/** A Chrome with what this extension asks of it, and what its person does there. Tab 7 is their own, in their own window. */
function browser() {
  const tabs = new Map<number, Tab>([[7, { window: 1, group: -1, url: "https://mail.test/" }]]), /** the tab that is in front in each window */ front = new Map([[1, 7]]), debugged = new Set<number>(), /** each that the debugger was ever let at */ looked: number[] = [];
  const onCreated = event(), onRemoved = event(), onUpdated = event(), onEvent = event(), onDetach = event();
  /** `dragged`: they drag a tab, and Chrome edits none. `saved`: groups that Chrome has kept in their bookmarks, as the last tab of one closed. `raised`: windows that came before what they look at */
  const is = { dragged: false, refused: 0, saved: 0, raised: 0 }, /** Chrome takes until then to do that with a tab */ slow = new Map<"make" | `${"attach" | "ask" | "close"} ${number}`, Promise<void>>();
  let serial = 100, groups = 4;
  const its = (id: number): Tab => {
    const tab = tabs.get(id);
    if (!tab) throw new Error(`No tab with id: ${id}.`);
    return tab;
  };
  const edits = (): void => {
    if (!is.dragged) return;
    is.refused += 1;
    throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
  };
  const makes = (window: number): number => {
    const id = serial += 1;
    tabs.set(id, { window, group: -1, url: "about:blank" });
    onCreated.comes({ id, windowId: window, groupId: -1, active: false });
    return id;
  };
  const stands = (id: number, group: number): void => {
    its(id).group = group;
    onUpdated.comes(id, { groupId: group });
  };
  const goes = (id: number): void => {
    const { group } = its(id);
    if (group !== -1 && [...tabs.values()].filter((tab) => tab.group === group).length === 1) is.saved += 1;
    tabs.delete(id);
    if (debugged.delete(id)) onDetach.comes({ tabId: id }, "target_closed");
    onRemoved.comes(id);
  };
  const goesTo = (id: number, url: string): void => {
    its(id).url = url;
    onUpdated.comes(id, { status: "loading" });
  };
  const chrome = {
    windows: { create: async ({ focused }: { focused: boolean }) => { const id = makes(2); front.set(2, id); is.raised += Number(focused); return { id: 2, tabs: [{ id }] }; } },
    tabs: {
      onCreated, onRemoved, onUpdated,
      get: async (id: number) => ({ id, active: front.get(its(id).window) === id, groupId: its(id).group, windowId: its(id).window }),
      query: async ({ groupId }: { groupId: number }) => [...tabs].filter(([, { group }]) => group === groupId).map(([id]) => ({ id })),
      update: async (id: number) => { edits(); front.set(its(id).window, id); },
      create: async ({ windowId, active }: { windowId: number; active: boolean }) => { edits(); const id = makes(windowId); is.raised += Number(active); await slow.get("make"); return { id }; },
      group: async ({ tabIds: [id], groupId = groups += 1 }: { tabIds: [number]; groupId?: number }) => { edits(); stands(id, groupId); return groupId; },
      ungroup: async (id: number) => { edits(); if (its(id).group !== -1) stands(id, -1); },
      discard: async (id: number) => { edits(); its(id).asks = false; return { id }; },
      remove: async (id: number) => { edits(); await slow.get(`close ${id}`); await until(() => !its(id).asks); goes(id); },
    },
    tabGroups: { update: async () => { edits(); } },
    debugger: {
      onEvent, onDetach,
      attach: async ({ tabId }: { tabId: number }) => { looked.push(tabId); await slow.get(`attach ${tabId}`); if (debugged.has(tabId)) throw new Error("Another debugger is already attached"); if (its(tabId).url.startsWith("chrome:")) throw new Error("Cannot access a chrome:// URL"); debugged.add(tabId); },
      detach: async ({ tabId }: { tabId: number }) => { if (!debugged.delete(tabId)) throw new Error("Debugger is not attached"); },
      sendCommand: async ({ tabId }: { tabId: number }, method: string) => {
        if (method === "Target.getTargetInfo") await slow.get(`ask ${tabId}`);
        if (!debugged.has(tabId)) throw new Error("Debugger is not attached");
        const tab = its(tabId), { url, opener: openerId } = tab;
        if (method === "Page.handleJavaScriptDialog") tab.asks = false;
        // what is asked for there is thrown away before it comes
        if (method === "Page.navigate") { goesTo(tabId, "about:blank"); onEvent.comes({ tabId }, "Network.responseReceivedExtraInfo", { resourceIPAddressSpace: "Public" }); }
        return { targetInfo: { targetId: `target ${tabId}`, url, openerId } };
      },
    },
  };
  Object.assign(globalThis, { chrome });
  return {
    tabs, front, debugged, looked, slow, is, stands, goes, goesTo,
    /** Chrome lets go of one: as they have pressed "Cancel" in its bar, or for a moment */
    letsGo: (tabId: number, reason: string): void => { debugged.delete(tabId); onDetach.comes({ tabId }, reason); },
    /** A tab comes into that window, beside the one that is in front there. */
    comes: (id: number, window: number, beside: number, opener?: string): void => { tabs.set(id, { window, group: -1, url: "https://shop.test/window", opener }); onCreated.comes({ id, windowId: window, groupId: -1, active: true, openerTabId: beside }); },
    /** That page says that it opens a window. */
    saysSo: (tabId: number): void => { onEvent.comes({ tabId }, "Page.windowOpen", {}); },
  };
}
/** The window of Ovis's with a page in it, as the gate has them. */
async function open() {
  const chrome = browser(), kept: (readonly Standing[])[] = [], all = new Tabs((tabs) => { kept.push(tabs); }), /** what nobody can ask any more, as the gate hears it */ gone: string[] = [];
  all.cdp.on("Target.detachedFromTarget", ({ targetId }) => { gone.push(targetId as string); });
  await all.opens();
  const makes = async (): Promise<number> => Number(String((await all.cdp.call("Target.createTarget"))["targetId"]).slice("target ".length)), page = await makes(), standing = (): readonly Standing[] => kept.at(-1)!, keeper = standing().find(({ keeps }) => keeps)!.id;
  await until(() => standing().every(({ group }) => group !== undefined));
  chrome.looked.length = 0;
  /** That page opens a window, which is held. */
  const opens = async (id: number, window = 2): Promise<void> => {
    chrome.saysSo(page);
    chrome.comes(id, window, page, `target ${page}`);
    await until(() => standing().some((one) => one.id === id));
  };
  /** What stands there once all is over: Chrome has kept no group of it, and nothing of theirs is debugged. */
  const left = (): number[] => {
    expect([chrome.is.saved, [...chrome.debugged], [...chrome.tabs.values()].filter(({ group }) => group !== -1)]).toEqual([0, [], []]);
    return [...chrome.tabs.keys()].toSorted((one, other) => one - other);
  };
  return { ...chrome, all, makes, opens, gone, /** as they are kept for the next one of these */ standing, known: () => standing().map(({ id }) => id).toSorted((one, other) => one - other), left, keeper, page, closes: (id: number) => all.cdp.call("Target.closeTarget", { targetId: id === keeper ? "keeper" : `target ${id}` }) };
}

test("whoever looks at the window of Ovis sees the first page there, all in one group, and nothing comes before their own", async () => {
  const { front, is, makes, standing, keeper, page, all, left } = await open(), next = await makes();
  await until(() => standing().every(({ group }) => group !== undefined));
  expect([standing(), [...front], is.raised]).toEqual([[{ id: page, group: 5 }, { id: next, group: 5 }, { id: keeper, group: 5, keeps: true }], [[1, 7], [2, page]], 0]);
  await all.ends();
  expect([left(), standing(), all.stands]).toEqual([[7], [], false]);
});

test("a window that a page of Ovis's opens is held, and what is the person's own is not", async () => {
  const { opens, comes, saysSo, looked, debugged, known, left, keeper, page, all } = await open();
  // tabs of theirs come just as a page opens one: in their window, and in that of Ovis, where a link of another program may come, too
  saysSo(page);
  comes(201, 1, 7, "target 7");
  comes(202, 2, page, "target 7");
  await until(() => looked.includes(202) && !debugged.has(202));
  comes(203, 2, page, `target ${page}`);
  await until(() => known().includes(203));
  // a pop-up has a window of its own
  await opens(204, 3);
  // no page says that it opens this one
  comes(205, 2, page, `target ${page}`);
  await until(() => debugged.size === 3);
  expect([looked, known()]).toEqual([[202, 203, 204], [keeper, page, 203, 204]]);
  await all.ends();
  expect(left()).toEqual([7, 201, 202, 205]);
});

test("one that is on its way as the window of Ovis closes is closed with it", async () => {
  const { comes, saysSo, slow, looked, tabs, left, page, all, makes } = await open(), says = Promise.withResolvers<void>();
  slow.set("make", says.promise).set("ask 202", says.promise);
  saysSo(page);
  comes(202, 2, page, `target ${page}`);
  const asked = makes().then(() => "it came", () => "it did not");
  await until(() => looked.includes(202) && tabs.size === 5);
  const ends = all.ends();
  says.resolve();
  expect(await asked).toBe("it did not");
  await ends;
  expect(left()).toEqual([7]);
});

test("one that the person takes out of the group is theirs, also while Chrome is still letting the gate at it", async () => {
  const { opens, slow, stands, tabs, looked, gone, known, left, page, all, makes, letsGo } = await open(), says = Promise.withResolvers<void>(), next = page + 1;
  await opens(202);
  stands(202, -1);
  await until(() => !known().includes(202));
  // a page that an agent has just asked for
  slow.set(`ask ${next}`, says.promise);
  const made = makes().then(() => "it came", () => "it did not");
  await until(() => looked.includes(next) && tabs.get(next)!.group !== -1);
  stands(next, -1);
  // and a window of a page, which Chrome has let go of for a moment
  await opens(203);
  await until(() => tabs.get(203)!.group !== -1);
  slow.set("attach 203", says.promise);
  letsGo(203, "target_closed");
  await until(() => looked.filter((id) => id === 203).length === 2);
  stands(203, -1);
  await until(() => !known().includes(203) && !known().includes(next));
  says.resolve();
  expect(await made).toBe("it did not");
  // one that is only moved, with its group, is Ovis's still
  stands(page, -1);
  stands(page, 5);
  await until(() => gone.length === 2);
  await all.cdp.call("Page.reload", {}, "tab 1");
  expect([gone, known().includes(page)]).toEqual([["target 202", "target 203"], true]);
  await all.ends();
  expect(left()).toEqual([7, next, 202, 203]);
});

test("what they take while it closes stays with them", async () => {
  const { opens, slow, stands, goesTo, tabs, left, keeper, page, all, closes, makes } = await open(), other = await makes(), first = Promise.withResolvers<void>();
  // Chrome has not told of it yet
  await until(() => tabs.get(other)!.group !== -1);
  tabs.get(other)!.group = -1;
  await closes(other);
  await opens(202);
  await until(() => tabs.get(202)!.group !== -1);
  slow.set(`close ${page}`, first.promise);
  const ends = all.ends();
  stands(202, -1);
  goesTo(keeper, "https://news.test/");
  first.resolve();
  await ends;
  expect(left()).toEqual([7, keeper, other, 202]);
});

test("\"Cancel\" in Chrome's bar ends it all: what stands open is theirs, and nothing comes any more", async () => {
  const { letsGo, slow, tabs, debugged, looked, gone, known, left, makes, opens, keeper, page, all } = await open(), says = Promise.withResolvers<void>();
  await opens(202);
  // one is asked for just then, and of another one Chrome has let go for a moment
  slow.set("make", says.promise).set("ask 202", says.promise);
  const made = makes().then(() => "it came", () => "it did not");
  letsGo(202, "target_closed");
  await until(() => looked.length === 2 && tabs.size === 5);
  // it is said of each that is asked something
  for (const id of [...debugged, keeper]) letsGo(id, "canceled_by_user");
  expect(known()).toEqual([]);
  says.resolve();
  expect(await made).toBe("it did not");
  await until(() => tabs.size === 3 && debugged.size === 0);
  expect([left(), gone]).toEqual([[7, page, 202], ["target 202", "keeper", `target ${page}`]]);
  await all.ends();
  expect(left()).toEqual([7, page, 202]);
});

test("\"Cancel\" is that also where Chrome is only just letting the gate at the one page there is", async () => {
  const { letsGo, slow, looked, known, left, tabs, page } = await open();
  slow.set(`ask ${page}`, new Promise(() => { /* it never says it */ }));
  letsGo(page, "target_closed");
  await until(() => looked.includes(page));
  letsGo(page, "canceled_by_user");
  expect(known()).toEqual([]);
  await until(() => tabs.size === 2);
  expect(left()).toEqual([7, page]);
});

test("a page that they take while Chrome has let go of it is not even looked at again", async () => {
  const { letsGo, stands, looked, left, known, page, all } = await open(), turns = async (): Promise<void> => { for (let turn = 0; turn < 30; turn += 1) await Promise.resolve(); };
  jest.useFakeTimers();
  letsGo(page, "target_closed");
  stands(page, -1);
  await turns();
  for (let nth = 0; nth < 4; nth += 1) {
    jest.advanceTimersByTime(300);
    await turns();
  }
  expect([looked, known().includes(page)]).toEqual([[], false]);
  jest.useRealTimers();
  await all.ends();
  expect(left()).toEqual([7, page]);
});

test("a window of a page that they have taken out is theirs, also where Chrome had let go of that page for a moment", async () => {
  const { comes, saysSo, letsGo, slow, stands, looked, debugged, known, left, makes, page, all } = await open(), second = await makes(), says = Promise.withResolvers<void>();
  slow.set(`ask ${page}`, says.promise);
  letsGo(page, "target_closed");
  await until(() => looked.includes(page));
  stands(page, -1);
  await until(() => !known().includes(page));
  says.resolve();
  saysSo(second);
  comes(202, 2, page, `target ${page}`);
  await until(() => looked.includes(202) && !debugged.has(202));
  comes(203, 2, second, `target ${second}`);
  await until(() => known().includes(203));
  expect(known().includes(202)).toBe(false);
  await all.ends();
  expect(left()).toEqual([7, page, 202]);
});

test("a page closes also while Chrome has let go of it, and the gate answers what the last one of the group asks", async () => {
  const { letsGo, stands, goes, tabs, debugged, known, gone, left, makes, closes, keeper, page, all } = await open(), last = await makes();
  letsGo(page, "target_closed");
  await closes(page);
  // they close the empty tab
  goes(keeper);
  expect([known(), gone, all.stands]).toEqual([[last], [`target ${page}`, "keeper"], false]);
  tabs.get(last)!.asks = true;
  const closed = closes(last);
  await until(() => tabs.get(last)!.group === -1);
  // Chrome tells of it as if they had taken it out
  stands(last, -1);
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(debugged.has(last)).toBe(true);
  await all.cdp.call("Page.handleJavaScriptDialog", { accept: true }, "tab 2");
  await closed;
  expect(left()).toEqual([7]);
});

test("the empty tab is theirs once they have gone somewhere in it, or have taken it out", async () => {
  for (const does of ["goes", "goes to a page of Chrome's", "takes it out"]) for (const ends of ["the window is over", "the gate closes it", "they cancel"]) {
    const { goesTo, stands, letsGo, tabs, left, keeper, page, known, all, closes } = await open();
    if (does !== "takes it out") goesTo(keeper, does === "goes" ? "https://news.test/" : "chrome://settings/");
    else {
      stands(keeper, -1);
      await until(() => !known().includes(keeper));
    }
    if (ends === "the gate closes it") for (const id of [page, keeper]) await closes(id);
    if (ends === "they cancel") letsGo(page, "canceled_by_user");
    await until(() => ends !== "they cancel" || tabs.get(keeper)!.group === -1);
    await all.ends();
    expect([does, ends, left(), known()]).toEqual([does, ends, ends === "they cancel" ? [7, keeper, page] : [7, keeper], []]);
  }
});

test("the empty tab is asked nothing as it closes, but where something of theirs has come into it", async () => {
  const { all, looked, left, keeper } = await open();
  // from where a site answers is asked in it
  expect(await all.answers("https://shop.test")).toBe("public");
  expect(looked).toEqual([keeper]);
  await all.ends();
  expect([looked, left()]).toEqual([[keeper], [7]]);
  const next = await open();
  next.goesTo(next.keeper, "about:blank");
  await next.all.ends();
  expect([next.looked, next.left()]).toEqual([[next.keeper], [7]]);
});

test("while somebody drags a tab Chrome edits none: what is wanted then is done once they have let go of it", async () => {
  const { is, tabs, left, keeper, page, all, makes, closes } = await open(), later = async <T>(asks: () => Promise<T>): Promise<T> => {
    is.dragged = true;
    is.refused = 0;
    const done = asks();
    await until(() => is.refused > 0);
    is.dragged = false;
    return done;
  };
  const next = await later(makes);
  await until(() => tabs.get(next)!.group !== -1);
  await later(() => closes(page));
  expect([...tabs.keys()]).toEqual([7, keeper, next]);
  await later(() => all.ends());
  expect(left()).toEqual([7]);
});

test("a page that asks whether it is to be left asks nobody once no gate is there to answer it", async () => {
  for (const ends of ["the window is over", "the next one clears it"]) {
    const { tabs, debugged, left, standing, page, opens, all } = await open();
    await opens(202);
    await until(() => tabs.get(202)!.group !== -1);
    for (const id of [page, 202]) tabs.get(id)!.asks = true;
    if (ends === "the window is over") await all.ends();
    else await clears(standing());
    debugged.clear();
    expect([ends, left()]).toEqual([ends, [7]]);
  }
});

test("of what an earlier one has left that is closed which is Ovis's still", async () => {
  for (const theirs of ["nothing", "a page", "the empty tab"]) {
    const { tabs, stands, goesTo, left, standing, page, keeper, opens, debugged } = await open();
    // a pop-up has a window without a bar of tabs, and stands in no group
    await opens(203, 3);
    await until(() => tabs.get(203)!.group !== -1);
    const kept = [...standing().map((one) => one.id === 203 ? { id: 203 } : one), { id: 999, group: 5 }];
    stands(203, -1);
    goesTo(page, "https://shop.test/");
    // nobody was there to hear of it
    if (theirs === "a page") tabs.get(page)!.group = -1;
    if (theirs === "the empty tab") tabs.get(keeper)!.url = "https://news.test/";
    // Chrome has let go of all with the one of before
    debugged.clear();
    await clears(kept);
    expect([theirs, left()]).toEqual([theirs, theirs === "nothing" ? [7] : [7, theirs === "a page" ? page : keeper]]);
  }
});
