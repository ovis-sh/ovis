import { afterAll, expect, it } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { settingsPage } from "./settings.fixture.ts";

const page = settingsPage(), realFetch = globalThis.fetch;
// taken.ts reads performance.getEntriesByType at import time and paint() fetches palettes.css
Object.assign(globalThis, {
  performance: globalThis.performance ?? { getEntriesByType: () => [], now: () => 0 },
  fetch: (async () => new Response("", { status: 200 })) as unknown as typeof fetch,
});
const { all, notifySettings, said, settings } = await import("./settings.ts");
const { isSharedOrder, keepOrder, orderNow } = await import("./agent-order.ts");
const { take } = await import("./taken.ts");
afterAll(() => { globalThis.fetch = realFetch; page.restore(); });

function reset(record: Record<string, unknown> = {}, others: Record<string, unknown> = {}, pc: Record<string, unknown> = {}): void {
  page.store.clear();
  for (const key of Object.keys(all)) Reflect.deleteProperty(all, key);
  Object.assign(all, record);
  if (Object.keys(record).length > 0) page.store.set("ovis:settings", JSON.stringify(record));
  for (const [key, value] of Object.entries(others)) page.store.set(key, JSON.stringify(value));
  said.byPc = pc;
  notifySettings();
}

it("preserves 0.5 agentOrder (including waiting) until overridden locally, and syncs shared orders without clobbering device-only ones (#9039)", () => {
  const shared = fc.constantFrom("waiting", "workspace", "activity");
  const localBy = fc.constantFrom("state", "workspace", "waiting", "activity", "name");
  const source = fc.constantFrom("local", "pc");

  fc.assert(fc.property(shared, source, fc.boolean(), (order, from, grouped) => {
    const others = grouped ? { "ovis:agent-groups": true } : {};
    if (from === "local") reset({ agentOrder: order }, others);
    else { reset({}, others); take({ agentOrder: order }); }
    expect(orderNow().by).toBe(grouped ? "state" : order);
  }), {
    examples: [
      ["waiting", "local", false],
      ["waiting", "pc", false],
      ["waiting", "local", true],
    ],
  });

  fc.assert(fc.property(localBy, shared, shared, (current, prior, incoming) => {
    fc.pre(prior !== incoming);
    reset({ agentOrder: isSharedOrder(current) ? current : prior });
    keepOrder({ by: current, within: "wait", reverse: true });
    take({ agentOrder: incoming });
    const now = orderNow();
    expect(now.by).toBe(isSharedOrder(current) ? incoming : current);
    expect([now.within, now.reverse]).toEqual(["wait", true]);
  }), {
    examples: [
      ["waiting", "waiting", "workspace"],
      ["workspace", "workspace", "waiting"],
      ["state", "waiting", "workspace"],
      ["name", "waiting", "activity"],
    ],
  });

  // An unchanged PC agentOrder on connect must not clobber a local 0.6 choice made before agentOrder synced.
  reset({ agentOrder: "waiting" });
  keepOrder({ by: "workspace", within: "recent", reverse: false });
  take({ agentOrder: "waiting" });
  expect(orderNow().by).toBe("workspace");

  reset();
  expect(orderNow()).toEqual({ by: "state", within: "recent", reverse: false });
});

it("carries over 0.5 fileOpen until ovis:file-open is chosen explicitly (#9039)", () => {
  const legacy = fc.constantFrom(undefined, "popup", "split");
  const own = fc.constantFrom(null, "popup", "split");

  fc.assert(fc.property(legacy, own, (oldChoice, newChoice) => {
    const record = oldChoice === undefined ? {} : { fileOpen: oldChoice };
    const others = newChoice === null ? {} : { "ovis:file-open": newChoice };
    reset(record, others);
    expect(settings.opensLarge).toBe(newChoice !== null ? newChoice === "popup" : oldChoice === "popup");
  }), {
    examples: [
      ["popup", null],
      ["popup", "split"],
      ["split", null],
      [undefined, null],
    ],
  });
});

it("keeps 0.5 local web links opening in a new tab unless explicitly set to panel (#9039)", () => {
  const choice = fc.constantFrom(undefined, "tab", "panel");
  const legacyMarker = fc.constantFrom("none", "palette", "fileOpen", "both");

  fc.assert(fc.property(choice, legacyMarker, (webLinks, marker) => {
    const record: Record<string, unknown> = {};
    if (webLinks !== undefined) record["webLinks"] = webLinks;
    if (marker === "palette" || marker === "both") record["palette"] = "amber";
    if (marker === "fileOpen" || marker === "both") record["fileOpen"] = "popup";
    reset(record);
    const expected = webLinks ?? (marker === "none" ? "panel" : "tab");
    expect(settings.webLinks).toBe(expected);
  }), {
    examples: [
      ["tab", "none"],
      [undefined, "palette"],
      [undefined, "fileOpen"],
      ["panel", "both"],
      [undefined, "none"],
    ],
  });
});
