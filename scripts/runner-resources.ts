/**
 * How starved the runner was while the tests ran, read from the job's own cgroup: the CPU throttling of its quota
 * (`cpu.stat`: the share of the scheduler's periods in which the quota ran out) and the time its tasks stalled on
 * memory (`memory.pressure`, else the host's /proc/pressure/memory). The test runners (scripts/ci-tests.ts,
 * scripts/ci-browser-parallel.ts) take a sample when they start; each flake record carries what changed from then to
 * the moment it failed, and the job summary what changed over the whole run. A record over INFRA_SUSPECT_PERCENT
 * throttled is `infraSuspect`: the runner, not only the test, may be to blame. Each number is null where this host does
 * not tell it (no quota, PSI off, not Linux).
 */
import { appendFileSync, readFileSync } from "node:fs";

export const INFRA_SUSPECT_PERCENT = 5;

export type ReadFile = (path: string) => string | null;

const readText: ReadFile = (path) => {
  try { return readFileSync(path, "utf8"); } catch { return null; }
};

interface CpuStat {
  readonly periods: number;
  readonly throttled: number;
  readonly throttledSeconds: number;
}

interface MemoryPressure {
  readonly someSeconds: number;
  readonly fullSeconds: number | null;
}

export interface CgroupSample {
  readonly at: number;
  readonly cpu: CpuStat | null;
  readonly memory: MemoryPressure | null;
}

export interface Resources {
  readonly seconds: number;
  readonly throttledPercent: number | null;
  readonly throttledSeconds: number | null;
  readonly memorySomeSeconds: number | null;
  readonly memoryFullSeconds: number | null;
  readonly infraSuspect: boolean;
}

const fields = (text: string): Map<string, number> =>
  new Map(text.split("\n").flatMap((line) => {
    const [key, value] = line.trim().split(/\s+/);
    return key && value !== undefined && /^\d+$/.test(value) ? [[key, Number(value)] as const] : [];
  }));

/** The cgroup paths of this process: v2's one (`0::/path`), and v1's cpu controller's, by its mount's name. */
function cgroupPaths(read: ReadFile): { v2: string | null; v1cpu: { mount: string; path: string } | null } {
  let v2: string | null = null;
  let v1cpu: { mount: string; path: string } | null = null;
  for (const line of (read("/proc/self/cgroup") ?? "").split("\n")) {
    const [id, controllers, ...rest] = line.split(":");
    const path = rest.join(":");
    if (id === "0" && controllers === "") v2 = path;
    else if (controllers?.split(",").includes("cpu")) v1cpu = { mount: controllers, path };
  }
  return { v2, v1cpu };
}

/** The first of `dirs` (the cgroup's own folder, then the mount's root, as a container sees its own) that has `file`. */
const firstRead = (read: ReadFile, dirs: readonly string[], file: string): string | null => {
  for (const dir of dirs) {
    const text = read(`${dir.replace(/\/+$/, "")}/${file}`);
    if (text !== null) return text;
  }
  return null;
};

function cpuStat(read: ReadFile, paths: ReturnType<typeof cgroupPaths>): CpuStat | null {
  if (paths.v2 !== null) {
    const stat = firstRead(read, [`/sys/fs/cgroup${paths.v2}`, "/sys/fs/cgroup"], "cpu.stat");
    const values = stat === null ? null : fields(stat);
    if (values?.has("nr_periods")) return { periods: values.get("nr_periods")!, throttled: values.get("nr_throttled") ?? 0, throttledSeconds: (values.get("throttled_usec") ?? 0) / 1e6 };
  }
  if (paths.v1cpu !== null) {
    const root = `/sys/fs/cgroup/${paths.v1cpu.mount}`;
    const stat = firstRead(read, [`${root}${paths.v1cpu.path}`, root], "cpu.stat");
    const values = stat === null ? null : fields(stat);
    if (values?.has("nr_periods")) return { periods: values.get("nr_periods")!, throttled: values.get("nr_throttled") ?? 0, throttledSeconds: (values.get("throttled_time") ?? 0) / 1e9 };
  }
  return null;
}

/** PSI's cumulative stall time, `some ... total=<usec>` and `full ... total=<usec>`. */
export function parsePressure(text: string): MemoryPressure | null {
  const total = (kind: string): number | null => {
    const match = new RegExp(`^${kind}\\b.*\\btotal=(\\d+)`, "m").exec(text);
    return match ? Number(match[1]) / 1e6 : null;
  };
  const some = total("some");
  return some === null ? null : { someSeconds: some, fullSeconds: total("full") };
}

function memoryPressure(read: ReadFile, paths: ReturnType<typeof cgroupPaths>): MemoryPressure | null {
  const own = paths.v2 === null ? null : firstRead(read, [`/sys/fs/cgroup${paths.v2}`, "/sys/fs/cgroup"], "memory.pressure");
  const text = own ?? read("/proc/pressure/memory");
  return text === null ? null : parsePressure(text);
}

export function readSample(read: ReadFile = readText, now = Date.now()): CgroupSample {
  const paths = cgroupPaths(read);
  return { at: now, cpu: cpuStat(read, paths), memory: memoryPressure(read, paths) };
}

const rounded = (value: number, places = 1): number => Math.round(value * 10 ** places) / 10 ** places;

export function resourcesBetween(start: CgroupSample, end: CgroupSample): Resources {
  const cpu = start.cpu && end.cpu ? { periods: end.cpu.periods - start.cpu.periods, throttled: end.cpu.throttled - start.cpu.throttled, seconds: end.cpu.throttledSeconds - start.cpu.throttledSeconds } : null;
  const throttledPercent = cpu && cpu.periods > 0 ? rounded((100 * cpu.throttled) / cpu.periods) : null;
  const memorySome = start.memory && end.memory ? end.memory.someSeconds - start.memory.someSeconds : null;
  const memoryFull = start.memory?.fullSeconds != null && end.memory?.fullSeconds != null ? end.memory.fullSeconds - start.memory.fullSeconds : null;
  return {
    seconds: rounded((end.at - start.at) / 1000),
    throttledPercent,
    throttledSeconds: cpu ? rounded(cpu.seconds) : null,
    memorySomeSeconds: memorySome === null ? null : rounded(memorySome, 2),
    memoryFullSeconds: memoryFull === null ? null : rounded(memoryFull, 2),
    infraSuspect: throttledPercent !== null && throttledPercent > INFRA_SUSPECT_PERCENT,
  };
}

export function resourceClock(read: ReadFile = readText, now: () => number = Date.now): { since: () => Resources } {
  const start = readSample(read, now());
  return { since: () => resourcesBetween(start, readSample(read, now())) };
}

const numberOrNull = (value: unknown): boolean => value === null || (typeof value === "number" && Number.isFinite(value));

/** `value` as Resources when it has their shape (a record read back from a warning is untrusted text), else null. */
export function resourcesOf(value: unknown): Resources | null {
  if (typeof value !== "object" || value === null) return null;
  const { seconds, throttledPercent, throttledSeconds, memorySomeSeconds, memoryFullSeconds, infraSuspect } = value as Record<string, unknown>;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || typeof infraSuspect !== "boolean") return null;
  if (![throttledPercent, throttledSeconds, memorySomeSeconds, memoryFullSeconds].every(numberOrNull)) return null;
  return { seconds, throttledPercent, throttledSeconds, memorySomeSeconds, memoryFullSeconds, infraSuspect } as Resources;
}

export function reportResources(label: string, resources: Resources, env: Record<string, string | undefined> = process.env, log: (line: string) => void = console.log): void {
  log(`${label}: runner ${resourcesLine(resources)}`);
  const summary = env["GITHUB_STEP_SUMMARY"];
  if (summary) appendFileSync(summary, `### Runner resources (${label})\n\n${resourcesLine(resources)}\n`);
}

export function resourcesLine(resources: Resources): string {
  const throttle = resources.throttledPercent === null
    ? "CPU throttling not reported (no quota, or no cgroup cpu.stat)"
    : `CPU throttled in ${resources.throttledPercent}% of periods (${resources.throttledSeconds}s)`;
  const memory = resources.memorySomeSeconds === null
    ? "memory pressure not reported (PSI off)"
    : `memory stalls ${resources.memorySomeSeconds}s some, ${resources.memoryFullSeconds ?? "-"}s full`;
  return `${throttle}; ${memory}; over ${resources.seconds}s${resources.infraSuspect ? `; over ${INFRA_SUSPECT_PERCENT}% throttled: infra-suspect` : ""}`;
}
