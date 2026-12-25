import { afterEach, beforeEach, expect, it } from "bun:test";

const store = new Map<string, string>();
const styles = new Map<string, string>();
const dataset: Record<string, string> = {};
const listeners = new Map<string, Set<() => void>>();

Object.assign(globalThis, {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  },
  CSS: { supports: () => true },
  location: { href: "http://127.0.0.1/next/settings", pathname: "/next/settings", hash: "", search: "", origin: "http://127.0.0.1", protocol: "http:" },
  navigator: { language: "en-US", userAgent: "Bun", platform: "Linux x86_64", maxTouchPoints: 0 },
  getComputedStyle: () => ({ fontFamily: "sans-serif", getPropertyValue: () => "#111316" }),
  document: {
    documentElement: {
      dataset,
      style: {
        setProperty: (p: string, v: string) => { styles.set(p, v); },
        removeProperty: (p: string) => { styles.delete(p); },
      },
    },
    body: {},
    querySelector: () => null,
    adoptedStyleSheets: [],
    addEventListener() {},
    removeEventListener() {},
  },
  window: globalThis,
  addEventListener: (ev: string, fn: () => void) => { (listeners.get(ev) ?? listeners.set(ev, new Set()).get(ev)!).add(fn); },
  removeEventListener: (ev: string, fn: () => void) => { listeners.get(ev)?.delete(fn); },
  dispatchEvent: () => true,
  performance: { getEntriesByType: () => [], now: () => 0 },
});

const settingsMod = await import("./settings.ts");
const syncMod = await import("./settings-sync.ts");
const chatMod = await import("./chat/settings.ts");
const termMod = await import("./terminal/settings.ts");

const realFetch = globalThis.fetch;

beforeEach(() => {
  store.clear();
  styles.clear();
  for (const k of Object.keys(dataset)) delete dataset[k];
  for (const k of Object.keys(settingsMod.all)) delete settingsMod.all[k];
  for (const k of Object.keys(settingsMod.heard)) delete settingsMod.heard[k];
  settingsMod.said.byPc = {};
  globalThis.fetch = (async () => new Response(JSON.stringify({ revision: 1, settings: {}, fonts: [] }), { status: 200 })) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

it("set() writes exact old-client storage keys, updates live getters, and applies CSS variables", () => {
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
});

it("keeps alertDone independent from alertInput and respects separate alert filters", () => {
  expect(settingsMod.alertsOf.question).toBe(true);
  expect(settingsMod.alertsOf.done).toBe("long");

  settingsMod.set("alertDone", "always");
  expect(settingsMod.alertsOf.done).toBe("always");
  expect(settingsMod.alertsOf.question).toBe(true);

  settingsMod.set("alertFilters", { permission: false, workers: true });
  expect(settingsMod.alertsOf.permission).toBe(false);
  expect(settingsMod.alertsOf.workers).toBe(true);
  expect(settingsMod.alertsOf.question).toBe(true);
});

it("blocks shared setting edits on watch-only PCs without sending PUT", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(`${init?.method ?? "GET"} ${url}`);
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;

  settingsMod.set("theme", "light", { address: "", watch: true });
  await Bun.sleep(10);
  expect(settingsMod.settings.theme).toBeNull();
  expect(calls.some((c) => c.startsWith("PUT"))).toBe(false);
});

it("changedReading() emits only allowlisted names and fixed words, never personal text", async () => {
  settingsMod.set("theme", "light");
  settingsMod.set("darkTheme", "amber");
  settingsMod.set("quickReplies", ["my secret api key"]);
  settingsMod.set("uiFontFamily", "MyPrivateFont");
  settingsMod.set("terminalWheelSpeed", 5);
  settingsMod.set("terminalScrollbackMb", 20);

  const reading = syncMod.changedReading(false);
  expect(reading.theme).toBe("light");
  expect(reading.darkTheme).toBe("amber");
  expect(reading.quickReplies).toBeNull();
  expect(reading.uiFontFamily).toBeNull();
  expect(reading.terminalWheelSpeed).toBe("4_to_6");
  expect(reading.terminalScrollbackMb).toBe("20_mb");
  expect(JSON.stringify(reading)).not.toContain("secret");
  expect(JSON.stringify(reading)).not.toContain("MyPrivateFont");
  await Bun.sleep(10);
});
