/**
 * What a unit test file left running once its test process ended (scripts/ci-tests.ts fails the file for it). A
 * process counts when it is in the file's process group, or, on Linux, when it carries the file run's RUN_TOKEN in the
 * environment it started with: a child the file started with `detached: true` (setsid) has left the group but still
 * inherited the token. A zombie has already ended and does not count.
 */
import { readdirSync, readFileSync } from "node:fs";

/** The variable that marks every process one file run started, its value unique to that run. */
export const RUN_TOKEN = "OVIS_TEST_FILE_RUN";

export interface Leftover {
  readonly pid: number;
  readonly command: string;
}

interface Proc {
  readonly pid: number;
  readonly group: number;
  readonly state: string;
}

/** `/proc/<pid>/stat`'s state and process group; the command name, in parentheses, may itself hold spaces and ")". */
export function parseStat(pid: number, stat: string): Proc | null {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const state = fields[0];
  const group = Number(fields[2]);
  return state && Number.isInteger(group) ? { pid, state, group } : null;
}

const read = (path: string): string | null => {
  try { return readFileSync(path, "latin1"); } catch { return null; }
};

function linuxLeftovers(group: number, token: string, self: number): Leftover[] {
  const mark = `${RUN_TOKEN}=${token}`;
  const found: Leftover[] = [];
  for (const name of readdirSync("/proc")) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid <= 0 || pid === self) continue;
    const stat = read(`/proc/${pid}/stat`);
    const proc = stat === null ? null : parseStat(pid, stat);
    if (proc === null || proc.state === "Z" || proc.state === "X") continue;
    // group 0 holds the kernel's threads
    if (!(group > 0 && proc.group === group) && !(read(`/proc/${pid}/environ`) ?? "").split("\0").includes(mark)) continue;
    const command = (read(`/proc/${pid}/cmdline`) ?? "").split("\0").filter(Boolean).join(" ");
    found.push({ pid, command: command || `[${stat!.slice(stat!.indexOf("(") + 1, stat!.lastIndexOf(")"))}]` });
  }
  return found;
}

// elsewhere (macOS) `ps` lists the group's processes alone: a detached child is not seen there
async function psLeftovers(group: number, self: number): Promise<Leftover[]> {
  const ps = Bun.spawn(["ps", "-A", "-o", "pid=", "-o", "pgid=", "-o", "stat=", "-o", "args="], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const text = await new Response(ps.stdout).text();
  await ps.exited;
  return text.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match) return [];
    const pid = Number(match[1]);
    return Number(match[2]) === group && pid !== self && !match[3]!.startsWith("Z") ? [{ pid, command: match[4]!.trim() }] : [];
  });
}

export function findLeftovers(group: number, token: string, self = process.pid): Promise<Leftover[]> {
  return process.platform === "linux" ? Promise.resolve(linuxLeftovers(group, token, self)) : psLeftovers(group, self);
}

/**
 * What is still running of the file run after a grace of `graceMs`, in which a process that is already ending may exit
 * by itself: one the file killed and did not wait for, or a heartbeat loop that ends at its next write once the test's
 * end closed its pipe (apps/host/services/machines/pc-install.ts writes every 2 s). Each is then ended with SIGKILL,
 * its group too.
 */
export async function endLeftovers(group: number, token: string, graceMs = 5_000): Promise<Leftover[]> {
  const deadline = Date.now() + graceMs;
  let left = await findLeftovers(group, token);
  while (left.length > 0 && Date.now() < deadline) {
    await Bun.sleep(50);
    left = await findLeftovers(group, token);
  }
  try { process.kill(-group, "SIGKILL"); } catch {}
  for (const { pid } of left) try { process.kill(pid, "SIGKILL"); } catch {}
  return left;
}

export const leftoverReport = (left: readonly Leftover[]): string =>
  `ci-tests: the file left ${left.length} ${left.length === 1 ? "process" : "processes"} running after its tests ended, now ended; a test must stop what it starts:\n`
  + left.map(({ pid, command }) => `  pid ${pid}: ${command.length > 300 ? `${command.slice(0, 297)}...` : command}`).join("\n");
