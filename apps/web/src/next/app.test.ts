import { afterAll, expect, it } from "bun:test";
import type { Way } from "../../../../next/client/way.ts";
// before there is a location here: with one it is of a page
import "../lib/newScreens.ts";

const given = globalThis as unknown as Record<string, unknown>, names = ["Capacitor", "document", "localStorage", "navigator", "location", "ovisWay"], before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterAll(() => { for (const [name, was] of before) { delete given[name]; if (was) Object.defineProperty(globalThis, name, was); } });

it("saves a file, and pastes and copies, through the app, on a page that a PC serves itself", async () => {
  const asked: [string, unknown][] = [], plugin = (name: string, ...methods: string[]) => ({ name, methods: methods.map((name) => ({ name })) });
  const answers: Record<string, unknown> = { saveFile: { saved: "downloads" }, readText: { text: "ls -la" }, read: { image: { type: "image/png", data: btoa("a picture") } } };
  const stand = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
  stand("document", { hidden: true, addEventListener: () => {}, activeElement: null });
  stand("localStorage", { getItem: () => null, setItem: () => {} });
  stand("location", new URL("http://10.0.0.2:7317/next/pane/p"));
  // as on a plain address: the WebView has no clipboard
  stand("navigator", { userAgent: "Android", maxTouchPoints: 5, userActivation: { isActive: true } });
  stand("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android", PluginHeaders: [plugin("OvisClipboard", "readText", "writeText", "read"), plugin("OvisSave", "saveFile")],
    nativePromise: async (plugin: string, method: string, options: unknown) => { asked.push([`${plugin}.${method}`, options]); return answers[method] ?? {}; } });
  // anew, as another test may have loaded it for a browser
  await import(`./served.ts?${"app"}`);
  const way = (given["ovisWay"] as (browsers: Way) => Way)({ home: "/next", served: true, page: null, drawsIn: "/v1/page", openSocket: () => { throw new Error("no socket"); }, today: () => "/",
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
  stand("navigator", { userAgent: "iPhone", clipboard: own });
  useAppsClipboard();
  expect(navigator.clipboard as unknown).toBe(own);
});
