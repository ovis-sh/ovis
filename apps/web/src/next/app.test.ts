import { afterAll, expect, it, jest } from "bun:test";
import type { Way } from "../../../../next/client/way.ts";
import type { Entity } from "../../../../next/protocol/v1.ts";
// before there is a location here: with one it is of a page
import "../lib/newScreens.ts";

const given = globalThis as unknown as Record<string, unknown>, names = ["Capacitor", "document", "localStorage", "navigator", "location", "ovisWay", "fetch"], before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterAll(() => { for (const [name, was] of before) { delete given[name]; if (was) Object.defineProperty(globalThis, name, was); } });

const plugin = (name: string, ...methods: string[]) => ({ name, methods: methods.map((name) => ({ name })) });
const stand = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };

it("saves a file, and pastes and copies, through the app, on a page that a PC serves itself", async () => {
  const asked: [string, unknown][] = [];
  const answers: Record<string, unknown> = { saveFile: { saved: "downloads" }, readText: { text: "ls -la" }, read: { image: { type: "image/png", data: btoa("a picture") } } };
  stand("document", { hidden: true, addEventListener: () => {}, activeElement: null });
  stand("localStorage", { getItem: () => null, setItem: () => {} });
  stand("location", new URL("http://10.0.0.2:7317/next/pane/p"));
  // as on a plain address: the WebView has no clipboard
  stand("navigator", { userAgent: "Android", languages: ["en"], maxTouchPoints: 5, userActivation: { isActive: true } });
  stand("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android", PluginHeaders: [plugin("OvisClipboard", "readText", "writeText", "read"), plugin("OvisSave", "saveFile")],
    nativePromise: async (plugin: string, method: string, options: unknown) => { asked.push([`${plugin}.${method}`, options]); return answers[method] ?? {}; } });
  // anew, as another test may have loaded it for a browser
  await import(`./served.ts?${"app"}`);
  const way = (given["ovisWay"] as (browsers: Way) => Way)({ home: "/next", served: true, page: null, openSocket: () => { throw new Error("no socket"); }, today: () => "/",
    fetch: async (url) => url.includes("path=gone") ? new Response(null, { status: 404 }) : new Response("one\n") });
  expect(await way.download!("/v1/panes/p/files?path=%2Fshop%2Fa.txt&download=")).toBe("saved");
  expect(asked.pop()).toEqual(["OvisSave.saveFile", expect.objectContaining({ name: "a.txt", data: btoa("one\n") })]);
  expect(await way.download!("/v1/panes/p/files?path=gone")).toBe("failed");
  const deadline = Date.now() + 10_000;
  while (!("clipboard" in navigator)) { if (Date.now() > deadline) throw new Error("It has no clipboard"); await Bun.sleep(25); }
  await navigator.clipboard.writeText("mine");
  expect(asked.pop()).toEqual(["OvisClipboard.writeText", { text: "mine" }]);
  expect(await navigator.clipboard.readText()).toBe("ls -la");
  const [item] = await navigator.clipboard.read();
  expect([item!.types, await (await item!.getType("image/png")).text()]).toEqual([["image/png"], "a picture"]);
  // an iPhone has no sheet on a plain address, and a link would leave the page
  let links = 0;
  stand("document", { hidden: true, addEventListener: () => {}, createElement: () => { links++; return { click: () => {} }; } });
  stand("Capacitor", { isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [] });
  expect([await way.download!("/v1/panes/p/files?path=%2Fshop%2Fa.txt&download="), links]).toEqual(["failed", 0]);
  // before iOS 16.4 the app's could not be read: the browser's stays
  const { useAppsClipboard } = await import("./app.ts"), own = {};
  stand("Capacitor", { isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [plugin("OvisClipboard", "readText", "writeText", "read")] });
  stand("navigator", { userAgent: "iPhone", languages: ["en"], clipboard: own });
  useAppsClipboard();
  expect(navigator.clipboard as unknown).toBe(own);
});

it("keeps the app's alerts at the PC, takes away what is over, and tells the app which PC it is", async () => {
  // told in the test before: the page is as it was opened
  const { appHears, lookAfterAlerts } = await import("./app.ts");
  jest.useFakeTimers();
  // somebody looks at it, and turned them on
  stand("document", { hidden: false, addEventListener: () => {}, activeElement: null, querySelector: () => null });
  stand("localStorage", { getItem: (key: string) => key === "ovis:settings" ? JSON.stringify({ alertsOn: true }) : null, setItem: () => {}, removeItem: () => {} });
  const asked: string[] = [], sent: string[] = [];
  let up = [{ id: "answered", pane_id: "p", machine_id: null, kind: "input" }, { id: "asks", pane_id: "p", machine_id: "tower", kind: "input" }];
  const app = { isNativePlatform: () => true, getPlatform: () => "android", PluginHeaders: [plugin("OvisPush", "checkPermissions", "subscribe", "getSubscription", "listAlerts", "dismiss"), plugin("HerdrShell", "identify")],
    nativePromise: async (name: string, method: string, given: { ids?: string[]; server_id?: string }) => {
      asked.push(`${name}.${method} ${given?.server_id ?? given?.ids?.join() ?? ""}`.trim());
      if (method === "listAlerts") return { alerts: up };
      if (method === "dismiss") up = up.filter(({ id }) => !given.ids!.includes(id));
      if (method === "checkPermissions") return { notifications: "granted" };
      return method === "subscribe" ? { subscription: { endpoint: "https://push.test/new", keys: { p256dh: "a", auth: "b" } } } : {};
    } };
  stand("Capacitor", app);
  stand("fetch", async (url: string, init?: RequestInit) => { sent.push(`${init?.method ?? "GET"} ${url}`); return Response.json({ public_key: "key", ok: true }); });
  const pane = (status: string): [string, Entity] => ["pane:p", { kind: "pane", id: "p", status, agent: null, title: "p", folder: "/" } as unknown as Entity], pc = ["pc", { kind: "pc", name: "Studio", server: "s1", version: "1" } as unknown as Entity] as const;
  lookAfterAlerts();
  appHears([{ address: "", connection: "live", entities: new Map([pc, pane("working")]) }, { address: "/pc/tower", connection: "live", entities: new Map([pc, pane("blocked")]) }]);
  expect(asked).toEqual(["HerdrShell.identify s1"]);
  jest.advanceTimersByTime(5_000);
  jest.useRealTimers();
  const deadline = Date.now() + 10_000;
  while (up.length > 1 || !sent.some((one) => one.startsWith("POST"))) { if (Date.now() > deadline) throw new Error("It did not get there"); await Bun.sleep(25); }
  expect(up.map(({ id }) => id)).toEqual(["asks"]);
  expect(asked).toContain("OvisPush.subscribe");
  expect(sent.filter((one) => one.startsWith("POST"))).toEqual(["POST /api/push/subscribe"]);
  // the address leads to another Ovis now, one that the relay does not know: the app lets go of the ID it kept
  appHears([{ address: "", connection: "live", entities: new Map([["pc", { kind: "pc", name: "Attic", version: "1" } as unknown as Entity]]) }]);
  expect(asked).toContain("HerdrShell.identify");
});
