import type { Workspace } from "../../../packages/wire/v1.ts";
import { calledAs } from "./workspaces.ts";

/** What stands in one row where workspaces of one name do, whichever PC each is on: in the order the first of each name has in `all`, those with a pinned one before the others. */
export function sameNamed<T>(all: readonly T[], workspaceOf: (one: T) => Workspace, isPinned: (one: T) => boolean = () => false): { /** That of all of them, however each writes it. */ key: string; those: [T, ...T[]] }[] {
  const names = new Map<string, [T, ...T[]]>();
  for (const one of all) {
    const key = calledAs(workspaceOf(one)), those = names.get(key);
    if (those) those.push(one); else names.set(key, [one]);
  }
  const rows = [...names].map(([key, those]) => ({ key, those, isPinned: those.some(isPinned) }));
  return [...rows.filter((row) => row.isPinned), ...rows.filter((row) => !row.isPinned)];
}
