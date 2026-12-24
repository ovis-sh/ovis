import { afterEach, expect, test } from "bun:test";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { TELEMETRY_COUNTERS, TELEMETRY_HARNESSES } from "../../../packages/protocol/telemetry.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import { createNext } from "../../../next/server/index.ts";
import type { Runtime } from "../../../next/server/runtime.ts";
import { cameBy, NEXT_AGENTS, NEXT_COUNTED, nextCounts } from "./next-counts.ts";
import { Telemetry } from "./telemetry.ts";
import type { TelemetryVisit } from "./telemetry-records.ts";

const newDir = tempFolders("next-counts-");
afterEach(newDir.removeAll);

const from = (screen?: string): Request => new Request("http://pc/v1/x", { method: "POST", headers: screen === undefined ? {} : { "x-ovis-screen": screen } });
function server(env: Record<string, string> = {}) {
  const visits: TelemetryVisit[] = [];
  const telemetry = new Telemetry({
    stateDir: newDir(), version: "0.6.0", env, previousVersion: () => null, countsOn: true, setTimer: () => ({ clear() {} }),
    fetch: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
  });
  const today = () => { telemetry.next.narrow.flush(); telemetry.next.wide.flush(); const { counts, active } = telemetry.status(); return { narrow: counts?.next_narrow, wide: counts?.next_wide, old: counts?.narrow, usage: active.usage }; };
  return { counts: nextCounts(telemetry, (visit) => { visits.push(visit); }), today, visits };
}

test("the new client's uses are counted by the width of the screen that says so, once its notice was seen", () => {
  const { counts, today, visits } = server(), phone = from("narrow");
  counts.used(phone, ["chat_send"]);
  expect([counts.now().untold, today()]).toMatchObject([true, { narrow: null, wide: null }]);
  // a page kept from an older Ovis showed older words
  counts.told(NOTICE_VERSION - 1);
  expect(counts.now().untold).toBe(true);
  counts.told(NOTICE_VERSION);
  expect(counts.now().untold).toBe(false);
  counts.opened(phone, "somebody's own phone");
  cameBy(phone, "relay");
  counts.opened(phone, "mobile-pwa");
  expect(today()).toMatchObject({ narrow: { counts: {}, shown: [] }, wide: null });
  counts.used(phone, ["chat_send", "composer_attach", "chat_send", "chat_send", "secret words"], ["composer", "mcp", "more secrets"]);
  counts.used(from("wide"), ["view_terminal_claude"]);
  for (const screen of [undefined, "400"]) counts.used(from(screen), ["chat_send"]);
  expect(today()).toMatchObject({ narrow: { counts: { chat_send: 2, composer_attach: 1 }, shown: ["composer"] }, wide: { counts: { view_terminal_claude: 1 }, shown: [] }, old: null });
  expect(visits).toEqual([{ surface: "mobile-pwa", ingress: "relay", next: true }]);
});

test("an answer from its card is one of Ovis, and an alert it sent or that was tapped counts as today's do", () => {
  const { counts, today } = server();
  counts.told(NOTICE_VERSION);
  counts.answering("p")(true);
  counts.answering("p")(false);
  const since = counts.now().since!;
  counts.alert("delivered", since);
  counts.alert("opened", since);
  counts.alert("opened", since + 1);
  expect(today().usage).toMatchObject({ prompt_answers: 1, answers: { screen: 1 }, alerts_delivered: 1, alerts_opened: 1 });
});

test("a page tells its own presses, and none from before the counts were turned off; a device that may only watch, that it opened Ovis", async () => {
  const { counts, today, visits } = server(), none = (): never => { throw new Error("only the counts"); };
  const runtime: Runtime = { kind: "herdr", read: none, state: none, screen: none, history: none, type: none, running: none, open: none, change: none, watched: none, seen: none };
  const next = createNext(runtime, null, { usage: () => false, hidden: () => new Set(), order: () => [], kept: [], access: () => "all", muted: () => false, finish: () => undefined, typed: () => {}, seen: () => {}, server: () => undefined, others: () => [], ask: none, counts });
  const tell = async (body: object, drives = true): Promise<unknown> => (await next.fetch(new Request("http://pc/v1/counts", { method: "POST", headers: { "x-ovis-screen": "narrow" }, body: JSON.stringify(body) }), undefined, null, drives))!.json();
  expect(await tell({ opened: "mobile-pwa" })).toEqual({ untold: true, since: null });
  expect(visits).toEqual([]);
  const { since } = await tell({ opened: "mobile-pwa", used: ["usage_open", "usage_open", "usage_open", "to_next"], seen: NOTICE_VERSION }) as { since: number };
  expect(visits).toHaveLength(1);
  // the server knows itself what was sent and what agents did
  await tell({ since, used: ["usage_open", "view_chat_claude", "chat_send", "sdk_call"] });
  await tell({ since: since + 1, used: ["to_next"] });
  await tell({ used: ["to_next"] });
  expect(today().narrow?.counts).toEqual({ usage_open: 1, view_chat_claude: 1 });
  visits.length = 0;
  expect(await tell({ since, opened: "browser", used: ["to_next"] }, false)).toEqual({ untold: false, since: null });
  expect(await tell({ off: true }, false)).toMatchObject({ error: { code: "read_only" } });
  expect([visits.length, today().narrow?.counts]).toEqual([1, { usage_open: 1, view_chat_claude: 1 }]);
  expect(await tell({ off: true })).toEqual({ untold: false, since: null });
});

test("nothing is kept once it is off, and nobody is asked where the environment forbids it", () => {
  const { counts, today } = server(), phone = from("narrow");
  counts.told(NOTICE_VERSION);
  counts.used(phone, ["chat_send"]);
  counts.off();
  counts.used(phone, ["chat_send"]);
  expect([counts.now().untold, today().narrow]).toEqual([false, null]);
  for (const env of [{ OVIS_TELEMETRY: "0" }, { DO_NOT_TRACK: "1" }] as Record<string, string>[]) {
    const { counts, today } = server(env);
    counts.told(NOTICE_VERSION);
    counts.used(phone, ["chat_send"]);
    counts.opened(phone, "mobile-pwa");
    expect([counts.now(), today().narrow]).toEqual([{ untold: false, since: null }, null]);
  }
});

test("every name the new client counts is one the receiver keeps, and it knows the same agents", () => {
  expect(NEXT_COUNTED.filter((name) => !TELEMETRY_COUNTERS.includes(name))).toEqual([]);
  expect(TELEMETRY_HARNESSES.filter((name) => !NEXT_AGENTS.includes(name))).toEqual(["other"]);
});
