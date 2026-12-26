import { expect, test } from "bun:test";
import { MAX_SYSTEM_GPUS, MAX_SYSTEM_GPU_NAME, type SystemReport } from "../../../../packages/protocol/system.ts";
import { parseSystemReport } from "./systemReport.ts";

const base: SystemReport = {
  sampled_at: 1000,
  platform: "linux",
  uptime_s: 10,
  cpu_count: 4,
  cpu_percent: 20,
  memory: null,
  load: [1, 2, 3],
  disks: [],
};

test("reads legacy system reports and ignores malformed GPU lists", () => {
  expect(parseSystemReport(base)).toEqual(base);
  expect(parseSystemReport({ ...base, gpus: "unavailable" })).toEqual(base);
  expect(parseSystemReport({ ...base, gpus: [] })).toEqual({ ...base, gpus: [] });
});

test("keeps valid GPU readings when a different reading or device is malformed", () => {
  expect(parseSystemReport({
    ...base,
    gpus: [
      null,
      { name: " " },
      { name: 12 },
      { name: " Idle GPU ", percent: 0, vram: { used: 0, total: 1024 } },
      { name: "VRAM only", percent: 105, vram: { used: 512, total: 1024 } },
      { name: "Utilization only", percent: 96, vram: { used: 1025, total: 1024 } },
      { name: "No measurements", percent: "0", vram: { used: -1, total: 1024 } },
    ],
  })).toEqual({
    ...base,
    gpus: [
      { name: "Idle GPU", percent: 0, vram: { used: 0, total: 1024 } },
      { name: "VRAM only", percent: null, vram: { used: 512, total: 1024 } },
      { name: "Utilization only", percent: 96, vram: null },
    ],
  });
});

test("bounds the count and label length of reported GPUs", () => {
  const name = "x".repeat(MAX_SYSTEM_GPU_NAME + 20);
  const gpus = Array.from({ length: MAX_SYSTEM_GPUS + 10 }, () => ({ name, percent: 0, vram: null }));
  const report = parseSystemReport({ ...base, gpus });
  expect(report?.gpus).toHaveLength(MAX_SYSTEM_GPUS);
  expect(report?.gpus?.[0]?.name).toBe(name.slice(0, MAX_SYSTEM_GPU_NAME));
});
