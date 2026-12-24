import { afterEach, expect, test } from "bun:test";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { TELEMETRY_COUNTERS } from "../../../packages/protocol/telemetry.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import { cameBy, NEXT_COUNTED, nextCounts } from "./next-counts.ts";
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
  expect([counts.untold(), today()]).toMatchObject([true, { narrow: null, wide: null }]);
  // a page kept from an older Ovis showed older words
  counts.told(NOTICE_VERSION - 1);
  expect(counts.untold()).toBe(true);
  counts.told(NOTICE_VERSION);
  expect(counts.untold()).toBe(false);
  counts.opened(phone, "somebody's own phone");
  cameBy(phone, "relay");
  counts.opened(phone, "mobile-pwa");
  expect(today()).toMatchObject({ narrow: { counts: {}, shown: [] }, wide: null });
  counts.used(phone, ["chat_send", "composer_attach", "secret words"], ["composer", "more secrets"]);
  counts.used(from("wide"), ["view_terminal_claude"]);
  for (const screen of [undefined, "400"]) counts.used(from(screen), ["chat_send"]);
  expect(today()).toMatchObject({ narrow: { counts: { chat_send: 1, composer_attach: 1 }, shown: ["composer"] }, wide: { counts: { view_terminal_claude: 1 }, shown: [] }, old: null });
  expect(visits).toEqual([{ surface: "mobile-pwa", ingress: "relay", next: true }]);
});

test("an answer from its card is one of Ovis, and an alert it sent or that was tapped counts as today's do", () => {
  const { counts, today } = server();
  counts.told(NOTICE_VERSION);
  counts.answering("p")(true);
  counts.answering("p")(false);
  counts.alert("delivered");
  counts.alert("opened");
  expect(today().usage).toMatchObject({ prompt_answers: 1, answers: { screen: 1 }, alerts_delivered: 1, alerts_opened: 1 });
});

test("nothing is kept once it is off, and nobody is asked where the environment forbids it", () => {
  const { counts, today } = server(), phone = from("narrow");
  counts.told(NOTICE_VERSION);
  counts.used(phone, ["chat_send"]);
  counts.off();
  counts.used(phone, ["chat_send"]);
  expect([counts.untold(), today().narrow]).toEqual([false, null]);
  for (const env of [{ OVIS_TELEMETRY: "0" }, { DO_NOT_TRACK: "1" }] as Record<string, string>[]) {
    const { counts, today } = server(env);
    counts.told(NOTICE_VERSION);
    counts.used(phone, ["chat_send"]);
    counts.opened(phone, "mobile-pwa");
    expect([counts.untold(), today().narrow]).toEqual([false, null]);
  }
});

test("every name the new client counts is one the receiver keeps", () => { expect(NEXT_COUNTED.filter((name) => !TELEMETRY_COUNTERS.includes(name))).toEqual([]); });
