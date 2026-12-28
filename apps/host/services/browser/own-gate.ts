/**
 * The gate to the person's own Chrome. Microsoft's extension gives Ovis a connection that reaches far more than an agent may have:
 * the cookies of every site, any script in any tab of Ovis's group, the clipboard of that computer. So nothing has that connection
 * but this gate. What drives a page (controlled-page.ts) asks here as it asks a Chrome of Ovis's own, and only what is known here
 * word by word goes on. All else is refused by its name, and Chrome never hears of it.
 *
 * Whoever asks here has their own tabs alone: those that were made for them, and the windows that these open. Whatever else stands
 * in the group is somebody's own: nobody is told of it, and it stays as it is. Each document of those tabs, and of the frames in
 * them, waits until it is known that an agent may go there (own-sites.ts).
 */
import * as z from "zod/mini";
import { aside, type Cdp, type CdpEvent, type CdpReply, inTime, type Message } from "./chrome-cdp.ts";
import { LET_GO, LET_GO_BEFORE, MOVES, type Out } from "./own-extension.ts";
import { KEPT, type Sites } from "./own-sites.ts";
import { isScript, WORLD } from "./page-scripts.ts";

type Params = Record<string, unknown>;

const text = z.string(), short = z.string().check(z.maxLength(200)), number = z.number(), whole = z.int(), flag = z.boolean(), yes = z.literal(true), script = z.custom(isScript), ours = z.literal(WORLD), nothing = z.strictObject({});

const CTRL = 2, COMMAND = 4, SHIFT = 8;
/**
 * Whether a key would have Chrome itself read the clipboard of that computer into the page, or put there what is marked in it. It
 * does, also in a tab that nobody sees, and so does the middle button of the mouse. By each of the names that a key has: which of
 * them Chrome goes by is its own to say.
 */
function ofClipboard({ modifiers = 0, key = "", code = "", windowsVirtualKeyCode: number }: { modifiers?: number | undefined; key?: string | undefined; code?: string | undefined; windowsVirtualKeyCode?: number | undefined }): boolean {
  const is = (names: RegExp, numbers: readonly number[]): boolean => names.test(key) || names.test(code) || numbers.includes(number ?? -1);
  return is(/^(?:Copy|Cut|Paste)$/, []) || ((modifiers & (CTRL | COMMAND)) !== 0 && is(/^(?:(?:Key)?[CVX]|Insert|Numpad0)$/i, [67, 86, 88, 45])) || ((modifiers & SHIFT) !== 0 && is(/^(?:Insert|Delete|Numpad0|NumpadDecimal)$/, [45, 46]));
}
const held = z.optional(z.int().check(z.gte(0), z.lte(15)));

/** What a page may be asked, or a frame in it. */
const PAGE = new Map(Object.entries({
  "DOM.describeNode": z.strictObject({ objectId: short }),
  "DOM.resolveNode": z.strictObject({ backendNodeId: whole, executionContextId: whole }),
  "Emulation.setDeviceMetricsOverride": z.strictObject({ width: whole, height: whole, deviceScaleFactor: number, mobile: z.literal(false), scale: z.optional(number), dontSetVisibleSize: z.optional(yes) }),
  "Emulation.setFocusEmulationEnabled": z.strictObject({ enabled: yes }),
  "Emulation.setVisibleSize": z.strictObject({ width: whole, height: whole }),
  "Input.dispatchKeyEvent": z.strictObject({
    type: z.enum(["keyDown", "rawKeyDown", "keyUp"]), key: short, code: z.optional(short), modifiers: held, windowsVirtualKeyCode: z.optional(whole), isKeypad: z.optional(flag), autoRepeat: z.optional(yes), text: z.optional(short), unmodifiedText: z.optional(short),
    // what a Mac does with a key where somebody writes: none of those that paste, copy or cut
    commands: z.optional(z.array(z.string().check(z.regex(/^(?:move[A-Za-z]+|delete[A-Za-z]+|selectAll|undo|redo)$/)))),
  }).check(z.refine((key) => !ofClipboard(key))),
  "Input.dispatchMouseEvent": z.strictObject({
    type: z.enum(["mousePressed", "mouseReleased", "mouseMoved", "mouseWheel"]), x: number, y: number, modifiers: held, clickCount: z.optional(whole), deltaX: z.optional(number), deltaY: z.optional(number),
    button: z.optional(z.enum(["none", "left", "right", "back", "forward"])), buttons: z.optional(z.int().check(z.gte(0), z.lte(31), z.refine((down) => (down & 4) === 0))),
  }),
  "Input.imeSetComposition": z.strictObject({ text, selectionStart: whole, selectionEnd: whole }),
  "Input.insertText": z.strictObject({ text }),
  "Page.addScriptToEvaluateOnNewDocument": z.strictObject({ source: script, worldName: ours, runImmediately: yes }),
  "Page.bringToFront": nothing,
  "Page.captureScreenshot": z.strictObject({ format: z.enum(["jpeg", "png"]), quality: z.optional(whole), clip: z.optional(z.strictObject({ x: number, y: number, width: number, height: number, scale: number })) }),
  "Page.createIsolatedWorld": z.strictObject({ frameId: short, worldName: ours }),
  "Page.enable": nothing,
  "Page.getLayoutMetrics": nothing,
  "Page.getNavigationHistory": nothing,
  "Page.handleJavaScriptDialog": z.strictObject({ accept: flag, promptText: z.optional(text) }),
  "Page.navigate": z.strictObject({ url: z.string().check(z.regex(/^https?:/i)) }),
  "Page.navigateToHistoryEntry": z.strictObject({ entryId: whole }),
  "Page.reload": nothing,
  "Page.screencastFrameAck": z.strictObject({ sessionId: whole }),
  "Page.setInterceptFileChooserDialog": z.strictObject({ enabled: yes }),
  "Page.setLifecycleEventsEnabled": z.strictObject({ enabled: yes }),
  "Page.startScreencast": z.strictObject({ format: z.literal("jpeg"), quality: whole }),
  "Page.stopLoading": nothing,
  "Runtime.callFunctionOn": z.strictObject({ objectId: short, functionDeclaration: script, returnByValue: z.optional(flag) }),
  "Runtime.evaluate": z.strictObject({ expression: script, contextId: z.optional(whole), returnByValue: z.optional(flag), awaitPromise: z.optional(flag), userGesture: z.optional(flag) }),
  "Runtime.runIfWaitingForDebugger": nothing,
  "Runtime.terminateExecution": nothing,
  // which frames there are is heard here, and told to whoever asks for it
  "Target.setAutoAttach": z.strictObject({ autoAttach: yes, waitForDebuggerOnStart: z.literal(false), flatten: yes, filter: z.tuple([z.strictObject({ type: z.literal("iframe") })]) }),
}));
/** What may be asked of Chrome itself: a tab of one's own, and after that one alone. */
const BROWSER = new Map(Object.entries({
  "Target.createTarget": z.strictObject({ url: z.literal("about:blank") }),
  "Target.closeTarget": z.strictObject({ targetId: short }),
  "Target.getTargetInfo": z.strictObject({ targetId: short }),
}));
/** What is told of a page, beside the windows and the frames of it. */
const TOLD = /^Page\.(?:download(?:WillBegin|Progress)|fileChooserOpened|frame(?:Detached|Navigated|RequestedNavigation|StartedLoading|StoppedLoading)|javascriptDialog(?:Closed|Opening)|lifecycleEvent|loadEventFired|navigatedWithinDocument|screencastFrame)$/;
/** What a tab has to be asked anew once Chrome has let go of it for a moment. */
const STAYS = /^(?:Emulation\.set|Page\.(?:add|enable|set|startScreencast))/;

/** So many tabs are open at a time, windows among them, and so many addresses are remembered of each. */
const MOST_TABS = 24, MOST_PASSED = 100;
/** So long a tab may be gone: where a frame of another extension comes into a page, or one asks for a program of that computer, Chrome lets go of it, and Microsoft's extension has it again after 150 ms. */
const AGAIN_MS = 1_000;
/** So long its last tab has to go by the way out (Door.out). */
const OUT_MS = 2_000;

/** What of theirs stands in that Chrome, by its targets. It outlives the gate, and this server too. */
export interface Standing {
  /** the number of their group (Door.address) */
  group?: number | undefined;
  /** the empty tab that keeps their window */
  keeper?: string | undefined;
  /** the tabs that were made there, and whether one stands open for all that is known: Chrome was asked to close the others */
  readonly made: Map<string, boolean>;
  /** told as one has come or gone */
  changed(): void;
}

/** What Chrome has a session for: a tab, or a frame of another site in one. */
interface Session {
  /** as it is called on this side of the gate, and as Chrome calls it by now */
  readonly name: string;
  real: string;
  readonly targetId: string;
  readonly tab: Tab;
  readonly under: Session | undefined;
  /** its documents wait for a yes */
  held: boolean;
  /** whoever drives the pages has heard of it */
  told: boolean;
  /** they want to hear of the frames in it, too */
  wants: boolean;
}
interface Tab extends Session {
  /** the page that has opened it */
  readonly opener: string | undefined;
  /** so often it has come or gone: what was begun before that says nothing of what stands there now */
  visit: number;
  /** what it was asked that stays */
  readonly kept: Map<string, Params>;
  /** the addresses of its last documents that had a yes, frames among them */
  readonly passed: Set<string>;
  /** It has just come, or Chrome has let go of it: it is not known what stands in it. */
  away: boolean;
  /** so many of its documents came with nobody asked, as a site's own worker gives them, and it is not known yet whether they may */
  doubts: number;
  /** until all of that is known nobody hears what comes of it, and what it is asked waits */
  readonly unheard: Message[];
  readonly unasked: Message[];
  /** Chrome has let go of it, and may have it again until then */
  late?: ReturnType<typeof setTimeout> | undefined;
  /** it was there again, and its document has not said since that it is there in whole */
  anew?: boolean;
  /** it is on its way out, whatever it asks */
  closing?: true;
}

const waits = ({ away, doubts }: Tab): boolean => away || doubts > 0;
/** An answer of a page that nobody is to hear any more. An empty one says nothing of it. */
const untold = ({ id, result = {} }: Message): Message => ({ ...id !== undefined && { id }, ...Object.keys(result).length === 0 ? { result } : { error: { code: -32_000, message: "Detached while handling command." } } });

export class Gate {
  private readonly tabs = new Map<string, Tab>();
  /** by its name on this side, and by Chrome's */
  private readonly names = new Map<string, Session>();
  private readonly reals = new Map<string, Session>();
  /** What else stands in the group, by its target: the keeper, and whatever somebody has put there. */
  private readonly others = new Map<string, { readonly real: string; readonly url: string }>();
  /** when the keeper was gone */
  private left = -Infinity;
  private making = 0;
  private chrome: Cdp;
  private out: (() => Out) | undefined;
  private filling: Promise<void> | undefined;
  /** there is no connection just now */
  private off = false;

  constructor(
    /** the extension's connection */
    chrome: Cdp,
    private readonly sites: Sites,
    /** has a message go to whoever drives the pages */
    private readonly says: (message: Message) => void,
    /** told once no page is left, and as the window goes without one. `byPerson`: whoever sits there has ended it all */
    private readonly empties: (byPerson: boolean) => void,
    /** whatever an earlier one had left behind is closed, but the keeper */
    private readonly standing: Standing,
  ) { this.chrome = chrome; }

  /**
   * Over once it is known what stands in the group. The extension has come in an empty tab of a window of its own, which keeps that
   * from now on. With `resume` it was to take up what stood there, and that tab is gone: its pages go on that are there still. False
   * where nothing of it is, and then whatever it has waits on. `out`: by which the last tab goes, where they stand in a group.
   */
  async begins(chrome = this.chrome, resume = false, out?: () => Out): Promise<boolean> {
    const { standing } = this;
    this.chrome = chrome;
    this.out = out;
    this.others.clear();
    chrome.tap((event) => { if (chrome === this.chrome) this.hears(event); });
    await chrome.call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    const goesOn = this.keeps() || [...this.tabs.values()].some((tab) => !this.isGone(tab));
    if (!goesOn) {
      const [[only, { url }] = ["", { url: "" }]] = this.others, first = this.others.size === 1 && url === "about:blank" ? only : undefined;
      if (resume) {
        if (first !== undefined) await this.last(first).catch(() => undefined);
        return false;
      }
      standing.keeper = first;
    } else if (!this.keeps()) standing.keeper = undefined;
    for (const tab of [...this.tabs.values()]) if (this.isGone(tab)) this.ends(tab);
    for (const targetId of [...standing.made.keys()]) if (!this.tabs.has(targetId)) standing.made.delete(targetId);
    this.off = false;
    standing.changed();
    return true;
  }
  /** Its own window is there. */
  private keeps(): boolean { return this.others.has(this.standing.keeper ?? ""); }
  /** Closes a tab there. Chrome does that to none while somebody moves one: then it is asked again, for a minute at most. */
  private async drops(targetId: string): Promise<void> {
    for (const deadline = Date.now() + 60 * AGAIN_MS; ;) {
      const error = await this.chrome.call("Target.closeTarget", { targetId }).then(() => undefined, (error: Error) => error);
      if (!error) return;
      if (Date.now() > deadline || !MOVES.test(error.message)) throw error;
      await Bun.sleep(AGAIN_MS);
    }
  }
  /** Closes the last tab of all. */
  private async last(targetId: string): Promise<void> {
    const { chrome, others } = this, real = others.get(targetId)?.real, out = real === undefined ? undefined : this.out?.();
    if (out) {
      void chrome.call("Page.navigate", { url: out.url }, real).catch(() => undefined);
      if (await inTime(out.over, OUT_MS).then(() => true, () => false)) return;
    }
    await this.drops(targetId);
  }
  /** Somebody has closed the empty tab, and the last page is about to go: another one keeps the window from now on. */
  private fills(): Promise<void> {
    return this.filling ??= this.chrome.call("Target.createTarget", { url: "about:blank", background: true }).then(({ targetId }) => {
      if (this.others.has(targetId as string)) this.standing.keeper = targetId as string;
      this.standing.changed();
    }, () => undefined).finally(() => { this.filling = undefined; });
  }

  /** The connection is cut, which closes nothing there: its tabs wait for another one, and what they are asked meanwhile fails. */
  cut(): void {
    this.off = true;
    for (const tab of this.tabs.values()) {
      this.lets(tab);
      for (const message of tab.unasked.splice(0)) this.takes(message);
    }
  }
  /** Nothing has come from there for a while, or something has again: the connection may go on. */
  quiet(is: boolean): void { this.off = is; }
  /** No other one comes: whoever has a page there hears that it is over. */
  gives(): void { for (const tab of [...this.tabs.values()]) this.ends(tab); }

  /** Whoever drives a page asks something. */
  takes(message: Message): void {
    const { id, method = "", params = {}, sessionId } = message, session = sessionId === undefined ? undefined : this.names.get(sessionId);
    const tab = session?.tab ?? (method === "Target.getTargetInfo" ? this.tabs.get(params["targetId"] as string) : undefined), visit = tab?.visit;
    // only what a page has said has to wait until it is known whose that is
    const answer = (reply: CdpReply, its?: Tab): void => this.tells({ ...id !== undefined && { id }, ...reply }, its, its && visit);
    const refuse = (why: string): void => answer({ error: { code: -32_000, message: why } });
    /** The tab, where it is said how that is to look and what is to be heard of it: it holds, whether it is reached just now or not. */
    const keeps = session === tab && STAYS.test(method) ? tab : undefined;
    if (this.off && !keeps) {
      const closed = method === "Target.closeTarget" ? this.tabs.get(params["targetId"] as string) : undefined;
      if (!closed) return refuse("the person's own Chrome is not reached just now");
      aside(() => this.shuts(closed));
      return answer({ result: {} });
    }
    if (sessionId !== undefined && !session?.told) return refuse("there is no such page");
    if (tab && waits(tab) && !this.off) return void tab.unasked.push(message);
    const given = (session ? PAGE : BROWSER).get(method)?.safeParse(params);
    if (!given?.success) return refuse(`${method} is not for the person's own Chrome${given ? " with that" : ""}`);
    const its: Params = given.data;
    if (!session) {
      this.does(method, its).then((result) => answer({ result }, tab), ({ message }: Error) => refuse(message));
      return;
    }
    if (method === "Page.navigate" && !this.sites.named(its["url"] as string)) return refuse(KEPT);
    // the person's own windows stay in front
    if (method === "Page.bringToFront") return answer({ result: {} });
    if (method === "Target.setAutoAttach") {
      session.wants = true;
      answer({ result: {} });
      for (const frame of [...this.names.values()]) if (frame.under === session && frame.held) this.shows(frame);
      return;
    }
    if (keeps) {
      keeps.kept.set(method, its);
      // that says its size too, but where it is told apart from it
      if (method === "Emulation.setDeviceMetricsOverride") keeps.kept.delete("Emulation.setVisibleSize");
      if (this.off) {
        if (!this.isGone(keeps)) void this.chrome.call(method, its, keeps.real, Infinity).catch(() => undefined);
        return answer({ result: {} });
      }
    }
    const { tab: whose } = session;
    this.chrome.forward(method, its, session.real, (reply) => {
      if ("result" in reply) return answer(reply, whose);
      if (LET_GO_BEFORE.test(reply.error.message)) {
        // it is asked once Chrome has that tab again
        if (whose.visit === visit) whose.away = true;
        this.takes(message);
      } else answer(LET_GO.test(reply.error.message) && method.startsWith("Input.") ? { result: {} } : reply);
    }, Infinity);
  }

  /** Whoever drives the pages hears that: of a tab once all is known of it, and nothing of a `visit` that is over. */
  private tells(message: Message, tab?: Tab, visit = tab?.visit): void {
    if (tab && visit !== tab.visit) { if (message.id !== undefined) this.says(untold(message)); }
    else if (tab && waits(tab)) tab.unheard.push(message);
    else this.says(message);
  }
  /** Something more is known of that tab. */
  private knows(tab: Tab): void {
    if (waits(tab)) return;
    for (const message of tab.unheard.splice(0)) this.says(message);
    this.changed(tab);
    for (const message of tab.unasked.splice(0)) this.takes(message);
  }

  /** Closes all that is its own, its window at last: over once Chrome has. */
  async closes(): Promise<void> {
    await Promise.all([...this.tabs.values()].map((tab) => this.shuts(tab)));
    const { standing } = this, { keeper: targetId } = standing, keeps = (keeper?: string): void => { standing.keeper = keeper; standing.changed(); };
    if (targetId === undefined) return;
    keeps();
    await this.last(targetId).catch((error: unknown) => { keeps(targetId); throw error; });
  }

  private async does(method: string, params: Params): Promise<Params> {
    if (method === "Target.createTarget") {
      const { targetId, name } = await this.makes();
      return { targetId, sessionId: name };
    }
    const tab = this.tabs.get(params["targetId"] as string);
    if (!tab?.told) throw new Error("there is no such page");
    if (method === "Target.getTargetInfo") return { targetInfo: await this.info(tab) };
    await this.shuts(tab);
    return {};
  }

  private async makes(): Promise<Tab> {
    if (this.tabs.size + this.making >= MOST_TABS) throw new Error(`${MOST_TABS} pages are open there`);
    // it would come into theirs
    if (!this.keeps() && this.tabs.size === 0) throw new Error("its window was closed there");
    this.making += 1;
    try {
      const targetId = (await this.chrome.call("Target.createTarget", { url: "about:blank", background: true }))["targetId"] as string, its = this.others.get(targetId);
      // the extension tells of a tab before it says whose that is
      if (!its) throw new Error("the tab was closed as it came");
      this.others.delete(targetId);
      const tab = this.adds(targetId, its.real), { visit } = tab;
      try {
        await this.holds(tab);
        if (tab.visit !== visit) throw new Error("the tab was gone as it came");
      } catch (error) {
        aside(() => this.shuts(tab));
        throw error;
      }
      tab.told = true;
      tab.away = false;
      tab.unheard.length = 0;
      return tab;
    } finally { this.making -= 1; }
  }

  private adds(targetId: string, real: string, opener?: string): Tab {
    const tab: Tab = { name: crypto.randomUUID(), real, targetId, opener, visit: 0, under: undefined, held: false, told: false, wants: false, kept: new Map(), passed: new Set(), away: true, doubts: 0, unheard: [], unasked: [], get tab(): Tab { return tab; } };
    this.tabs.set(targetId, tab);
    this.names.set(tab.name, tab);
    this.reals.set(real, tab);
    this.standing.made.set(targetId, true);
    this.standing.changed();
    return tab;
  }

  /** Has Chrome ask here before it fetches a document for that tab or frame, and hold each new frame of another site until that is so there too. */
  private async holds(session: Session): Promise<void> {
    await Promise.all(([
      ["Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] }],
      // it says when a tab has crashed
      ["Inspector.enable", {}],
      ["Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "iframe" }] }],
      ["Page.enable", {}],
    ] as const).map(([method, params]) => this.chrome.call(method, params, session.real)));
    session.held = true;
  }

  /** Where that cannot be told it may not. */
  private async may(url: string, inPage: boolean): Promise<boolean> {
    try { return this.sites.named(url, inPage) && await this.sites.leads(url); } catch { return false; }
  }

  private async judges({ requestId, request, frameId }: Params, { real, tab }: Session): Promise<void> {
    const { visit } = tab, { url } = request as { url: string }, may = await this.may(url, frameId !== tab.targetId);
    // the next one gives the same names to others
    if (tab.visit !== visit) return;
    if (may) {
      tab.passed.add(url);
      const [first] = tab.passed;
      if (tab.passed.size > MOST_PASSED) tab.passed.delete(first!);
    }
    await this.chrome.call(may ? "Fetch.continueRequest" : "Fetch.failRequest", { requestId, ...!may && { errorReason: "BlockedByClient" } }, real).catch(() => undefined);
  }

  /** The document that stands there already, once it is known that all in it may. */
  private async stands(tab: Tab): Promise<Params> {
    interface Tree { frame: { id: string; url: string }; childFrames?: Tree[] }
    const urls = (tree: Tree): string[] => [tree.frame.url, ...(tree.childFrames ?? []).flatMap(urls)];
    const tree = (await this.chrome.call("Page.getFrameTree", {}, tab.real))["frameTree"] as Tree;
    for (const [nth, url] of urls(tree).entries()) if (!await this.may(url, nth > 0)) throw new Error(KEPT);
    return tree.frame;
  }

  private hears({ method, params, sessionId }: CdpEvent): void {
    if (sessionId === undefined) {
      if (method === "Target.attachedToTarget") this.comes(params);
      else if (method === "Target.detachedFromTarget") this.goes(params["targetId"] as string);
      return;
    }
    const session = this.reals.get(sessionId);
    if (!session) return;
    const { tab } = session;
    const tells = (method: string, params: Params): void => { if (session.told || session === tab) this.tells({ method, params, sessionId: session.name }, tab); };
    switch (method) {
      case "Fetch.requestPaused": aside(() => this.judges(params, session)); return;
      case "Target.attachedToTarget": aside(() => this.joins(session, params)); return;
      case "Target.detachedFromTarget": this.leaves(params["sessionId"] as string); return;
      case "Page.javascriptDialogOpening":
        // it may ask whether it is to be left
        if (tab.closing) void this.chrome.call("Page.handleJavaScriptDialog", { accept: true }, sessionId).catch(() => undefined);
        else tells(method, params);
        return;
      case "Inspector.targetCrashed": if (session === tab) aside(() => this.shuts(tab)); return;
      case "Page.lifecycleEvent":
        tells(method, params);
        // it is told of what was before, too: whoever waits for that has not heard it
        if (!tab.anew || params["name"] !== "load" || params["frameId"] !== tab.targetId) return;
        tab.anew = false;
        tells("Page.loadEventFired", {});
        tells("Page.frameStoppedLoading", { frameId: tab.targetId });
        return;
      case "Page.frameNavigated": {
        const { url, parentId } = params["frame"] as { url: string; parentId?: string }, inPage = parentId !== undefined || session !== tab;
        if (!tab.passed.has(url)) aside(() => this.doubts(tab, url, inPage));
        tells(method, params);
        if (!inPage) this.changed(tab);
        return;
      }
      default: if (TOLD.test(method)) tells(method, params);
    }
  }
  /** Nobody was asked for a document that is there. */
  private async doubts(tab: Tab, url: string, inPage: boolean): Promise<void> {
    const { visit } = tab;
    tab.doubts += 1;
    const may = await this.may(url, inPage);
    if (tab.visit !== visit) return;
    if (!may) return this.shuts(tab);
    tab.doubts -= 1;
    this.knows(tab);
  }

  /** The extension does not tell of another address, as Chrome does. */
  private changed(tab: Tab): void {
    const { visit } = tab;
    if (tab.told && !waits(tab)) aside(() => this.info(tab).then((targetInfo) => this.tells({ method: "Target.targetInfoChanged", params: { targetInfo } }, tab, visit), () => undefined));
  }
  private async info({ real, targetId }: Tab): Promise<Params> {
    const { type, title, url } = (await this.chrome.call("Target.getTargetInfo", {}, real))["targetInfo"] as Params;
    return { targetId, type, title, url };
  }

  /** A tab stands in the group. */
  private comes({ sessionId, targetInfo }: Params): void {
    const real = sessionId as string, { targetId, openerId, url } = targetInfo as { targetId: string; openerId?: string; url: string }, before = this.tabs.get(targetId);
    if (before) aside(() => this.again(before, real));
    else if (openerId !== undefined && this.tabs.has(openerId)) aside(() => this.opens(targetId, real, openerId));
    else if (this.standing.made.has(targetId)) void this.drops(targetId).catch(() => undefined);
    else this.others.set(targetId, { real, url });
  }

  /** A window that a page of ours has opened. */
  private async opens(targetId: string, real: string, openerId: string): Promise<void> {
    const tab = this.adds(targetId, real, openerId);
    await (this.tabs.size > MOST_TABS ? this.shuts(tab) : this.enters(tab));
  }
  /** Something may stand already in a tab that has come: Chrome holds none of them. Where it goes meanwhile, and comes again, that is asked anew, and this is over. */
  private async enters(tab: Tab): Promise<void> {
    const { visit, real, targetId, opener: openerId } = tab, isOver = (): boolean => tab.visit !== visit;
    try {
      await this.holds(tab);
      if (isOver()) return;
      for (const [method, params] of tab.kept) void this.chrome.call(method, params, real).catch(() => undefined);
      const frame = await this.stands(tab);
      if (isOver()) return;
      if (openerId !== undefined && !tab.told) {
        tab.told = true;
        this.says({ method: "Target.attachedToTarget", params: { sessionId: tab.name, targetInfo: { targetId, type: "page", title: "", url: frame["url"], openerId } } });
      }
      this.stood(tab, frame);
    } catch { if (!isOver()) await this.shuts(tab); }
  }
  /** What stands in a tab is told as Chrome tells of a page that it had kept: nothing more may come of it. */
  private stood(tab: Tab, frame: Params): void {
    this.says({ method: "Page.frameNavigated", params: { frame, type: "BackForwardCacheRestore" }, sessionId: tab.name });
    tab.away = false;
    this.knows(tab);
  }

  /** One that was gone for a moment. */
  private async again(tab: Tab, real: string): Promise<void> {
    this.lets(tab);
    tab.anew = true;
    tab.real = real;
    this.reals.set(real, tab);
    await (tab.closing ? this.shuts(tab) : this.enters(tab));
  }

  private goes(targetId: string): void {
    const tab = this.tabs.get(targetId);
    if (tab) {
      this.lets(tab);
      if (tab.closing || Date.now() - this.left < AGAIN_MS) this.ends(tab);
      else tab.late = setTimeout(() => aside(() => this.ends(tab)), AGAIN_MS);
      return;
    }
    const { standing } = this;
    this.others.delete(targetId);
    standing.made.delete(targetId);
    if (targetId === standing.keeper) {
      // somebody has pressed "Cancel" in Chrome's own bar, which lets go of all, or has closed the window: what they left open is theirs
      standing.keeper = undefined;
      this.left = Date.now();
      const gone = [...this.tabs.values()].filter((one) => this.isGone(one));
      for (const one of gone) this.ends(one);
      if (gone.length === 0 && !this.has()) this.empties(false);
    }
    standing.changed();
  }
  /** A page is open there, or on its way. */
  has(): boolean { return this.tabs.size + this.making > 0; }

  /** The extension counts its tabs, anew for each connection: another one may have the name that this one had. */
  private isGone(tab: Tab): boolean { return this.reals.get(tab.real) !== tab; }
  /** Chrome has no session for that tab any more. */
  private lets(tab: Tab): void {
    const { visit, unheard } = tab;
    clearTimeout(tab.late);
    if (!this.isGone(tab)) this.reals.delete(tab.real);
    // whether what came of it might be there nobody knows by now. That its frames go is told at once
    Object.assign(tab, { visit: visit + 1, away: false, doubts: 0 });
    for (const message of unheard.splice(0)) this.tells(message, tab, visit);
    for (const frame of [...this.names.values()]) if (frame.under === tab) this.leaves(frame.real);
    tab.away = true;
  }

  private ends(tab: Tab): void {
    clearTimeout(tab.late);
    this.tabs.delete(tab.targetId);
    this.names.delete(tab.name);
    if (!this.off) this.standing.made.delete(tab.targetId);
    this.standing.changed();
    if (tab.told) this.says({ method: "Target.targetDestroyed", params: { targetId: tab.targetId } });
    for (const message of tab.unasked.splice(0)) this.takes(message);
    // the window is gone too, or was before: who has closed the last page of it has ended it all
    if (!this.has()) this.empties(!this.off && !tab.closing && this.standing.keeper === undefined);
  }

  private async shuts(tab: Tab): Promise<void> {
    tab.closing = true;
    const { targetId } = tab, { made } = this.standing;
    if (!this.isGone(tab)) {
      made.set(targetId, false);
      if (this.out && !this.keeps() && [...this.tabs.values()].every(({ closing }) => closing)) await this.fills();
      return this.drops(targetId).then(() => { made.delete(targetId); }, () => undefined);
    }
    const isOpen = made.get(targetId) ?? true;
    this.ends(tab);
    // closed once Chrome has it again
    made.set(targetId, isOpen);
    this.standing.changed();
  }

  /** A frame of another site, which stands still until its documents are held. */
  private async joins(under: Session, { sessionId, targetInfo }: Params): Promise<void> {
    const real = sessionId as string, { targetId, url } = targetInfo as { targetId: string; url: string }, frame: Session = { name: real, real, targetId, tab: under.tab, under, held: false, told: false, wants: false };
    this.names.set(real, frame);
    this.reals.set(real, frame);
    try {
      await this.holds(frame);
      // one that was there before its page was held
      if (url !== "" && !await this.may(url, true)) return this.names.has(real) ? await this.shuts(under.tab) : undefined;
      await this.chrome.call("Runtime.runIfWaitingForDebugger", {}, real);
    } catch { return; }
    if (under.wants && this.names.has(real)) this.shows(frame);
  }
  private shows(frame: Session): void {
    if (frame.told) return;
    frame.told = true;
    this.tells({ method: "Target.attachedToTarget", params: { sessionId: frame.name, targetInfo: { targetId: frame.targetId, type: "iframe" } }, sessionId: frame.under!.name }, frame.tab);
  }
  private leaves(real: string): void {
    const frame = this.reals.get(real);
    if (!frame?.under) return;
    for (const one of [...this.names.values()]) if (one.under === frame) this.leaves(one.real);
    this.reals.delete(real);
    this.names.delete(frame.name);
    this.chrome.leave(real);
    if (frame.told) this.tells({ method: "Target.detachedFromTarget", params: { sessionId: frame.name }, sessionId: frame.under.name }, frame.tab);
  }
}
