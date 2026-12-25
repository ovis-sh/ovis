import { useSyncExternalStore } from "react";
import type { Draft, Drafts } from "./drafts.ts";
import { whole } from "./whole.ts";

/** A file that somebody chose for the box of a pane, until it is read. `failed`: it could not be. */
export interface Coming { readonly file: File; readonly failed?: true }
interface One extends Coming { readonly read?: File; readonly put: (draft: Draft) => void }
const NONE: readonly One[] = [];
/** By `address|pane`, in the order in which they were chosen. */
const all = new Map<string, readonly One[]>(), readers = new Set<() => void>();
const subscribe = (changed: () => void): (() => void) => { readers.add(changed); return () => { readers.delete(changed); }; };
const of = (pane: string): readonly One[] => all.get(pane) ?? NONE;
export const useComing = (pane: string): readonly Coming[] => useSyncExternalStore(subscribe, () => of(pane));

/** Those that are read go into the box, but none before one that was chosen earlier. */
function turn(pane: string, change: (now: readonly One[]) => readonly One[]): void {
  const now = change(of(pane)), first = now.findIndex(({ read, failed }) => !read && !failed), ready = first < 0 ? now : now.slice(0, first);
  all.set(pane, now.filter((one) => one.failed || !ready.includes(one)));
  for (const { read, put } of ready) if (read) put({ text: "", files: [read] });
  for (const changed of readers) changed();
}
/**
 * Puts `files` into the box once their bytes are in this page. What hands them out, as a phone's gallery, may sleep or be
 * gone by the time they are sent: nobody could read them any more, and the browser would wait for it without an end.
 */
export function attach(drafts: Drafts, pane: string, files: readonly File[]): void {
  const put = drafts.late(pane);
  turn(pane, (now) => [...now, ...files.map((file) => ({ file, put }))]);
  for (const file of files) void whole(file).then((read) => ({ read }), () => ({ failed: true as const })).then((how) => turn(pane, (now) => now.map((one) => one.file === file ? { ...one, ...how } : one)));
}
export const drop = (pane: string, file: File): void => turn(pane, (now) => now.filter((one) => one.file !== file));
