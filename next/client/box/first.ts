import type { Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";
import { linkTo } from "../pcs.ts";

/** What a page needs of files before a box is open: how they are named, and what changed. It comes with the first picture; files.ts, which has the rest of them, with the first chat, terminal or window for new work. */
export const WHOLE = /^(?:[\\/]|~(?:[\\/]|$)|[a-z]:(?:[\\/]|$))/i;

/** A part of an address. A page cannot write half a letter into one. */
export const part = (words: string): string => encodeURIComponent(words.replace(/\p{Surrogate}/gu, "\uFFFD"));
/** The end of the address of the box that shows `path`, at a line of it. A file may be named `notes:12`, which is no line of `notes`. */
export const atFile = (path: string, line: number | null = placed(path).line && 1): string => `file/${part(line === null ? /^\.{1,2}$/.test(path) ? `./${path}` : path : `${path}#L${line}`)}`;
/** The address of the box that shows `path`; one that begins nowhere is from the folder of the pane. */
export const linkToFile = (pc: PcView, pane: string, path: string): string => linkTo(pc, pane, atFile(path));

/** `a.ts:12`, `a.ts:12:5`, `a.ts:12-20` and `a.ts#L12` are a file and the line in it. */
export function placed(at: string): { path: string; line: number | null } {
  const [, path, colon, hash] = /^(.+?)(?::(\d+)(?:[:-]\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(at) ?? [];
  return path === undefined ? { path: at, line: null } : { path, line: Number(colon ?? hash) };
}
/** Without the slashes at its end, but for one that is all there is. A pattern would take minutes over a name of a hundred thousand slashes. */
export function bare(path: string): string {
  let end = path.length;
  while (end > 1 && (path[end - 1] === "/" || path[end - 1] === "\\")) end--;
  return path.slice(0, end);
}
export const nameOf = (path: string): string => bare(path).split(/[\\/]/).at(-1) || path;
/** The same for each way to write a path from this pane. */
export const wholePath = (pane: Pane, path: string): string => WHOLE.test(path) ? path : `${pane.folder}/${path.replace(/^(?:\.\/)+/, "")}`;

/** The end of a box's address, as it leads to the same file from any pane and after a `cd`. */
export function fixed(pane: Pane, at: string): string {
  const [, path, named] = /^file\/([^;]*)(.*)$/.exec(at) ?? [];
  return path !== undefined && pane.folder ? `file/${encodeURIComponent(wholePath(pane, decodeURIComponent(path)))}${named}` : at;
}
