import type { Pane, Pc, Workspace } from "../protocol/v1.ts";

/** What a runtime shows now: its workspaces, and their panes, in the order to show them. */
export interface Reading {
  version: string;
  workspaces: Workspace[];
  panes: Pane[];
}

/** The program that owns the terminals: herdr 1 (herdr.ts) or herdr-core (core.ts). Nothing else in next/ knows which. */
export interface Runtime {
  readonly kind: Pc["runtime"];
  read(): Promise<Reading>;
}

/** A path's last part, a Windows path's too. */
export const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/**
 * What a shell calls its terminal: `user@host:~/shop`, or a path. An agent that has not named its own leaves that there.
 * "/review the login" is a task, and "/tmp" may be one: only the pane's own folder tells (titleOf).
 */
const SHELL_TITLE = /^[^:@\s]+@[^:@\s]+:|^~([\\/]|$)|^\/[^\s/]+\/|^[A-Za-z]:[\\/]/;

/**
 * What a pane is called: the name somebody gave it, else what its agent says it works on, without the sign some agents
 * set before it ("✳ Fix the login"), else its folder.
 */
export const titleOf = (given: string | null | undefined, agent: Pane["agent"], said: string | null | undefined, folder: string): string =>
  given || (agent === null || SHELL_TITLE.test(said ?? "") || said === folder ? "" : said?.replace(/^[\p{S}\p{Po}]\s+/u, "").trim()) || folderName(folder);
