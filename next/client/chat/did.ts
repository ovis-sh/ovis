import type { Entry } from "../../protocol/v1.ts";
import { isPath } from "./paths.ts";

type Tool = Extract<Entry, { type: "tool" }>;
export type Kind = "edit" | "read" | "search" | "web" | "command" | "plan" | "ask" | "other";

/** Of a tool that somebody brought along, `mcp__shop__read_order`, its own name; and that of its server, null of an agent's own tools. */
export const ownName = (name: string): string => name.split("__").at(-1)!;
export const serverOf = (name: string): string | null => /^mcp__(.+?)__/.exec(name)?.[1] ?? null;

/** It lists a folder. */
export const LISTS = /^(?:ls|list(?:_dir|_directory|_files)?)$/i;
/** With these an agent goes on with a command that runs: it types into it, or waits for what it prints. */
const GOES_ON = /stdin|^wait$|^process_|^(?:bash|task)_?output$/i;

/** What sort of work a tool does, by the names the agents give theirs. */
export function kindOf(name: string): Kind {
  const word = ownName(name).toLowerCase();
  if (/todo|^update_(?:plan|steps)$|^task(?:create|update|list|get)$/.test(word)) return "plan";
  // whoever brought a tool along that asks, asks somebody else
  if (/^(?:ask_?(?:user_?)?question|question|request_user_input)/i.test(name)) return "ask";
  if (GOES_ON.test(word)) return "command";
  if (/edit|write|patch|replace|create_file/.test(word)) return "edit";
  if (/^kill|^tool_?search$/.test(word)) return "other";
  if (/bash|shell|exec|command|terminal|^run/.test(word)) return "command";
  if (/web|url|fetch|browser/.test(word)) return "web";
  if (LISTS.test(word) || /grep|glob|search|find/.test(word)) return "search";
  return /read|view/.test(word) ? "read" : "other";
}

/** The files that a tool works on, or the folder that it lists; none where it looks for something, for what begins there as a path may be a piece of a program. */
export function pathsOf({ name, summary }: Tool): string[] {
  const kind = kindOf(name);
  if (summary === name || (kind !== "edit" && kind !== "read" && !LISTS.test(ownName(name)))) return [];
  // an agent's own tools are given a path, whatever its letters; what a tool that somebody brought along is given has to look like one
  const isOne = (path: string): boolean => isPath(path) || (serverOf(name) === null && /[\\/.]/.test(path) && !path.includes("://"));
  // a patch names all of its files at once
  const all = /patch/i.test(name) ? summary.split(", ") : [summary];
  return all.every(isOne) ? all : [];
}

/** What some steps did, as a person counts it. */
export interface Did { edited: number; read: number; searched: number; looked: number; ran: number; asked: number; planned: boolean; /** The rest: how many, and the one name that all of them have, if there is one. */ others: number; called: string | null }

/** So many files are among these paths. One that is the end of another is the same file, written short. */
function filesIn(paths: readonly string[]): number {
  const all = [...new Set(paths)];
  return all.filter((path) => !all.some((other) => other.length > path.length && other.endsWith(`/${path}`))).length;
}
/** Files by how many they are, however often one was read or changed, and none that could not be. What is none, or nobody knows as one, is told by its name. */
export function didOf(tools: readonly Tool[]): Did {
  const of = (kind: Kind): Tool[] => tools.filter(({ name }) => kindOf(name) === kind), isNoFile = (tool: Tool): boolean => pathsOf(tool).length === 0;
  const [edits, reads] = [of("edit"), of("read")].map((all) => all.filter(({ ok }) => ok !== false)) as [Tool[], Tool[]], commands = of("command"), begun = commands.filter(({ name }) => !GOES_ON.test(ownName(name))).length;
  const rest = [...of("other"), ...edits.filter(isNoFile), ...reads.filter(isNoFile)].map(({ name }) => serverOf(name) ?? name);
  return {
    edited: filesIn(edits.flatMap(pathsOf)), read: filesIn(reads.flatMap(pathsOf)), searched: of("search").length, looked: of("web").length, ran: begun || Math.min(1, commands.length),
    asked: of("ask").length, planned: of("plan").length > 0, others: rest.length, called: new Set(rest).size === 1 ? rest[0]! : null,
  };
}
