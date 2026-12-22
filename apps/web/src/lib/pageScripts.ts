/**
 * The HTML files whose scripts run as soon as a document panel shows them, because the person pressed Run scripts there
 * once: by PC and full path, in this browser alone, the last `KEPT` of them. Stop scripts takes a file out again, and
 * so does a page that takes the keyboard by itself (lib/usePageFocusGuard.ts). It is the file that is remembered, not
 * what it said: a page an agent writes again runs its new scripts too, in the same sandbox as before.
 */
import { browserStorage } from "./firstHints.ts";

const KEY = "ovis:page-scripts";
const KEPT = 100;

/** Null for a record this release does not read, which is then not written over. */
function files(): string[] | null {
  try {
    const kept: unknown = JSON.parse(browserStorage()?.getItem(KEY) ?? "[]");
    return Array.isArray(kept) && kept.every((item) => typeof item === "string") ? kept : null;
  } catch { return null; }
}
const fileKey = (machineId: string, path: string): string => `${machineId}\n${path}`;

export const scriptsKept = (machineId: string, path: string): boolean => files()?.includes(fileKey(machineId, path)) === true;

export function keepScripts(machineId: string, path: string, run: boolean): void {
  const key = fileKey(machineId, path);
  const kept = files();
  if (kept === null || (!run && !kept.includes(key))) return;
  const next = [...kept.filter((item) => item !== key), ...(run ? [key] : [])].slice(-KEPT);
  try { browserStorage()?.setItem(KEY, JSON.stringify(next)); } catch { /* full or blocked: the press holds for this viewer */ }
}
