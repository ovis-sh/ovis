/**
 * Chrome's tabs as the gate (packages/browser/gate.ts) has them: as a browser that speaks the DevTools Protocol, in which nothing stands
 * but what is Ovis's own. That is a window with an empty tab that keeps it, the tabs that are made there, and whatever these open. Of no
 * other tab anything is asked here, or told.
 */
import { aside, Cdp, inTime, type Message, onceDropped } from "../../packages/browser/cdp.ts";
import { isScript } from "../../packages/browser/page-scripts.ts";

type Params = Record<string, unknown>;
/** A tab that the gate may ask. */
interface Held { readonly id: number; readonly targetId: string; /** as it is called until Chrome lets go of it */ readonly name: string }

/** The empty tab, as the gate knows it: it needs no debugger, which Chrome says in a bar for as long as there is one. */
const KEEPER = "keeper";
/**
 * Where a frame asks for a program of that computer Chrome lets go of a tab that is there still, and where a frame of another
 * extension comes into it, for as long as that is there. It is tried so often after that, for as long as the gate waits for it, and
 * that not twice in the other.
 */
const AGAIN_MS = [150, 150, 300, 300], NOT_TWICE_MS = 3_000;
/** Where a page says that it opens a window, that comes so soon if it comes at all. Chrome may have kept it from that. */
const OPENS_MS = 2_000;
/** The site has so long to say where it answers from, and that is good for as long. Of what Chrome tells of it a part may come a moment after the other. */
const ANSWERS_MS = 4_000, TELLS_MS = 500;
/** One that an earlier worker has left, and that does not close, keeps the next one so long from what else it is there for. */
const CLOSES_MS = 5_000;

/** Chrome gives an error of the protocol as JSON, in the words of its own. */
function errorOf(error: unknown): NonNullable<Message["error"]> {
  const words = error instanceof Error ? error.message : String(error);
  try {
    const { code, message } = JSON.parse(words) as { code?: number; message?: unknown };
    if (typeof message === "string") return { ...code !== undefined && { code }, message };
  } catch { /* it is no JSON */ }
  return { message: words };
}
/** A script goes to Chrome as its text. */
const written = (params: Params): Params => Object.fromEntries(Object.entries(params).map(([name, value]) => [name, isScript(value) ? String(value) : value]));

/** A tab of Ovis's, as it is kept for the next one of these: the group that it stands in, if it stands in one. Out of that it is the person's. */
export interface Standing { readonly id: number; readonly group?: number | undefined; /** it keeps the window, and is no page of anybody's */ readonly keeps?: true | undefined }
const ungroups = (id: number): Promise<void> => onceDropped(() => chrome.tabs.ungroup(id)).catch(() => undefined);
/**
 * Closes a tab that nobody drives any more. Its page may ask whether it is to be left, which comes in front of whatever the person does,
 * and Chrome closes nothing until they have answered. A tab that is out of memory has no page that asks.
 */
async function drops(id: number): Promise<void> {
  const { tabs } = chrome, { id: now = id } = await onceDropped(() => tabs.discard(id)).catch(() => undefined) ?? {};
  await onceDropped(() => tabs.remove(now));
}
/** Whether nobody has gone anywhere in the empty tab. Of a page of Chrome's own, or of another extension's, nothing is told here. */
async function isEmpty(tabId: number): Promise<boolean> {
  const { debugger: asks } = chrome;
  // an earlier worker may have it still
  await asks.attach({ tabId }, "1.3").catch(() => undefined);
  const { targetInfo } = await asks.sendCommand({ tabId }, "Target.getTargetInfo").catch(() => undefined) as { targetInfo: { url: string } } | undefined ?? {};
  await asks.detach({ tabId }).catch(() => undefined);
  return targetInfo?.url === "about:blank";
}
/** Closes the tabs that an earlier one of these has left: Chrome had ended this extension's worker, and nobody drives them any more. */
export async function clears(left: readonly Standing[]): Promise<void> {
  for (const { id, group, keeps } of left) {
    const now = await chrome.tabs.get(id).catch(() => undefined);
    // nobody has heard of it here as the person has taken it out of the group, or has gone somewhere in the empty one
    if (!now || (group !== undefined && now.groupId !== group)) continue;
    const isTheirs = keeps && !await isEmpty(id);
    // Chrome would keep their group, for whoever wants it back
    await inTime(ungroups(id).then(() => isTheirs ? undefined : drops(id)), CLOSES_MS).catch(() => undefined);
  }
}

export class Tabs {
  /** what the gate asks, and hears of */
  readonly cdp: Cdp = new Cdp((message) => {
    void this.does(message).then((result) => ({ result }), (error: unknown) => ({ error: errorOf(error) })).then((reply) => { aside(() => { this.cdp.takes({ ...message.id !== undefined && { id: message.id }, ...reply }); }); });
  });
  private window = -1;
  private keeper: number | undefined;
  private group: number | undefined;
  private readonly held = new Map<number, Held>();
  /** the frames of other sites in those, by the names that Chrome gives them */
  private readonly frames = new Map<string, Held>();
  /** all that were made here or opened by one of them, and that nobody has taken away */
  private readonly mine = new Set<number>();
  /** those that the person has taken out of the group: nothing here holds them any more, nor closes them */
  private readonly theirs = new Set<number>();
  /** those that stand in the group */
  private readonly grouped = new Set<number>();
  /** the target of each, also while Chrome has let go of it for a moment */
  private readonly targets = new Map<number, string>();
  /** something else than what is asked there (`looks`) has come into the empty tab */
  private wentSomewhere = false;
  private isAsked = false;
  /** so many times they have ended all of it at once */
  private cancels = 0;
  /** the targets of those, also once they are closed, and when each has said that it opens a window which is not there yet */
  private readonly ours = new Set<string>();
  private readonly opening: number[] = [];
  private serial = 0;
  private readonly again = new Map<number, number>();
  /** it is over: whatever comes still, closes */
  private over = false;
  private readonly holding = new Set<Promise<Held>>();
  /** the groups are changed one after the other */
  private changing: Promise<unknown> = Promise.resolve();

  /** `has`: told which tabs are Ovis's by now, so that the next one closes them where this one could not. */
  constructor(private readonly has: (tabs: readonly Standing[]) => void) {}

  /** The window is there. */
  get stands(): boolean { return this.keeper !== undefined; }

  /** Opens the window, behind what they look at. */
  async opens(): Promise<void> {
    const { tabs, windows } = chrome, made = await windows.create({ url: "about:blank", focused: false }), id = made?.tabs?.[0]?.id;
    if (made?.id === undefined || id === undefined) throw new Error("Chrome opens no window");
    this.window = made.id;
    this.keeper = id;
    this.tells();
    tabs.onCreated.addListener(this.comes);
    tabs.onRemoved.addListener(this.goes);
    tabs.onUpdated.addListener(this.moves);
    chrome.debugger.onEvent.addListener(this.hears);
    chrome.debugger.onDetach.addListener(this.loses);
    await this.groups(id);
  }
  /** It is over: what is left of it closes, and nothing more is heard of any tab. */
  async ends(): Promise<void> {
    const { tabs } = chrome;
    this.over = true;
    tabs.onCreated.removeListener(this.comes);
    tabs.onRemoved.removeListener(this.goes);
    chrome.debugger.onEvent.removeListener(this.hears);
    chrome.debugger.onDetach.removeListener(this.loses);
    // a window that a page has just opened may be on its way here
    await Promise.allSettled(this.holding);
    // nobody hears any more what their pages ask
    this.held.clear();
    // what the person takes out of the group is theirs until the last moment
    for (const id of [...this.mine]) if (this.mine.has(id)) await this.closes(id).catch(() => undefined);
    const { keeper } = this;
    if (keeper !== undefined) await this.empties(keeper).catch(() => undefined);
    tabs.onUpdated.removeListener(this.moves);
    this.mine.clear();
    this.keeper = undefined;
    this.tells();
  }
  /** Closes the empty tab, where it is that still: whoever has gone somewhere in it has it for their own. */
  private async empties(tabId: number): Promise<void> {
    await this.asking;
    // it is asked only where something has come there: Chrome shows a bar for that, which they may just have closed
    if (!this.wentSomewhere || await isEmpty(tabId)) return this.closes(tabId);
    await ungroups(tabId);
    this.grouped.delete(tabId);
    if (tabId === this.keeper) this.leaves();
    this.tells();
  }
  private tells(): void {
    const { keeper, group, grouped } = this, standing = (id: number): Standing => ({ id, ...grouped.has(id) && { group } });
    this.has([...[...this.mine].map(standing), ...keeper === undefined ? [] : [{ ...standing(keeper), keeps: true as const }]]);
  }

  private async does({ method = "", params = {}, sessionId }: Message): Promise<Params> {
    if (sessionId !== undefined) {
      const own = [...this.held.values()].find(({ name }) => name === sessionId), held = own ?? this.frames.get(sessionId);
      if (!held) throw new Error("No tab found with that name");
      return await chrome.debugger.sendCommand({ tabId: held.id, ...!own && { sessionId } }, method, written(params)) ?? {};
    }
    switch (method) {
      case "Target.setAutoAttach":
        if (this.keeper !== undefined) this.cdp.takes({ method: "Target.attachedToTarget", params: { sessionId: KEEPER, targetInfo: { targetId: KEEPER, type: "page", url: "about:blank" } } });
        return {};
      case "Target.createTarget": return { targetId: (await this.makes()).targetId };
      case "Target.closeTarget": {
        const { targetId } = params, { keeper } = this, id = [...this.targets].find(([, its]) => its === targetId)?.[0];
        if (targetId === KEEPER && keeper !== undefined) await this.empties(keeper);
        if (id !== undefined) await this.closes(id);
        return {};
      }
      default: throw new Error(`${method} is asked of no tab`);
    }
  }

  private async makes(): Promise<Held> {
    const { cancels } = this, { id } = await onceDropped(() => chrome.tabs.create({ windowId: this.window, url: "about:blank", active: false }));
    if (id === undefined) throw new Error("Chrome opens no tab");
    // they have ended all of it meanwhile
    if (cancels !== this.cancels || this.over) {
      await chrome.tabs.remove(id).catch(() => undefined);
      throw new Error("the window of Ovis is closed");
    }
    this.adds(id);
    aside(() => this.shows(id));
    try { return await this.holds(id); } catch (error) {
      if (!this.theirs.has(id)) await chrome.tabs.remove(id).catch(() => undefined);
      throw error;
    }
  }
  /** Whoever looks at that window sees what is done there, unless they have another page of it in front. One that is made in front would bring its window there, too, before what they work in. */
  private shows(id: number): Promise<void> {
    const { tabs } = chrome;
    return onceDropped(async () => { if (this.keeper !== undefined && (await tabs.get(this.keeper)).active) await tabs.update(id, { active: true }); });
  }
  private adds(id: number): void {
    this.mine.add(id);
    this.tells();
    aside(() => this.groups(id));
  }
  /** Has Chrome let the gate at that tab, which hears of it with that. */
  private holds(tabId: number): Promise<Held> {
    const holds = this.takes(tabId).finally(() => { this.holding.delete(holds); });
    this.holding.add(holds);
    return holds;
  }
  private async takes(tabId: number): Promise<Held> {
    await chrome.debugger.attach({ tabId }, "1.3");
    const { targetInfo } = await chrome.debugger.sendCommand({ tabId }, "Target.getTargetInfo") as { targetInfo: { targetId: string; openerId?: string } };
    if (!this.mine.has(tabId)) {
      if (this.theirs.has(tabId) || !this.ours.has(targetInfo.openerId ?? "")) {
        await chrome.debugger.detach({ tabId }).catch(() => undefined);
        throw new Error("that tab is no window of a page of Ovis's");
      }
      this.adds(tabId);
    }
    if (this.over) throw new Error("the window of Ovis is closed");
    const held: Held = { id: tabId, targetId: targetInfo.targetId, name: `tab ${this.serial += 1}` };
    this.held.set(tabId, held);
    this.targets.set(tabId, held.targetId);
    this.ours.add(held.targetId);
    this.cdp.takes({ method: "Target.attachedToTarget", params: { sessionId: held.name, targetInfo, waitingForDebugger: false } });
    return held;
  }
  /** Closes one. The last of a group leaves that first: Chrome keeps a group whose last tab closes, in the bar of their bookmarks and on whatever else they sync with. */
  private async closes(id: number): Promise<void> {
    const { tabs } = chrome, { group } = this;
    // they may have taken it out of the group a moment ago
    if (this.grouped.has(id) && (await tabs.get(id)).groupId !== group) return this.frees(id);
    if (group !== undefined && (await tabs.query({ groupId: group }).catch(() => [])).every((one) => one.id === id)) {
      // it is not theirs by that
      this.grouped.delete(id);
      await ungroups(id);
    }
    // what a page asks that the gate has open, the gate answers
    await (this.mine.has(id) && !this.held.has(id) ? drops(id) : onceDropped(() => tabs.remove(id)));
  }
  /** All of them stand in a group, so that whoever looks there sees whose they are. A window without tabs in a bar has none. */
  private groups(id: number): Promise<unknown> {
    const { tabs, tabGroups } = chrome;
    return this.changing = this.changing.then(async () => {
      const { group: before } = this, group = this.group = await onceDropped(() => tabs.group({ tabIds: [id], ...before === undefined ? { createProperties: { windowId: this.window } } : { groupId: before } }));
      this.grouped.add(id);
      this.tells();
      if (before === undefined) await onceDropped(() => tabGroups.update(group, { title: "Ovis", color: "blue" }));
    }).catch(() => undefined);
  }

  /**
   * What a page opens is of the one who has that page. The tab does not say whose it is: the one that Chrome calls its opener is that
   * which was in front in the window, also where the person has pressed a link in another program, and it came here. Of the page itself
   * Chrome says right before that it opens one, and of the tab, once it is held, which page has.
   */
  private readonly comes = ({ id, windowId, openerTabId }: chrome.tabs.Tab): void => {
    const { opening } = this;
    // one that has come from another window of theirs is not even looked at
    if (windowId !== this.window && openerTabId !== this.keeper && !this.mine.has(openerTabId ?? -1)) return;
    while (opening.length > 0 && Date.now() - opening[0]! > OPENS_MS) opening.shift();
    // those that are made here have none in front of them
    if (id !== undefined && openerTabId !== undefined && opening.length > 0) void this.holds(id).then(() => { opening.shift(); }, () => undefined);
  };
  private readonly goes = (id: number): void => {
    for (const all of [this.mine, this.theirs, this.grouped, this.targets]) all.delete(id);
    if (id === this.keeper) this.leaves();
    else this.lets(id);
    this.tells();
  };
  /** The empty tab is gone. */
  private leaves(): void {
    this.keeper = undefined;
    this.cdp.takes({ method: "Target.detachedFromTarget", params: { sessionId: KEEPER, targetId: KEEPER } });
  }
  /** Nobody can ask that tab any more. */
  private lets(id: number): void {
    const held = this.held.get(id);
    if (!held) return;
    this.held.delete(id);
    for (const [name, one] of this.frames) if (one === held) this.frames.delete(name);
    this.cdp.takes({ method: "Target.detachedFromTarget", params: { sessionId: held.name, targetId: held.targetId } });
  }

  private readonly hears = ({ tabId = -1, sessionId }: chrome.debugger.DebuggerSession, method: string, params: Params = {}): void => {
    const held = this.held.get(tabId), frame = params["sessionId"] as string;
    if (tabId === this.keeper) this.said(method, params);
    if (!held) return;
    if (method === "Page.windowOpen") this.opening.push(Date.now());
    if (method === "Target.attachedToTarget") this.frames.set(frame, held);
    this.cdp.takes({ method, params, sessionId: sessionId ?? held.name });
    if (method === "Target.detachedFromTarget") this.frames.delete(frame);
  };
  private readonly loses = ({ tabId: id = -1 }: chrome.debugger.Debuggee, reason: string): void => {
    if (reason === "canceled_by_user") return this.canceled();
    if (!this.held.has(id)) return;
    this.lets(id);
    if (Date.now() - (this.again.get(id) ?? 0) < NOT_TWICE_MS) return;
    this.again.set(id, Date.now());
    aside(async () => {
      for (const ms of AGAIN_MS) {
        await new Promise((goes) => { setTimeout(goes, ms); });
        if (!this.mine.has(id) || await this.holds(id).then(() => true, () => false)) return;
      }
    });
  };
  /** They have pressed "Cancel" in Chrome's own bar, which ends all of it: what stands open is theirs from now on, but for the empty tab. Chrome says so of each tab that is asked something. */
  private canceled(): void {
    // each goes beside the group, so that they stand as they stood
    const { keeper, held, mine } = this, theirs = [...mine].reverse();
    if (keeper === undefined && theirs.length === 0) return;
    this.cancels += 1;
    for (const all of [mine, this.ours, this.targets]) all.clear();
    this.leaves();
    for (const id of [...held.keys()]) this.lets(id);
    this.tells();
    this.changing = this.changing.then(async () => {
      for (const id of theirs) {
        this.grouped.delete(id);
        await ungroups(id);
      }
      if (keeper !== undefined) await this.empties(keeper);
    }).catch(() => undefined);
  }
  /** They have taken a tab out of the group: it is theirs from now on. */
  private readonly moves = (id: number, { groupId, status }: { readonly groupId?: number; readonly status?: string }): void => {
    if (id === this.keeper && status === "loading" && !this.isAsked) this.wentSomewhere = true;
    if (groupId === undefined || !this.grouped.has(id) || !(this.mine.has(id) || id === this.keeper)) return;
    aside(async () => {
      // Chrome takes each tab of a group that moves to another window out of it, and puts it back there
      await this.changing;
      const now = await chrome.tabs.get(id).catch(() => undefined);
      if (now && now.groupId !== this.group) await this.frees(id);
    });
  };
  /** That one is theirs from now on, and nothing of it is Ovis's any more. */
  private async frees(id: number): Promise<void> {
    if (!this.mine.delete(id) && id !== this.keeper) return;
    this.theirs.add(id);
    this.grouped.delete(id);
    // nor is what it opens
    this.ours.delete(this.targets.get(id) ?? "");
    this.targets.delete(id);
    if (id === this.keeper) this.leaves();
    this.tells();
    // also one that is only on its way here: it finds that it is theirs
    await chrome.debugger.detach({ tabId: id }).catch(() => undefined);
    this.lets(id);
  }

  /** the sites that were asked where they answer from, and what is heard of the one that is asked now */
  private readonly asked = new Map<string, { readonly at: number; readonly from: Promise<"public" | "near" | undefined> }>();
  private asking: Promise<unknown> = Promise.resolve();
  private said: (method: string, params: Params) => void = () => { /* nothing is asked */ };
  /**
   * From where a site answers by now, as Chrome alone knows: it is asked for its icon, as Chrome does itself for each, in the empty tab.
   * What comes is thrown away before that tab has any of it.
   */
  answers(origin: string): Promise<"public" | "near" | undefined> {
    const before = this.asked.get(origin);
    if (before && Date.now() - before.at < ANSWERS_MS) return before.from;
    const from = this.asking.then(() => inTime(this.looks(origin), ANSWERS_MS)).catch(() => undefined);
    this.asking = from;
    this.asked.set(origin, { at: Date.now(), from });
    return from;
  }
  private async looks(origin: string): Promise<"public" | "near" | undefined> {
    const { keeper: tabId } = this;
    if (tabId === undefined) return undefined;
    const asks = (method: string, params: Params = {}): Promise<Params | undefined> => chrome.debugger.sendCommand({ tabId }, method, params);
    const said = Promise.withResolvers<"public" | "near">();
    let isOnItsWay = false;
    this.said = (method, { requestId, resourceIPAddressSpace: from }) => {
      if (method === "Network.responseReceivedExtraInfo") said.resolve(from === "Public" ? "public" : "near");
      if (method !== "Fetch.requestPaused") return;
      // the first time it is held it has not gone out yet
      void asks(isOnItsWay ? "Fetch.failRequest" : "Fetch.continueRequest", { requestId, ...isOnItsWay && { errorReason: "Aborted" } }).catch(() => undefined);
      isOnItsWay = true;
    };
    await chrome.debugger.attach({ tabId }, "1.3");
    this.isAsked = true;
    try {
      await Promise.all([asks("Network.enable"), asks("Fetch.enable", { patterns: ["Request", "Response"].map((requestStage) => ({ urlPattern: "*", requestStage })) })]);
      // until that has failed: what is held would come into the tab as soon as nobody holds it
      await asks("Page.navigate", { url: `${origin}/favicon.ico` });
      return await inTime(said.promise, TELLS_MS);
    } finally {
      this.said = () => { /* nothing is asked */ };
      // nor has the person gone somewhere in it in that time
      this.wentSomewhere ||= ((await asks("Target.getTargetInfo").catch(() => undefined))?.["targetInfo"] as { url?: string } | undefined)?.url !== "about:blank";
      this.isAsked = false;
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
    }
  }
}
