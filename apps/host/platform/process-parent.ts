import { readFileSync } from "node:fs";
import { darwinProcessGroup } from "./darwin-process.ts";

/** The process that started `pid`, read now; null where the system does not say (Windows, a process gone). */
export function processParent(pid: number): number | null {
  if (process.platform === "darwin") return darwinProcessGroup(pid)?.find((entry) => entry.pid === pid)?.parent ?? null;
  if (process.platform !== "linux") return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return Number(stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[1]) || null;
  } catch { return null; }
}
