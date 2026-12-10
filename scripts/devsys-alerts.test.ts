import { describe, expect, it } from "bun:test";
import { judge, readConfig, type Observation, type QueuedJob } from "./devsys-alerts.ts";

const config = readConfig();
const now = new Date("2026-12-11T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const quiet: Observation = {
  main: { conclusion: "success", attempt: 1, url: "https://github.com/ovis-sh/ovis/actions/runs/1", sha: "a".repeat(40) },
  runners: [{ name: "vm-1", status: "online" }],
  queued: [],
};
const job = (minutes: number, labels: string[], runMinutes = minutes): QueuedJob => ({
  name: "Fast checks", url: "https://github.com/ovis-sh/ovis/actions/runs/2/job/3", labels, createdAt: ago(minutes), runCreatedAt: ago(runMinutes),
});
const ids = (seen: Observation, offlineSince: Record<string, string> = {}) => judge(config, seen, { offlineSince }, now).firing.map((alert) => alert.id);

describe("devsys alerts", () => {
  it("lists the three alerts in the order the script judges them", () => {
    expect(config.alerts.map((alert) => alert.id)).toEqual(["main-red-after-rerun", "runner-offline", "queue-wait"]);
  });

  it("fires nothing on a quiet repository", () => {
    expect(ids(quiet)).toEqual([]);
  });

  it("fires when main's newest run failed again after its rerun, not on a first failure", () => {
    expect(ids({ ...quiet, main: { ...quiet.main!, conclusion: "failure", attempt: 2 } })).toEqual(["main-red-after-rerun"]);
    expect(ids({ ...quiet, main: { ...quiet.main!, conclusion: "failure", attempt: 1 } })).toEqual([]);
    expect(ids({ ...quiet, main: { ...quiet.main!, conclusion: "cancelled", attempt: 3 } })).toEqual([]);
    expect(ids({ ...quiet, main: null })).toEqual([]);
  });

  it("fires for a runner offline 15 minutes by the state's first sighting, and keeps that sighting", () => {
    const seen = { ...quiet, runners: [{ name: "vm-1", status: "offline" }] };
    expect(ids(seen, { "vm-1": ago(15) })).toEqual(["runner-offline"]);
    expect(ids(seen, { "vm-1": ago(14) })).toEqual([]);
    const first = judge(config, seen, { offlineSince: {} }, now);
    expect(first.firing).toEqual([]);
    expect(first.state.offlineSince).toEqual({ "vm-1": now.toISOString() });
    expect(judge(config, quiet, { offlineSince: { "vm-1": ago(60) } }, now).state.offlineSince).toEqual({});
  });

  it("fires once per runner kind for jobs waiting over 10 minutes, naming the oldest", () => {
    const fired = judge(config, { ...quiet, queued: [job(11, ["self-hosted", "ovis-linux"]), job(30, ["self-hosted", "ovis-linux"]), job(12, ["ubuntu-24.04"])] }, { offlineSince: {} }, now).firing;
    expect(fired.map((alert) => alert.id)).toEqual(["queue-wait", "queue-wait"]);
    expect(fired[0]!.detail).toContain("2 self-hosted job(s)");
    expect(fired[0]!.detail).toContain("for 30 minutes");
    expect(fired[1]!.detail).toContain("1 hosted job(s)");
    expect(fired[1]!.fix).toBe(config.alerts[2].fix);
  });

  it("leaves a 10-minute wait and a run older than the window alone", () => {
    expect(ids({ ...quiet, queued: [job(10, ["self-hosted"])] })).toEqual([]);
    expect(ids({ ...quiet, queued: [job(20, ["self-hosted"], 6 * 60 + 1)] })).toEqual([]);
    expect(ids({ ...quiet, queued: [job(20, ["self-hosted"], 6 * 60)] })).toEqual(["queue-wait"]);
  });
});
