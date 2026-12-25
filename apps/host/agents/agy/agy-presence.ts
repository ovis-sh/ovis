import { readFileSync } from "node:fs";
import { darwinLocks as nextDarwinLocks, heldPaths as nextHeldPaths, LOCK } from "../../../../next/agents/agy/presence.ts";
import { darwinStartTime } from "../../platform/darwin-process.ts";
import { statWords } from "../../platform/linux-process.ts";

export { LOCK };

/** Use raw kernel birth times on either side of the lock scan, not rounded ps output. */
export function processIdentity(pid: number): { started: string } | null {
  if (process.platform === "linux") {
    const ticks = statWords(readFileSync(`/proc/${pid}/stat`, "utf8"))?.[19];
    if (!ticks || !/^\d+$/.test(ticks)) return null;
    return { started: `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}:${ticks}` };
  }
  if (process.platform === "darwin") {
    const micros = darwinStartTime(pid);
    return micros === null ? null : { started: `darwin:${micros}` };
  }
  return null;
}

/** An open but unconfirmed presence file proves neither a session nor an unused start screen. */
export async function heldPaths(pid: number): Promise<string[] | null> {
  return nextHeldPaths(pid);
}

export async function darwinLocks(pid: number, list?: Parameters<typeof nextDarwinLocks>[1]): Promise<string[] | null> {
  return nextDarwinLocks(pid, list);
}
