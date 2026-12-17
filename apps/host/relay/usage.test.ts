import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RelayUsageLog, USAGE_SAVE_MS } from "./usage.ts";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const step of cleanup.splice(0).reverse()) step(); });

/**
 * A PC's state folder with its clock and its one pending save, both moved by hand. The clock starts at noon of
 * 10 December 2026 by the PC's own calendar, whatever time zone the test runs in.
 */
function pc() {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-relay-usage-"));
  cleanup.push(() => rmSync(stateDir, { recursive: true, force: true }));
  let now = new Date(2026, 11, 10, 12).getTime();
  const pending: { run: () => void; ms: number }[] = [];
  return {
    stateDir, file: join(stateDir, "relay", "usage.json"),
    pending,
    open: () => new RelayUsageLog({
      stateDir, now: () => now,
      setTimeout: (run, ms) => {
        const save = { run, ms };
        pending.push(save);
        return () => { if (pending.includes(save)) pending.splice(pending.indexOf(save), 1); };
      },
    }),
    day(day: number, hour = 12) { now = new Date(2026, 11, day, hour).getTime(); },
    later(ms: number) { now += ms; },
    due() { pending.shift()!.run(); },
    write(text: string) { mkdirSync(join(stateDir, "relay"), { recursive: true }); writeFileSync(join(stateDir, "relay", "usage.json"), text); },
  };
}

const quiet = () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanup.push(() => said.mockRestore());
  return said;
};

it("sums the run, the PC's own day so far, and that day with the six before it", () => {
  const p = pc();
  const log = p.open();
  log.count("sent", 1);
  log.count("received", 2);
  p.day(11);
  log.count("sent", 10);
  log.count("received", 20);
  p.day(16, 23);
  log.count("sent", 100);
  p.day(17, 0);
  log.count("sent", 1000);
  log.count("received", 2000);
  expect(log.read()).toEqual({
    session: { seconds: 6.5 * 86_400, sent: 1111, received: 2022 },
    today: { sent: 1000, received: 2000 },
    last_7_days: { sent: 1110, received: 2020 },
  });
});

it("keeps the days across a restart and starts the run's own count again", () => {
  const p = pc();
  const first = p.open();
  first.count("sent", 5);
  first.count("received", 7);
  first.flush();
  p.later(90_000);
  const second = p.open();
  second.count("sent", 1);
  expect(second.read()).toEqual({ session: { seconds: 0, sent: 1, received: 0 }, today: { sent: 6, received: 7 }, last_7_days: { sent: 6, received: 7 } });
});

it("saves what it counted 30 s after the first count not saved yet, and at once when it is told to", () => {
  const p = pc();
  const log = p.open();
  log.count("sent", 5);
  log.count("received", 6);
  expect([existsSync(p.file), p.pending.map((save) => save.ms)]).toEqual([false, [USAGE_SAVE_MS]]);
  p.due();
  expect(p.open().read().today).toEqual({ sent: 5, received: 6 });
  log.count("sent", 1);
  expect(p.pending).toHaveLength(1);
  log.flush();
  expect([p.pending, p.open().read().today]).toEqual([[], { sent: 6, received: 6 }]);
});

it("writes nothing while nothing was counted", () => {
  const p = pc();
  const log = p.open();
  log.read();
  log.flush();
  expect([existsSync(p.file), p.pending]).toEqual([false, []]);
});

it("makes no state folder again for a count that comes after the folder was removed", () => {
  const p = pc();
  const log = p.open();
  log.count("sent", 1);
  log.flush();
  rmSync(p.stateDir, { recursive: true });
  log.count("sent", 2);
  log.flush();
  expect(existsSync(p.stateDir)).toBe(false);
});

it("keeps on disk only the days it still sums", () => {
  const p = pc();
  const log = p.open();
  log.count("sent", 1);
  p.day(17);
  log.count("sent", 2);
  log.count("received", 3);
  log.flush();
  expect(JSON.parse(readFileSync(p.file, "utf8"))).toEqual({ v: 1, days: { "2026-12-17": { sent: 2, received: 3 } } });
});

it("keeps a later day's count when the PC's clock is set back", () => {
  const p = pc();
  p.day(12);
  const log = p.open();
  log.count("sent", 4);
  p.day(11);
  log.count("sent", 1);
  log.flush();
  expect(p.open().read()).toMatchObject({ today: { sent: 1, received: 0 }, last_7_days: { sent: 1, received: 0 } });
  p.day(12);
  expect(p.open().read()).toMatchObject({ today: { sent: 4, received: 0 }, last_7_days: { sent: 5, received: 0 } });
});

it("leaves a file a newer Ovis wrote as it is, and still counts for this run", () => {
  const p = pc();
  const said = quiet();
  const newer = JSON.stringify({ v: 2, days: { "2026-12-10": { sent: 9, received: 9, by_device: {} } } });
  p.write(newer);
  const log = p.open();
  log.count("sent", 3);
  log.flush();
  expect([readFileSync(p.file, "utf8"), p.pending]).toEqual([newer, []]);
  expect(log.read()).toMatchObject({ session: { sent: 3, received: 0 }, today: { sent: 3, received: 0 } });
  expect(said).toHaveBeenCalledTimes(1);
});

it.each([
  ["text that is not JSON", "not json"],
  ["a negative count", JSON.stringify({ v: 1, days: { "2026-12-10": { sent: -1, received: 0 } } })],
  ["a day that is no date", JSON.stringify({ v: 1, days: { yesterday: { sent: 1, received: 0 } } })],
  ["no days", JSON.stringify({ v: 1 })],
])("starts empty beside a file holding %s, and keeps that file as .bad when it first saves", (_what, damaged) => {
  const p = pc();
  quiet();
  p.write(damaged);
  const log = p.open();
  expect(log.read()).toMatchObject({ today: { sent: 0, received: 0 }, last_7_days: { sent: 0, received: 0 } });
  expect(readFileSync(p.file, "utf8")).toBe(damaged);
  log.count("received", 8);
  log.flush();
  expect([readFileSync(`${p.file}.bad`, "utf8"), JSON.parse(readFileSync(p.file, "utf8"))]).toEqual([damaged, { v: 1, days: { "2026-12-10": { sent: 0, received: 8 } } }]);
});
