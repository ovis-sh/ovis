import { realpath } from "node:fs/promises";
import type { Workspace } from "../wire/v1.ts";
import { checkoutOf } from "./repos.ts";
import { folderName, type Found, OfWorkspaces } from "./runtime.ts";
import { isIn } from "./worktrees.ts";

/** A folder that answers slower, on a disk that is gone say, must not hold up the list. */
const LIMIT_MS = 500;

/**
 * Where a terminal works that has left the folder it began in: the checkout it is in now, or its folder outside of any. null
 * while it is still about the same: below that folder, or anywhere in that repository.
 */
async function wentTo(began: string, now: string): Promise<string | null> {
  const [from, to] = await Promise.all([began, now].map((folder) => realpath(folder).catch(() => null)));
  // one that is gone says nothing of where the work goes on
  if (!to) return null;
  const [own, other] = await Promise.all([checkoutOf(began), checkoutOf(now)]);
  if (own && own.repo.id === other?.repo.id) return null;
  // a repository inside another one belongs to that; inside a folder that is in none, as the home folder, it is a work of its own
  if (isIn(from ?? began, to) && (own || !other)) return null;
  return other?.top ?? to;
}

/**
 * herdr-core tells for good the folder that a terminal was started in, and a shell may have gone to another project since. Once
 * all terminals of a workspace have gone to the same one, the workspace works there, and is called so unless somebody named it.
 */
export class WorksAt {
  #known = new OfWorkspaces<{ to: string | null; /** Nothing is asked again before it has answered. */ isLate?: boolean }>();

  constructor(private readonly went = wentTo) {}

  /** `unnamed`: those that are only called as their folder. */
  async of(workspaces: readonly Workspace[], panes: readonly Found[], unnamed: ReadonlySet<string>): Promise<Workspace[]> {
    const all = this.#known.all(workspaces, panes, () => ({ to: null })), at = new Map(panes.map(({ id, folder }) => [id, folder]));
    const late = Promise.withResolvers<"late">(), timer = setTimeout(late.resolve, LIMIT_MS, "late");
    await Promise.all(workspaces.map(async ({ folder, repo, panes }, i) => {
      const known = all[i]!, folders = [...new Set(panes.map((pane) => at.get(pane)!))];
      // one that was opened on a checkout stays with that. Mostly somebody is still where it began, and no disk is asked
      if (!folder || repo || folders.includes(folder)) { known.to = null; return; }
      if (known.isLate) return;
      const asked = Promise.all(folders.map((now) => this.went(folder, now))).then(([to, ...others]) => { known.to = to && others.every((other) => other === to) ? to : null; }, () => {});
      if (await Promise.race([asked, late.promise]) !== "late") return;
      known.isLate = true;
      void asked.then(() => { known.isLate = false; });
    }));
    clearTimeout(timer);
    return workspaces.map((workspace, i) => {
      const folder = all[i]!.to ?? workspace.folder;
      return { ...workspace, ...folder && { folder, ...unnamed.has(workspace.id) && { name: folderName(folder) } } };
    });
  }
}
