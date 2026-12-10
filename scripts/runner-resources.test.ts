import { describe, expect, it } from "bun:test";
import { INFRA_SUSPECT_PERCENT, parsePressure, readSample, resourceClock, resourcesBetween, resourcesLine, type ReadFile } from "./runner-resources.ts";

const files = (map: Record<string, string>): ReadFile => (path) => map[path] ?? null;

const v2 = (path: string, stat: string, pressure: string | null): Record<string, string> => ({
  "/proc/self/cgroup": `0::${path}\n`,
  [`/sys/fs/cgroup${path}/cpu.stat`]: stat,
  ...(pressure === null ? {} : { [`/sys/fs/cgroup${path}/memory.pressure`]: pressure }),
});
const cpuStat = (periods: number, throttled: number, throttledUsec: number) =>
  `usage_usec 9000000\nuser_usec 6000000\nsystem_usec 3000000\nnr_periods ${periods}\nnr_throttled ${throttled}\nthrottled_usec ${throttledUsec}\n`;
const pressure = (someUsec: number, fullUsec: number) =>
  `some avg10=1.50 avg60=0.80 avg300=0.20 total=${someUsec}\nfull avg10=0.40 avg60=0.10 avg300=0.00 total=${fullUsec}\n`;

describe("readSample and resourcesBetween", () => {
  it("reads a v2 cgroup's throttling and memory stalls, and marks over 5% throttled infra-suspect", () => {
    const start = readSample(files(v2("/system.slice/docker-abc.scope", cpuStat(1000, 10, 500_000), pressure(1_000_000, 200_000))), 0);
    const end = readSample(files(v2("/system.slice/docker-abc.scope", cpuStat(3000, 130, 6_500_000), pressure(4_500_000, 1_200_000))), 60_000);
    expect(resourcesBetween(start, end)).toEqual({ seconds: 60, throttledPercent: 6, throttledSeconds: 6, memorySomeSeconds: 3.5, memoryFullSeconds: 1, infraSuspect: true });
  });

  it("does not mark exactly the threshold", () => {
    const at = (throttled: number) => readSample(files(v2("/", cpuStat(throttled === 0 ? 0 : 100, throttled, 0), pressure(0, 0))), 0);
    expect(resourcesBetween(at(0), at(INFRA_SUSPECT_PERCENT)).infraSuspect).toBe(false);
  });

  it("reads a container's own cgroup at the mount's root when its path is not there", () => {
    const read = files({ "/proc/self/cgroup": "0::/\n", "/sys/fs/cgroup/cpu.stat": cpuStat(50, 0, 0), "/sys/fs/cgroup/memory.pressure": pressure(0, 0) });
    expect(readSample(read, 0).cpu).toEqual({ periods: 50, throttled: 0, throttledSeconds: 0 });
  });

  it("reports no throttling without a quota (no periods), and falls back to the host's PSI", () => {
    const read = (stall: number) => files({ "/proc/self/cgroup": "0::/user.slice\n", "/sys/fs/cgroup/user.slice/cpu.stat": "usage_usec 5\nnr_periods 0\nnr_throttled 0\nthrottled_usec 0\n", "/proc/pressure/memory": pressure(stall, 0) });
    const resources = resourcesBetween(readSample(read(0), 0), readSample(read(2_000_000), 1000));
    expect(resources).toMatchObject({ throttledPercent: null, memorySomeSeconds: 2, infraSuspect: false });
    expect(resourcesLine(resources)).toContain("CPU throttling not reported");
  });

  it("reads a v1 cpu controller, whose throttled time is in nanoseconds", () => {
    const read = (throttled: number) => files({ "/proc/self/cgroup": "12:cpu,cpuacct:/docker/abc\n0::/\n", "/sys/fs/cgroup/cpu,cpuacct/docker/abc/cpu.stat": `nr_periods ${throttled * 10}\nnr_throttled ${throttled}\nthrottled_time ${throttled * 1e9}\n` });
    expect(resourcesBetween(readSample(read(0), 0), readSample(read(4), 1000))).toMatchObject({ throttledPercent: 10, throttledSeconds: 4, memorySomeSeconds: null });
  });

  it("reports nothing where the host tells nothing", () => {
    const none = readSample(files({}), 0);
    expect(resourcesBetween(none, none)).toEqual({ seconds: 0, throttledPercent: null, throttledSeconds: null, memorySomeSeconds: null, memoryFullSeconds: null, infraSuspect: false });
  });
});

describe("parsePressure", () => {
  it("reads a PSI file without a full line", () => {
    expect(parsePressure("some avg10=0.00 avg60=0.00 avg300=0.00 total=1500000\n")).toEqual({ someSeconds: 1.5, fullSeconds: null });
  });
});

describe.skipIf(process.platform !== "linux")("on this Linux host", () => {
  it("reads the process's own cgroup", () => {
    const sample = readSample();
    expect(sample.cpu !== null || sample.memory !== null).toBe(true);
    expect(resourceClock().since().seconds).toBeGreaterThanOrEqual(0);
  });
});
