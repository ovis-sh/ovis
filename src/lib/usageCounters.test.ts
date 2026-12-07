import { expect, test } from "bun:test";
import { LOCAL_MACHINE } from "../../shared/machines.ts";
import type { TelemetryCountsChange, TelemetryStatus } from "../../shared/telemetry.ts";
import { createUsageCounters } from "./usageCounters.ts";

const day = "2026-10-07";
const allowed: TelemetryStatus = {
  enabled: true,
  blocked_by_env: false,
  notice_seen: true,
  counts_generation: 3,
  next: null,
  active: {
    event: "active", day, install_id: "0b5f3c2e-8a51-4c47-9d0e-3f6a2b1c9e84",
    version: "0.5.5", os: "linux", arch: "x64", install_method: "source",
    runtime: "herdr", harnesses: [],
    usage: { surfaces: [], ingress: [], prompt_answers: 0, alerts_delivered: 0, alerts_opened: 0 },
  },
};

function counterWithStatus(status: TelemetryStatus) {
  const sent: TelemetryCountsChange[] = [];
  const counters = createUsageCounters({
    on: true,
    status: () => Promise.resolve(status),
    send: (batch) => { sent.push(batch); return Promise.resolve(null); },
    narrow: () => false,
    now: () => Date.parse(day),
    setTimer: () => () => {},
  });
  counters.heard(status);
  return { counters, sent };
}

test.each([
  ["the telemetry switch is off", { ...allowed, enabled: false }],
  ["the server is blocked by its environment", { ...allowed, blocked_by_env: true }],
  ["the notice has not been seen", { ...allowed, notice_seen: false }],
] as const)("sends no PC open way when %s", (_reason, status) => {
  const { counters, sent } = counterWithStatus(status);
  counters.countOpenWay("account_key", LOCAL_MACHINE);
  counters.flush(false);
  expect(sent).toEqual([]);
});

test("batches one count per PC open on the counted PC and none for a different PC", () => {
  const { counters, sent } = counterWithStatus(allowed);
  counters.countOpenWay("account_key", LOCAL_MACHINE);
  counters.countOpenWay("saved_pairing", LOCAL_MACHINE);
  counters.countOpenWay("saved_fallback", LOCAL_MACHINE);
  counters.countOpenWay("saved_fallback", LOCAL_MACHINE);
  counters.countOpenWay("join", LOCAL_MACHINE);
  counters.countOpenWay("join", "other-pc");
  counters.flush(false);

  expect(sent).toEqual([{
    width: "wide", day, generation: 3, shown: [],
    add: { open_by_account_key: 1, open_by_saved_pairing: 1, open_by_saved_fallback: 2, open_by_join: 1 },
  }]);
});
