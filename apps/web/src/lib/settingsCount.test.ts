import { describe, expect, test } from "bun:test";
import { SETTINGS_LIST } from "../../../../packages/protocol/telemetry-notice.ts";
import type { TelemetrySettingsReading } from "../../../../packages/protocol/telemetry-settings.ts";
import type { TelemetryStatus } from "../../../../packages/protocol/telemetry.ts";
import { createSettingsCount, OPENED_MS, SETTLED_MS } from "./settingsCount.ts";

const allowed: TelemetryStatus = {
  enabled: true, blocked_by_env: false, notice_seen: true, counts_generation: 3, settings_list: SETTINGS_LIST, next: null,
  active: {
    event: "active", day: "2026-10-07", install_id: "0b5f3c2e-8a51-4c47-9d0e-3f6a2b1c9e84", version: "0.6.0", os: "linux", arch: "x64", install_method: "source",
    runtime: "herdr", harnesses: [], usage: { surfaces: [], ingress: [], prompt_answers: 0, alerts_delivered: 0, alerts_opened: 0 },
  },
};
type Changed = TelemetrySettingsReading["changed"];

/** one tab, its clock and its timers, and what it told its server */
function tab(options: { reloaded?: boolean; openedDay?: string; status?: TelemetryStatus | null; fail?: () => unknown } = {}) {
  let now = Date.parse("2026-10-07T12:00:00Z");
  let timers: { at: number; fn: () => void }[] = [];
  let changed: Changed = {};
  let visible = true;
  let openedDay = options.openedDay ?? null;
  let device: string | null = null;
  const sent: TelemetrySettingsReading[] = [];
  const answers: Promise<unknown>[] = [];
  const count = createSettingsCount({
    on: true,
    send: (reading) => {
      sent.push(reading);
      const error = options.fail?.();
      const answer = error === undefined ? Promise.resolve(null) : Promise.reject(error as Error);
      answers.push(answer);
      return answer;
    },
    device: () => device ??= "a".repeat(32),
    forgetDevice: () => { device = null; },
    kind: () => "phone",
    visible: () => visible,
    openedDay: { read: () => openedDay, write: (day) => { openedDay = day; } },
    now: () => now,
    setTimer: (fn, ms) => { const timer = { at: now + ms, fn }; timers.push(timer); return () => { timers = timers.filter((other) => other !== timer); }; },
  });
  const pass = (ms: number): void => {
    const until = now + ms;
    for (;;) {
      const next = timers.filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((other) => other !== next);
      now = next.at;
      next.fn();
    }
    now = until;
  };
  if (options.status !== null) count.heard(options.status ?? allowed);
  count.start(() => changed, options.reloaded === true);
  return {
    count, sent, pass,
    /** the server's answers so far, heard by the page */
    answered: () => Promise.allSettled(answers),
    set(next: Changed) { changed = next; count.changed(); },
    show(on: boolean) { visible = on; if (on) count.opened(); else count.left(); },
    device: () => device,
    told: () => sent.map(({ opened, changed: values }) => [opened, values]),
  };
}

describe("when a page tells its server which settings are changed", () => {
  test("tells the values it was opened with, once, after it was looked at for a moment", () => {
    const page = tab();
    page.pass(OPENED_MS - 1);
    expect(page.sent).toEqual([]);
    page.pass(1);
    expect(page.sent).toEqual([{ list: SETTINGS_LIST, device: "a".repeat(32), kind: "phone", opened: true, changed: {}, generation: 3 }]);
    page.show(false);
    page.show(true);
    page.pass(SETTLED_MS);
    expect(page.sent).toHaveLength(1);
  });

  test("a page looked at for less than that was not opened", () => {
    const page = tab();
    page.pass(1_000);
    page.show(false);
    page.pass(OPENED_MS);
    expect(page.told()).toEqual([[false, {}]]);
  });

  test("a change that is taken back within a minute is never told", () => {
    const page = tab();
    page.pass(OPENED_MS);
    page.set({ wrapCode: null });
    page.pass(30_000);
    page.set({});
    page.pass(10 * SETTLED_MS);
    expect(page.told()).toEqual([[true, {}]]);
  });

  test("a change that stands is told as a change, and counts as opened with it only at the next opening", () => {
    const page = tab();
    page.pass(OPENED_MS);
    page.set({ chatWidth: "wide" });
    page.pass(SETTLED_MS);
    expect(page.told()).toEqual([[true, {}], [false, { chatWidth: "wide" }]]);
    page.show(false);
    page.pass(60 * 60_000);
    page.show(true);
    page.pass(OPENED_MS);
    expect(page.told().at(-1)).toEqual([true, { chatWidth: "wide" }]);
  });

  test("opened again within the minute, it is told with the values from before the change", () => {
    const page = tab();
    page.pass(OPENED_MS);
    page.set({ chatWidth: "wide" });
    page.pass(1_000);
    page.show(false);
    page.pass(1_000);
    page.show(true);
    page.pass(OPENED_MS);
    expect(page.told()).toEqual([[true, {}]]);
  });

  test("a page left open over night is opened again by its first press of the day, not by the night", () => {
    const page = tab();
    page.set({ wrapCode: null });
    page.pass(24 * 60 * 60_000);
    const before = page.sent.length;
    page.count.touched();
    page.count.touched();
    page.pass(OPENED_MS);
    expect(page.told().slice(before)).toEqual([[true, { wrapCode: null }]]);
  });

  test("a reload is not an opening of a day it already had", () => {
    const page = tab({ reloaded: true, openedDay: "2026-10-07" });
    page.pass(OPENED_MS);
    page.count.touched();
    page.pass(OPENED_MS);
    expect(page.told()).toEqual([[false, {}]]);
  });

  test("tells nothing before the server's word, while off, blocked or before the notice, and nothing to a server of another list", () => {
    const { settings_list: _none, ...older } = allowed;
    const no: (TelemetryStatus | null)[] = [null, { ...allowed, enabled: false }, { ...allowed, blocked_by_env: true }, { ...allowed, notice_seen: false }, { ...allowed, settings_list: SETTINGS_LIST + 1 }, older];
    for (const status of no) {
      const page = tab({ status });
      page.set({ wrapCode: null });
      page.pass(10 * SETTLED_MS);
      expect(page.sent).toEqual([]);
      expect(page.device()).toBeNull();
    }
  });

  test("tells what it holds once the notice was seen, as an app opened with it", () => {
    const page = tab({ status: { ...allowed, notice_seen: false } });
    page.pass(SETTLED_MS);
    page.count.heard(allowed);
    page.pass(OPENED_MS);
    expect(page.told()).toEqual([[true, {}]]);
  });

  test("turned off, the device's key goes, and nothing is told until the counts are on again", () => {
    const page = tab();
    page.pass(OPENED_MS);
    expect(page.device()).not.toBeNull();
    page.count.heard({ ...allowed, enabled: false, counts_generation: 4 });
    expect(page.device()).toBeNull();
    page.set({ wrapCode: null });
    page.pass(10 * SETTLED_MS);
    // a late answer from before the off turns nothing on
    page.count.heard(allowed);
    page.pass(10 * SETTLED_MS);
    expect(page.sent).toHaveLength(1);
    page.count.heard({ ...allowed, counts_generation: 5 });
    page.pass(OPENED_MS);
    expect(page.sent.slice(1)).toEqual([expect.objectContaining({ generation: 5, opened: true, changed: { wrapCode: null } })]);
  });

  test("a reading that was lost is told again a few times, and one refused is not", async () => {
    const lost = tab({ fail: () => new Error("offline") });
    lost.pass(OPENED_MS);
    for (let turn = 0; turn < 10; turn++) { await lost.answered(); lost.pass(SETTLED_MS); }
    expect(lost.sent).toHaveLength(4);
    expect(lost.sent.every(({ opened }) => opened)).toBe(true);
    const refused = tab({ fail: () => Object.assign(new Error("watch only"), { status: 403 }) });
    refused.pass(OPENED_MS);
    for (let turn = 0; turn < 10; turn++) { await refused.answered(); refused.pass(SETTLED_MS); }
    refused.set({ wrapCode: null });
    refused.pass(SETTLED_MS);
    expect(refused.sent).toHaveLength(1);
  });
});
