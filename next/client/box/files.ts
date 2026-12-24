import type { Changes, Folder, NamedFiles, Pane } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";
import { linkTo } from "../pcs.ts";
import { fetch } from "../way.ts";
import { bare, nameOf, part, placed, refusalOf, WHOLE, wholePath, whyOf } from "./first.ts";
import { isLocalPage } from "./pages.ts";
export * from "./first.ts";

/** Git's letter for what happened to a file, where it is more than a change, and its colour. */
export const SIGNS: Partial<Record<Changes["files"][number]["what"], [letter: string, tint: string]>> = {
  new: ["U", "text-done"], added: ["A", "text-done"], renamed: ["R", "text-dim"], deleted: ["D", "text-blocked"], conflict: ["!", "text-blocked"],
};

const from = (folder: string, named: string): string => folder && !WHOLE.test(named) ? `${folder.replace(/[\\/]$/, "")}/${named}` : named;
/** The address of the box for what a text of the pane names: a page the PC serves, or a file from `folder`. An agent leaves out folders, so behind a `;` stands how it wrote a name that begins nowhere. */
export function addressOf(pc: PcView, pane: string, named: string, folder = ""): string {
  const path = from(folder, named);
  return linkTo(pc, pane, isLocalPage(named) ? `web/${encodeURIComponent(named)}` : `file/${part(/^\.{1,2}$/.test(path) ? `./${path}` : path)}${WHOLE.test(named) ? "" : `;${part(placed(named).path)}`}`);
}

/** Where the picture is that a text of the pane shows, from `folder`, or below the pane's as with a file; null where its name is none of a picture. */
export const pictureOf = (pc: string, pane: string, named: string, folder = ""): string | null =>
  /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i.test(named) ? urlOf(pc, pane, from(folder, named), { meant: "", ...!WHOLE.test(named) && { named } }) : null;

/** The file a link leads to, without the heading in it. What stays: a line, `a.ts#L12`, and names with the sign in them, `C#/a.md` and `notes#1.md`. */
export function withoutPart(link: string): string {
  const at = link.lastIndexOf("#");
  return at >= 0 && /\.[a-z\d]{1,8}$/i.test(link.slice(0, at)) && !/[\\/]|^L\d+(?:-L?\d+)?$/.test(link.slice(at + 1)) ? link.slice(0, at) : link;
}
export const folderOf = (path: string): string => bare(path.slice(0, -nameOf(path).length));

/** New files that wait to be written, by where their edits are kept: each is opened to be written, once. */
export const madeNow = new Set<string>();
/** Where the device keeps what somebody wrote in this file and has not saved. */
export const editOf = (pc: PcView, pane: Pane, path: string): string => `edit:${pc.address}|${wholePath(pane, path)}`;

/** The folder of a file as its pane sees it: without what is before the pane's own. */
export const placeIn = (pane: Pane, path: string): string => { const folder = folderOf(path); return folder === pane.folder ? "" : pane.folder && folder.startsWith(`${pane.folder}/`) ? folder.slice(pane.folder.length + 1) : folder; };
/** The whole of it so. */
export const shortOf = (pane: Pane, path: string): string => { const folder = placeIn(pane, path); return `${folder}${folder && !/[\\/]$/.test(folder) ? "/" : ""}${nameOf(path)}`; };

/** Without a `pane` the path has to begin somewhere. */
export const urlOf = (pc: string, pane: string | null, path: string, more: Record<string, string> = {}): string => `${pc}/v1/files?${new URLSearchParams({ path, ...pane === null ? {} : { pane }, ...more })}`;

export type Opened =
  /** `takes`: new files and folders may be made in it from this pane. */
  | { kind: "folder"; folder: Folder; takes: boolean }
  /** `ends`: how its lines end on the PC; here each ends in "\n", as in the field where it is edited. */
  | { kind: "text"; text: string; tag: string; ends: "\n" | "\r\n"; editable: boolean }
  | { kind: "image" | "video" | "audio" | "pdf" | "other"; tag: string }
  /** `files`: those that may be meant by a name where nothing is; `more`: there may be more of them. */
  | { kind: "none"; why: string; files?: readonly string[]; more?: boolean };

/** `named`: the path as a text of the pane has it, by which the PC looks for it where nothing is. */
export async function read(pc: string, pane: string | null, path: string, signal?: AbortSignal, named?: string): Promise<Opened> {
  const answer = await fetch(urlOf(pc, pane, path, named === undefined ? {} : { named }), signal ? { signal } : {});
  if (!answer.ok) { const { code = "failed", files = [], more = false } = await refusalOf(answer); return { kind: "none", why: code, files, more }; }
  const type = answer.headers.get("content-type")?.split(";")[0] ?? "", tag = answer.headers.get("etag") ?? "", puts = (answer.headers.get("allow") ?? "").includes("PUT");
  if (type === "application/json") return { kind: "folder", folder: await answer.json() as Folder, takes: puts };
  if (type !== "text/plain") {
    void answer.body?.cancel();
    const [kind] = type.split("/");
    return { kind: type === "application/pdf" ? "pdf" : kind === "image" || kind === "video" || kind === "audio" ? kind : "other", tag };
  }
  // the mark some programs begin a text with is part of it: `text()` would lose it
  const raw = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await answer.arrayBuffer()), text = raw.replace(/\r\n?/g, "\n"), ends = raw.includes("\r\n") ? "\r\n" : "\n";
  // with ends of both kinds every line would change by one that is edited
  return { kind: "text", text, tag, ends, editable: puts && raw === text.replace(/\n/g, ends) };
}

/** Saves `text` over the one with `tag`, and answers the new tag, or why not. */
export async function save(pc: string, pane: string, path: string, text: string, tag: string): Promise<{ tag: string } | { why: string }> {
  const answer = await fetch(urlOf(pc, pane, path), { method: "PUT", headers: { "if-match": tag, "content-type": "text/plain" }, body: text });
  return answer.ok ? { tag: answer.headers.get("etag") ?? "" } : { why: await whyOf(answer) };
}

/** Makes an empty file, or a folder, and those on the way to it, where nothing of this name is; answers why not. */
export async function make(pc: string, pane: string | null, path: string, folder: boolean, signal?: AbortSignal): Promise<string | null> {
  const answer = await fetch(urlOf(pc, pane, path, folder ? { folder: "" } : {}), { method: "PUT", headers: { "if-none-match": "*" }, ...signal && { signal } });
  return answer.ok ? null : await whyOf(answer);
}

export const MOST_NAMED = 100;
/** The files below `folder` that somebody means by these letters, by their paths from there, or why nobody knows. `plain`: without what begins with a dot. */
export async function namedIn(pc: string, pane: string, folder: string, words: string, plain: boolean, signal: AbortSignal): Promise<readonly string[] | string> {
  const answer = await fetch(`${pc}/v1/panes/${encodeURIComponent(pane)}/files?${new URLSearchParams({ named: words, below: folder, most: String(MOST_NAMED), ...plain && { plain: "" } })}`, { signal });
  return answer.ok ? (await answer.json() as NamedFiles).files : await whyOf(answer);
}

export async function patchOf(pc: string, pane: string, from: string, { path, was }: Changes["files"][number], signal: AbortSignal): Promise<string> {
  const answer = await fetch(`${pc}/v1/panes/${encodeURIComponent(pane)}/changes?${new URLSearchParams({ from, path, ...was === null ? {} : { was } })}`, { signal });
  if (!answer.ok) throw new Error(await whyOf(answer));
  return answer.text();
}
