import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { createElement } from "react";
import type { HerdrPane, ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { DEFAULT_ALERTS, paneNotificationTag, type AlertPrefs } from "../../../../packages/protocol/notify-policy.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { DROPLET_REPEAT_MS, onDroplet, type QueuedDroplet } from "./droplet.ts";
import type { NotificationTarget } from "./notificationTarget.ts";
import { dismissPaneNotifications, showPaneStatusNotification, showTestNotification } from "./notifications.ts";
import { openPage, type Page } from "./page.fixture.ts";
import type { Settings } from "./settings-model.ts";
import { useAlertSignals } from "./useAlertSignals.ts";

/** What the desktop holds and what the page does about it: the real hook and libs in happy-dom, with a stand-in for the browser's notifications. */
type Data = { pane_id?: string; machine_id?: string; alert_id?: string; kind?: string };
interface Shown { tag: string; title: string; body: string; data: Data; close: () => void }
let page: Page;
let tray: Shown[];
/** the notifications a desktop app's page made itself */
let made: { shown: Shown; options: NotificationOptions; click(): void }[];
let cards: QueuedDroplet[];
let stopCards: () => void;

const put = (title: string, options: NotificationOptions): Shown => {
  const tag = options.tag ?? "";
  if (tag) tray = tray.filter((other) => other.tag !== tag);
  const entry: Shown = { tag, title, body: options.body ?? "", data: options.data as Data, close: () => { tray = tray.filter((other) => other !== entry); } };
  tray.push(entry);
  return entry;
};

let clock = Date.now();
beforeEach(() => {
  page = openPage();
  // each test starts past the last one's cards: a card like the last one is dropped for a moment (DROPLET_REPEAT_MS)
  jest.useFakeTimers({ now: clock += 60_000 });
  tray = [];
  made = [];
  cards = [];
  stopCards = onDroplet((card) => { cards.push(card); });
  const registration = {
    active: {},
    showNotification: async (title: string, options: NotificationOptions) => { put(title, options); },
    getNotifications: async (filter?: { tag?: string }) => tray.filter(({ tag }) => !filter?.tag || tag === filter.tag),
  };
  Object.defineProperty(page.window.navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => registration } });
  page.setGlobals({ Notification: { permission: "granted" } });
});
afterEach(async () => {
  stopCards();
  jest.useRealTimers();
  await page.close();
});

/** `front`: the window is on screen and in use; `covered`: on screen behind another program's; `away`: minimised or in the tray. */
function windowIs(state: "front" | "covered" | "away"): void {
  const { document } = page.window;
  Object.defineProperty(document, "hidden", { configurable: true, value: state === "away" });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state === "away" ? "hidden" : "visible" });
  Object.defineProperty(document, "hasFocus", { configurable: true, value: () => state === "front" });
}

/**
 * The desktop app as measured in Electron 45.6.1: its worker says it showed an alert and shows none, never answers
 * what it shows, and only the page's own Notification reaches the desktop.
 */
function desktopApp({ refuses = false } = {}) {
  let windowsShown = 0;
  Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 Electron/45.6.1" });
  const registration = { active: {}, showNotification: async () => {}, getNotifications: () => new Promise(() => {}) };
  Object.defineProperty(page.window.navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => registration } });
  Object.assign(page.window, { ovisWindow: { show: () => { windowsShown += 1; } } });
  class PageNotification extends EventTarget {
    static permission = "granted";
    readonly data: unknown;
    readonly close: () => void;
    constructor(title: string, options: NotificationOptions = {}) {
      super();
      const shown = put(title, options);
      this.data = options.data;
      this.close = shown.close;
      made.push({ shown, options, click: () => { this.dispatchEvent(new Event("click")); } });
      queueMicrotask(() => this.dispatchEvent(new Event(refuses ? "error" : "show")));
    }
  }
  page.setGlobals({ Notification: PageNotification });
  return { windowsShown: () => windowsShown };
}

const machine = (status: string, extra: Partial<HerdrPane> = {}): Machine => ({
  id: "local", name: "Desk", state: "connected", snapshot: { workspaces: [], tabs: [], panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", agent: "claude", agent_status: status, terminal_title: "build", ...extra }] },
} as unknown as Machine);
const status = (agent_status: string, extra: object = {}) => ({ type: "pane-status", pane_id: "w1:p1", agent_status, ...extra }) as unknown as Extract<ServerMessage, { type: "pane-status" }>;
const exited = { type: "pane-exited", pane_id: "w1:p1" } as unknown as Extract<ServerMessage, { type: "pane-exited" }>;
/**
 * Waits for the alerts and dismissals under way: one more of each, for a pane of no test, goes the same way through the
 * stand-in worker behind them, and leaves nothing.
 */
const settle = async () => {
  put("last", { tag: paneNotificationTag("last"), data: { pane_id: "last", machine_id: "local", alert_id: "last", kind: "input" } });
  await dismissPaneNotifications("last", "local", "blocked");
  await showPaneStatusNotification("last", "last", "blocked");
  tray = tray.filter(({ title }) => title !== "last");
  made = made.filter(({ shown: { title } }) => title !== "last");
};
const pass = async (ms: number) => { jest.advanceTimersByTime(ms); await settle(); };
const shown = () => tray.map(({ body, data }) => `${data.kind}: ${body}`);

async function signals(prefs: AlertPrefs = DEFAULT_ALERTS, { alertSound = false, open = null }: { alertSound?: boolean; open?: string | null } = {}) {
  let api!: ReturnType<typeof useAlertSignals>;
  const ref = <T,>(current: T) => ({ current });
  const opened: NotificationTarget[] = [];
  const turnStart = new Map<string, number>();
  const params = {
    settings: { alertSound } as Settings, selectionRef: ref({ machineId: open === null ? null : "local", paneId: open } as never), drawerOpenRef: ref(false), splitRef: ref(null), splitShownRef: ref(false),
    machinesRef: ref<Machine[]>([]), alertsRef: ref(prefs), alertsOnRef: ref(true), pushOnRef: ref(false), statusRef: ref(new Map()), turnStartRef: ref(turnStart), lastTurnRef: ref(new Map()), alertSoundRef: ref(alertSound),
  };
  function Probe() { api = useAlertSignals(params); return null; }
  await page.render(createElement(Probe));
  const target = { current: (to: NotificationTarget) => { opened.push(to); } };
  return {
    opened,
    roster: (...machines: Machine[]) => api.onRoster(machines),
    reconnected: () => api.onRosterOpened(),
    moved: (from: string, to: string) => api.onAlertPaneMoved("local", from, to),
    status: (at: Machine, message: ReturnType<typeof status>) => api.onPaneStatus(at, message, target),
    exit: (at: Machine) => api.onPaneExited(at, exited, target),
    /** the pane's turn began `ms` ago */
    workedFor: (ms: number) => { for (const key of turnStart.keys()) turnStart.set(key, Date.now() - ms); },
  };
}

describe("alerts in the desktop app", () => {
  it("shows an alert by the one way Electron has, and answers its test with what became of it", async () => {
    windowIs("away");
    desktopApp();
    await showPaneStatusNotification("w1:p1", "Desk · build", "blocked");
    expect(made.map(({ shown: { title, body } }) => `${title}: ${body}`)).toEqual(["Desk · build: waiting for your input"]);
    windowIs("front");
    expect(await showTestNotification("Test alert", "This is how alerts look.")).toBe(true);
    expect(tray.map(({ title }) => title)).toEqual(["Desk · build", "Test alert"]);
  });

  it("says that a test the desktop refused was not sent", async () => {
    windowIs("front");
    desktopApp({ refuses: true });
    expect(await showTestNotification("Test alert", "")).toBe(false);
  });

  it("tells while its window is covered, and not while it is in use", async () => {
    desktopApp();
    windowIs("front");
    await showPaneStatusNotification("w1:p1", "Desk · build", "blocked");
    expect(tray).toEqual([]);
    windowIs("covered");
    await showPaneStatusNotification("w1:p1", "Desk · build", "blocked");
    expect(tray).toHaveLength(1);
  });

  it("brings its window back and opens the pane on a click", async () => {
    windowIs("away");
    const { windowsShown } = desktopApp();
    const api = await signals();
    api.roster(machine("working"));
    api.status(machine("working", { agent_kind: "question" }), status("blocked"));
    await settle();
    made[0]!.click();
    expect(windowsShown()).toBe(1);
    expect(api.opened).toEqual([{ machine_id: "local", pane_id: "w1:p1", view: "chat", workspace_id: "w1" }]);
    expect(tray).toEqual([]);
  });

  it("keeps one alert a pane without a tag (Electron on Linux closes a tag's second alert with its first), and takes it back", async () => {
    windowIs("away");
    desktopApp();
    const api = await signals({ ...DEFAULT_ALERTS, done: "always" });
    api.roster(machine("working"));
    api.status(machine("working", { agent_kind: "question" }), status("blocked"));
    await settle();
    api.status(machine("blocked"), status("done"));
    await settle();
    expect(shown()).toEqual(["done: work finished"]);
    expect(made.map(({ options }) => options.tag)).toEqual([undefined, undefined]);
    api.status(machine("done"), status("working"));
    await settle();
    expect(tray).toEqual([]);
  });
});

describe("one rule for the card, the sound and the page's own notification", () => {
  const long = 61_000;
  for (const [where, state] of [["a card", "front"], ["a notification", "away"]] as const) {
    const told = () => state === "front" ? cards.map(({ kind }) => kind as string) : tray.map(({ data }) => data.kind);

    it(`Long turn finished: ${where} for a turn of a minute, none for one of three seconds`, async () => {
      windowIs(state);
      const api = await signals();
      api.roster(machine("idle"));
      api.status(machine("idle"), status("working"));
      api.workedFor(3_000);
      api.status(machine("working"), status("done"));
      await settle();
      expect(told()).toEqual([]);
      api.status(machine("done"), status("working"));
      api.workedFor(long);
      api.status(machine("working"), status("done"));
      await settle();
      expect(told()).toEqual(["done"]);
    });

    it(`an error: ${where} when this device chose it, and none when it did not`, async () => {
      windowIs(state);
      const failed = machine("idle", { turn_failed: true });
      const quiet = await signals({ ...DEFAULT_ALERTS, error: false });
      quiet.roster(machine("working"));
      quiet.status(failed, status("idle", { turn_failed: true }));
      await settle();
      expect(told()).toEqual([]);
    });

    it(`an error told: ${where}`, async () => {
      windowIs(state);
      const api = await signals({ ...DEFAULT_ALERTS, error: true });
      api.roster(machine("working"));
      // the roster can show the failure before its event: the event still tells it, once
      api.roster(machine("idle", { turn_failed: true }));
      api.status(machine("idle", { turn_failed: true }), status("idle", { turn_failed: true }));
      api.status(machine("idle", { turn_failed: true }), status("idle", { turn_failed: true, background_tasks: 0 }));
      await settle();
      expect(told()).toEqual([state === "front" ? "failed" : "error"]);
    });

    it(`a terminal that ended after a short turn: no ${where.slice(2)}`, async () => {
      windowIs(state);
      const api = await signals();
      api.roster(machine("idle"));
      api.status(machine("idle"), status("working"));
      api.exit(machine("working"));
      await settle();
      expect(told()).toEqual([]);
    });
  }

  it("names a permission as the push does", async () => {
    windowIs("away");
    const api = await signals();
    api.roster(machine("working"));
    api.status(machine("blocked", { agent_kind: "permission" }), status("blocked"));
    await settle();
    expect(shown()).toEqual(["permission: waiting for your permission"]);
  });

  it("waits for the roster that says what is asked, as a status frame never does", async () => {
    windowIs("away");
    const api = await signals();
    api.roster(machine("working"));
    api.status(machine("working"), status("blocked"));
    await settle();
    expect(tray).toEqual([]);
    api.roster(machine("blocked"));
    await settle();
    expect(tray).toEqual([]);
    api.roster(machine("blocked", { agent_kind: "permission" }));
    api.roster(machine("blocked", { agent_kind: "permission" }));
    await settle();
    expect(shown()).toEqual(["permission: waiting for your permission"]);
  });

  it("tells a question of an agent that never says what it asks", async () => {
    windowIs("away");
    const api = await signals();
    api.roster(machine("working"));
    api.status(machine("working"), status("blocked"));
    await pass(1_600);
    expect(shown()).toEqual(["input: waiting for your input"]);
  });

  it("tells nothing of a question answered, or of a pane closed, before the roster said what it asked", async () => {
    windowIs("away");
    const api = await signals();
    api.roster(machine("working"));
    api.status(machine("working"), status("blocked"));
    api.status(machine("blocked"), status("working"));
    api.status(machine("working"), status("blocked"));
    api.roster({ ...machine("blocked"), snapshot: { workspaces: [], tabs: [], panes: [] } } as unknown as Machine);
    await pass(1_600);
    expect(tray).toEqual([]);
  });

  it("shows a question's card at once where a permission is chosen alike", async () => {
    windowIs("front");
    const api = await signals();
    api.roster(machine("working"));
    api.status(machine("working"), status("blocked"));
    expect(cards.map(({ kind }) => kind)).toEqual(["blocked"]);
  });

  it("shows no card for a permission this device does not want, and none before it is known to be one", async () => {
    windowIs("front");
    const api = await signals({ ...DEFAULT_ALERTS, permission: false });
    api.roster(machine("working"));
    api.status(machine("working"), status("blocked"));
    api.roster(machine("blocked", { agent_kind: "permission" }));
    expect(cards).toEqual([]);
    await pass(DROPLET_REPEAT_MS + 50);
    api.status(machine("blocked"), status("working"));
    api.status(machine("working"), status("blocked"));
    api.roster(machine("blocked", { agent_kind: "question" }));
    expect(cards.map(({ kind }) => kind)).toEqual(["blocked"]);
  });
});

describe("an alert shown while no page was open", () => {
  const up = (kind: string, paneId = "w1:p1", machineId = "local") => put(kind, { tag: paneNotificationTag(paneId, machineId), data: { pane_id: paneId, machine_id: machineId, alert_id: `${paneId} ${kind}`, kind } });
  const titles = () => tray.map(({ title }) => title);
  const empty = { ...machine("idle"), snapshot: { workspaces: [], tabs: [], panes: [] } } as unknown as Machine;

  for (const [kind, over, holds] of [["input", "working", "blocked"], ["permission", "idle", "blocked"], ["done", "working", "idle"], ["done", "blocked", "done"]] as const) {
    it(`closes ${kind} on the first roster where the pane is ${over}, and keeps it where the pane is ${holds}`, async () => {
      windowIs("front");
      up(kind);
      const kept = await signals();
      kept.roster(machine(holds));
      await settle();
      expect(titles()).toEqual([kind]);
      kept.reconnected();
      kept.roster(machine(over));
      await settle();
      expect(titles()).toEqual([]);
    });
  }

  it("keeps an error while the pane rests on it", async () => {
    windowIs("front");
    up("error");
    const api = await signals();
    api.roster(machine("idle", { turn_failed: true }));
    await settle();
    expect(titles()).toEqual(["error"]);
    api.reconnected();
    api.roster(machine("idle"));
    await settle();
    expect(titles()).toEqual([]);
  });

  it("closes a closed pane's, but not the news that its terminal ended", async () => {
    windowIs("front");
    const api = await signals();
    api.roster(machine("blocked"));
    await settle();
    up("input");
    up("ended", "w1:p2");
    put("all terminals stopped", { tag: "herdr-pc-terminals-lost", data: { machine_id: "local" } });
    api.roster(empty);
    await settle();
    expect(titles()).toEqual(["ended", "all terminals stopped"]);
  });

  it("leaves a PC alone that is away, and goes through its alerts once it is back", async () => {
    windowIs("front");
    up("input", "w1:p1", "pc-2");
    const remote = (state: string) => ({ ...machine("idle"), id: "pc-2", state }) as unknown as Machine;
    const api = await signals();
    api.roster(machine("idle"), remote("connecting"));
    await settle();
    expect(titles()).toEqual(["input"]);
    api.roster(machine("idle"), remote("connected"));
    await settle();
    expect(titles()).toEqual([]);
  });

  it("keeps the question of a pane that herdr moved under a new ID while it waits", async () => {
    windowIs("front");
    const api = await signals();
    api.roster(machine("blocked"));
    up("input");
    api.moved("w1:p1", "w2:p1");
    api.roster(machine("blocked", { pane_id: "w2:p1" }));
    await settle();
    expect(titles()).toEqual(["input"]);
    api.reconnected();
    api.roster(machine("working", { pane_id: "w2:p1" }));
    await settle();
    expect(titles()).toEqual([]);
  });

  it("keeps a question asked after the roster it is measured by", async () => {
    windowIs("front");
    const api = await signals();
    api.roster(machine("working"));
    api.status(machine("working"), status("blocked"));
    up("input");
    await settle();
    expect(titles()).toEqual(["input"]);
  });

  it("closes them in the desktop app too, whose worker never lists any", async () => {
    windowIs("away");
    desktopApp();
    const api = await signals();
    api.roster(machine("working"));
    api.status(machine("working", { agent_kind: "question" }), status("blocked"));
    await settle();
    expect(tray).toHaveLength(1);
    api.roster(empty);
    await settle();
    expect(tray).toEqual([]);
  });
});

describe("the alert sound with two windows of Ovis", () => {
  const messages: unknown[] = [];
  class Channel { onmessage = null; postMessage(message: unknown) { messages.push(message); } close() {} }
  async function reading(state: "front" | "covered") {
    windowIs(state);
    messages.length = 0;
    page.setGlobals({ BroadcastChannel: Channel });
    const api = await signals(DEFAULT_ALERTS, { alertSound: true, open: "w1:p1" });
    api.roster(machine("working"));
    api.status(machine("working"), status("blocked"));
    return messages.map((message) => (message as { type: string }).type);
  }

  it("tells the other window that the question is being read in this one", async () => {
    expect(await reading("front")).toEqual(["chimed"]);
  });

  it("leaves the other window its sound while this one is covered", async () => {
    expect(await reading("covered")).toEqual([]);
  });
});

describe("an alert that is over", () => {
  const error = () => put("Desk · build", { tag: paneNotificationTag("w1:p1", "local"), body: "stopped on an error", data: { pane_id: "w1:p1", machine_id: "local", alert_id: "a", kind: "error" } });

  for (const next of ["working", "blocked", "idle"]) {
    it(`closes an error once the pane is ${next}`, async () => {
      windowIs("front");
      const api = await signals();
      api.roster(machine("working"));
      api.status(machine("idle", { turn_failed: true }), status("idle", { turn_failed: true }));
      error();
      api.status(machine("idle", { turn_failed: true }), status("idle", { turn_failed: true, background_tasks: 0 }));
      await settle();
      expect(tray).toHaveLength(1);
      api.status(machine("idle", { turn_failed: true }), status(next));
      await settle();
      expect(tray).toEqual([]);
    });
  }
});
