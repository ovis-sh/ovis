import { afterEach, expect, it } from "bun:test";
import { forgetWindowsProcessTable, recentWindowsProcessTable, sharedTableRecentMs, type ProcessRow } from "./windows-processes.ts";

const rows: ProcessRow[] = [{ pid: 4, parent: 0, path: null, commandLine: null }];
const saved = process.env["OVIS_PROCESS_SCAN_MIN_MS"];

afterEach(() => {
  if (saved === undefined) delete process.env["OVIS_PROCESS_SCAN_MIN_MS"];
  else process.env["OVIS_PROCESS_SCAN_MIN_MS"] = saved;
  forgetWindowsProcessTable();
});

async function readsAt(times: number[]): Promise<number> {
  let reads = 0;
  for (const now of times) await recentWindowsProcessTable(async () => { reads++; return rows; }, now).rows;
  return reads;
}

it("reads the process table again once a shared read is 5 s old", async () => {
  delete process.env["OVIS_PROCESS_SCAN_MIN_MS"];
  expect(await readsAt([1_000_000, 1_004_999, 1_005_000])).toBe(2);
});

it("keeps a shared read for OVIS_PROCESS_SCAN_MIN_MS when it is set", async () => {
  process.env["OVIS_PROCESS_SCAN_MIN_MS"] = "30000";
  expect(await readsAt([1_000_000, 1_010_000, 1_029_999])).toBe(1);
  expect(await readsAt([1_030_000])).toBe(1);
});

it("keeps 5 s for a scan gap that is not a whole number of ms above 0", () => {
  for (const value of ["", "0", "-1", "2.5", "1e4", "soon", "99999999999999999999"]) {
    expect(sharedTableRecentMs({ OVIS_PROCESS_SCAN_MIN_MS: value })).toBe(5_000);
  }
  expect(sharedTableRecentMs({})).toBe(5_000);
  expect(sharedTableRecentMs({ OVIS_PROCESS_SCAN_MIN_MS: " 15000 " })).toBe(15_000);
});
