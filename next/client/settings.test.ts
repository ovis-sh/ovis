import { afterEach, beforeEach, expect, it } from "bun:test";
import { preferencesConflict } from "../protocol/preferences.ts";

const store = new Map<string, string>();
const styles = new Map<string, string>();
const dataset: Record<string, string> = {};
const listeners = new Map<string, Set<(ev?: unknown) => void>>();
let pushRegistered = false;

const subscription = {
  endpoint: "https://push.example/sub1",
  options: { applicationServerKey: new Uint8Array(0).buffer },
  toJSON: () => ({ endpoint: "https://push.example/sub1", keys: { p256dh: "k1", auth: "a1" } }),
  unsubscribe: async () => true,
};

Object.assign(globalThis, {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  },
  CSS: { supports: () => true },
  Notification: { permission: "default", requestPermission: async () => "granted" },
  PushManager: function PushManager() {},
  caches: { open: async () => ({ put: async () => {}, delete: async () => true }) },
  location: { href: "http://127.0.0.1/next/settings", pathname: "/next/settings", hash: "", search: "", origin: "http://127.0.0.1", protocol: "http:" },
  navigator: {
    language: "en-US", userAgent: "Bun", platform: "Linux x86_64", maxTouchPoints: 0,
    locks: { request: async (_n: string, fn: () => Promise<unknown>) => await fn() },
    serviceWorker: {
      ready: Promise.resolve({ scope: "/", pushManager: { getSubscription: async () => pushRegistered ? subscription : null, subscribe: async () => subscription } }),
      getRegistration: async () => ({ scope: "/", pushManager: { getSubscription: async () => pushRegistered ? subscription : null, subscribe: async () => subscription } }),
      register: async () => ({ scope: "/", pushManager: { getSubscription: async () => pushRegistered ? subscription : null, subscribe: async () => subscription } }),
    },
  },
  getComputedStyle: () => ({
    get fontFamily() { return styles.get("--font-ui") ?? '"Ovis Sans", sans-serif'; },
    getPropertyValue: () => "#111316",
  }),
  document: {
    documentElement: {
      dataset,
      style: {
        setProperty: (p: string, v: string) => { styles.set(p, v); },
        removeProperty: (p: string) => { styles.delete(p); },
        getPropertyValue: (p: string) => styles.get(p) ?? "",
      },
    },
    body: {},
    head: { append() {} },
    createElement: () => ({}),
    querySelector: () => null,
    adoptedStyleSheets: [],
    addEventListener() {},
    removeEventListener() {},
  },
  window: globalThis,
  addEventListener: (ev: string, fn: (e?: unknown) => void) => { (listeners.get(ev) ?? listeners.set(ev, new Set()).get(ev)!).add(fn); },
  removeEventListener: (ev: string, fn: (e?: unknown) => void) => { listeners.get(ev)?.delete(fn); },
  dispatchEvent: (ev: Event) => { for (const fn of listeners.get(ev.type) ?? []) fn(ev); return true; },
  performance: { getEntriesByType: () => [], now: () => 0 },
});

const settingsMod = await import("./settings.ts");
const syncMod = await import("./settings-sync.ts");
const takenMod = await import("./taken.ts");
const chatMod = await import("./chat/settings.ts");
const termMod = await import("./terminal/settings.ts");

const realFetch = globalThis.fetch;

beforeEach(() => {
  store.clear();
  styles.clear();
  pushRegistered = false;
  (globalThis.Notification as { permission: string }).permission = "default";
  for (const k of Object.keys(dataset)) delete dataset[k];
  for (const k of Object.keys(settingsMod.all)) delete settingsMod.all[k];
  for (const k of Object.keys(settingsMod.heard)) delete settingsMod.heard[k];
  settingsMod.said.byPc = {};
  (syncMod as { resetSyncForTest?: () => void }).resetSyncForTest?.();
  globalThis.fetch = (async () => new Response(JSON.stringify({ revision: 1, settings: {}, fonts: [] }), { status: 200 })) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const reqUrl = (input: RequestInfo | URL): string => typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

it("set() writes exact old-client storage keys, updates live getters, applies CSS variables, and clears followHerdrFocus", () => {
  settingsMod.set("uiFontSize", 16);
  expect(settingsMod.uiSize()).toBe(16);
  expect(styles.get("--ui")).toBe(String(16 / 14));
  expect(JSON.parse(store.get("ovis:settings")!)["uiFontSize"]).toBe(16);

  settingsMod.set("fileFontSize", 18);
  expect(settingsMod.fileSize()).toBe(18);
  expect(store.get("ovis:file-font-size")).toBe("18");

  settingsMod.set("chatWidth", "wide");
  expect(settingsMod.settings.chatWidth).toBe("wide");
  expect(dataset["chat"]).toBe("wide");

  settingsMod.set("expandThinking", true);
  expect(chatMod.chatSettings.thoughtsOpen).toBe(true);
  expect(store.get("ovis:expand-thinking")).toBe("true");

  settingsMod.set("terminalDisplayMode", "original");
  expect(termMod.terminalSettings.wide).toBe("original");
  expect(store.get("ovis:terminal-display-mode")).toBe('"original"');

  // Point 13: switching off releasePaneAway also clears followHerdrFocus
  settingsMod.change({ releasePaneAway: true, followHerdrFocus: true });
  settingsMod.set("releasePaneAway", false);
  expect(JSON.parse(store.get("ovis:settings")!)["releasePaneAway"]).toBe(false);
  expect(JSON.parse(store.get("ovis:settings")!)["followHerdrFocus"]).toBe(false);
});

it("keeps alertInput and alertDone device-only (no /api/preferences PUT, works when watching) and syncs across windows", async () => {
  const puts: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    puts.push(`${init?.method ?? "GET"} ${reqUrl(input)}`);
    return new Response(JSON.stringify({ revision: 1, settings: {} }), { status: 200 });
  }) as unknown as typeof fetch;

  // Point 5: watch-only device can still change alertInput / alertDone and sends zero /api/preferences PUTs
  settingsMod.set("alertDone", "always", { address: "", watch: true });
  settingsMod.set("alertInput", false, { address: "", watch: true });
  await Bun.sleep(650);
  expect(settingsMod.alertsOf.done).toBe("always");
  expect(settingsMod.alertsOf.question).toBe(false);
  expect(puts.some((c) => c.includes("/api/preferences"))).toBe(false);

  // Point 4: another window modifies ovis:alert-filters & ovis:settings; toggling another filter here preserves it
  store.set("ovis:alert-filters", JSON.stringify({ permission: false, pcsOff: ["pc-2"] }));
  store.set("ovis:settings", JSON.stringify({ alertDone: "off", alertInput: true }));
  settingsMod.set("alertFilters", { error: false });
  const savedFilters = JSON.parse(store.get("ovis:alert-filters")!) as Record<string, unknown>;
  expect(savedFilters["permission"]).toBe(false);
  expect(savedFilters["pcsOff"]).toEqual(["pc-2"]);
  expect(savedFilters["error"]).toBe(false);
  expect(settingsMod.alertsOf.done).toBe("off");
  expect(settingsMod.alertsOf.question).toBe(true);
});

it("debounces rapid edits, skips pending keys in take(), and merges quickReplies on 409 revision_conflict", async () => {
  const puts: { settings: Record<string, unknown>; expected_revision?: number }[] = [];
  let rev = 1;
  let serverSettings: Record<string, unknown> = { quickReplies: ["a", "b"] };
  let bumpedOnce = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences") && (init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ revision: rev, settings: serverSettings }), { status: 200 });
    }
    if (url.endsWith("/api/preferences") && init?.method === "PUT") {
      const body = JSON.parse(typeof init.body === "string" ? init.body : "") as { settings: Record<string, unknown>; expected_revision?: number };
      puts.push(body);
      if (!bumpedOnce && body.expected_revision === 1) {
        bumpedOnce = true;
        rev = 2;
        serverSettings = { quickReplies: ["a", "b", "from-other"] };
        return new Response(JSON.stringify(preferencesConflict({ revision: rev, settings: serverSettings })), { status: 409 });
      }
      rev++;
      serverSettings = { ...serverSettings, ...body.settings };
      return new Response(JSON.stringify({ revision: rev, settings: serverSettings }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.said.byPc = { quickReplies: ["a", "b"] };
  settingsMod.change({ quickReplies: ["a", "b"] });

  // Point 2: rapid keystrokes debounce into one PUT and take() skips pending keys
  settingsMod.set("quickReplies", ["a", "b", "f"]);
  settingsMod.set("quickReplies", ["a", "b", "from-here"]);
  takenMod.take({ quickReplies: ["a", "b"] });
  expect(chatMod.chatSettings.quickReplies).toEqual(["a", "b", "from-here"]);
  expect(puts.length).toBe(0);

  // Wait for debounce + 409 conflict retry (Point 1)
  await Bun.sleep(750);
  expect(puts.length).toBe(2);
  expect(puts[0]!.expected_revision).toBe(1);
  expect(puts[1]!.expected_revision).toBe(2);
  expect(serverSettings["quickReplies"]).toEqual(["a", "b", "from-other", "from-here"]);
  expect(chatMod.chatSettings.quickReplies).toEqual(["a", "b", "from-other", "from-here"]);

  // Non-list shared edits omit expected_revision
  settingsMod.set("theme", "light");
  await Bun.sleep(700);
  expect(puts.at(-1)!.settings["theme"]).toBe("light");
  expect(puts.at(-1)!.expected_revision).toBeUndefined();
});

it("clears imported customThemes on the PC while keeping its themes list", async () => {
  const puts: Record<string, unknown>[] = [];
  const serverCustom = { themes: [{ id: "imp1", name: "Mine" }], dark: "imp1", light: "imp2" };
  store.set("ovis:custom-themes", JSON.stringify(serverCustom));
  settingsMod.said.byPc = { customThemes: { dark: "imp1", light: "imp2" } };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences") && (init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ revision: 3, settings: { customThemes: serverCustom } }), { status: 200 });
    }
    if (url.endsWith("/api/preferences") && init?.method === "PUT") {
      const body = JSON.parse(typeof init.body === "string" ? init.body : "") as { settings: Record<string, unknown> };
      puts.push(body.settings);
      return new Response(JSON.stringify({ revision: 4, settings: { customThemes: body.settings["customThemes"], darkTheme: body.settings["darkTheme"] } }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("darkTheme", "amber");
  await Bun.sleep(700);
  expect(puts.length).toBe(1);
  expect(puts[0]!["darkTheme"]).toBe("amber");
  expect(puts[0]!["customThemes"]).toEqual({ themes: [{ id: "imp1", name: "Mine" }], dark: null, light: "imp2" });
});

it("rolls back local edits on 403 and exposes alert sync failure with retry", async () => {
  // Point 12: 403 rolls back local edit and sets blocked
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.endsWith("/api/preferences") && init?.method === "PUT") return new Response(JSON.stringify({ error: { code: "read_only" } }), { status: 403 });
    return new Response(JSON.stringify({ revision: 1, settings: {} }), { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("theme", "light", { address: "", watch: false });
  expect(settingsMod.settings.theme).toBe("light");
  await Bun.sleep(700);
  expect(settingsMod.settings.theme).toBeNull();
  expect((syncMod as { saveStateNow?: () => { blocked: boolean; failed: string | null } }).saveStateNow?.().blocked).toBe(true);

  // Point 6: failed stayOn() sets failed state, retrySave() retries /v1/alerts and clears it
  (syncMod as { resetSyncForTest?: () => void }).resetSyncForTest?.();
  pushRegistered = true;
  (globalThis.Notification as { permission: string }).permission = "granted";
  let alertFail = true;
  let alertPuts = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.includes("/v1/alerts")) {
      if (alertFail) return new Response(null, { status: 503 });
      if (init?.method === "PUT") { alertPuts++; return new Response(null, { status: 204 }); }
      return new Response(JSON.stringify({ key: "" }), { status: 200 });
    }
    return new Response(JSON.stringify({ revision: 1, settings: {} }), { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("alertDone", "always", { address: "", watch: true });
  await Bun.sleep(50);
  expect((syncMod as { saveStateNow?: () => { failed: string | null } }).saveStateNow?.().failed).not.toBeNull();
  alertFail = false;
  await syncMod.retrySave({ address: "", watch: true });
  expect(alertPuts).toBe(1);
  expect((syncMod as { saveStateNow?: () => { failed: string | null } }).saveStateNow?.().failed).toBeNull();
});

it("does not pile up chosen fonts across apply() calls and sends zero telemetry POSTs", async () => {
  const telemetryCalls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = reqUrl(input);
    if (url.includes("/api/telemetry")) telemetryCalls.push(`${init?.method ?? "GET"} ${url}`);
    return new Response(JSON.stringify({ revision: 1, settings: {}, fonts: [] }), { status: 200 });
  }) as unknown as typeof fetch;

  // Point 11: repeated apply() and font switches never pile up
  settingsMod.apply();
  settingsMod.set("uiFontFamily", '"FontA"');
  settingsMod.apply();
  settingsMod.apply();
  expect(styles.get("--font-ui")).toBe('"FontA", "Ovis Sans", sans-serif');
  settingsMod.set("uiFontFamily", '"FontB"');
  expect(styles.get("--font-ui")).toBe('"FontB", "Ovis Sans", sans-serif');
  expect(styles.get("--font-ui")).not.toContain("FontA");

  // Point 10: no telemetry requests sent
  await Bun.sleep(50);
  expect(telemetryCalls).toEqual([]);
});
