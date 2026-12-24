import { useSyncExternalStore } from "react";
import { recall, remember } from "../remember.ts";

/** What somebody has to say on a passage of a reply or of a diff. It goes out with their next message, the passage before it as a quote. */
export interface Comment { id: string; quote: string; comment: string; source?: "diff"; /** The old client is sending it. */ heldFor?: { at: number } }

/** The old client's, under its keys: what waits in one waits in the other. */
const KEPT = "ovis:reply-comments:", HELD_MS = 120_000;
/** `chat` names a pane as its draft does: the address of its PC, `|`, its id. */
export function keyOf(chat: string): string {
  const [, pc, pane] = /^(?:\/pc\/([^/|]+))?\|(.*)$/s.exec(chat)!;
  return KEPT + (pc ? `remote:${pc}:${encodeURIComponent(pane!)}` : pane);
}

const NONE: readonly Comment[] = [];
const isComment = (value: Comment | null): value is Comment => typeof value?.id === "string" && typeof value.quote === "string" && typeof value.comment === "string" && value.quote.trim() !== "" && value.comment.trim() !== "";
const read = new Map<string, { raw: string | null; comments: readonly Comment[] }>();
export function commentsOf(chat: string): readonly Comment[] {
  const raw = recall(keyOf(chat)), known = read.get(chat);
  if (known?.raw === raw) return known.comments;
  let comments = NONE;
  try { const all: unknown = JSON.parse(raw ?? "[]"); if (Array.isArray(all)) comments = all.filter(isComment); } catch { /* none that can be read */ }
  read.set(chat, { raw, comments });
  return comments;
}

const changed = new Set<() => void>(), tell = (): void => { for (const told of changed) told(); };
window.addEventListener("storage", ({ key }) => { if (key === null || key.startsWith(KEPT)) tell(); });
const subscribe = (told: () => void): (() => void) => { changed.add(told); return () => { changed.delete(told); }; };
export const useComments = (chat: string): readonly Comment[] => useSyncExternalStore(subscribe, () => commentsOf(chat));

/** Keeps a comment for the next message to `chat`; false where this browser keeps nothing. */
export function addComment(chat: string, { quote, comment, source }: Pick<Comment, "quote" | "comment" | "source">): boolean {
  // not a count: another tab may add one in the same moment
  const id = [...crypto.getRandomValues(new Uint32Array(3))].map((part) => part.toString(36)).join("");
  return write(chat, [...commentsOf(chat), { id, quote, comment: comment.trim(), ...source && { source } }]);
}
export const dropComments = (chat: string, gone: readonly Comment[]): void => { if (gone.length > 0) write(chat, commentsOf(chat).filter(({ id }) => !gone.some((one) => one.id === id))); };
function write(chat: string, comments: readonly Comment[]): boolean {
  const raw = comments.length > 0 ? JSON.stringify(comments) : null;
  remember(keyOf(chat), raw);
  tell();
  return recall(keyOf(chat)) === raw;
}

/** As many characters as the old client lets a message have. */
export const MOST = 20_000;

/** Those that go out with `text`. A command is no command any more after a quote. */
export const goWith = (comments: readonly Comment[], text: string): readonly Comment[] =>
  /^\s*[/!]/.test(text) ? NONE : comments.filter(({ heldFor }) => !(Date.now() - (heldFor?.at ?? 0) < HELD_MS));

export const quoted = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/^\s*\n|\s+$/g, "").split("\n").map((line) => line.trim() ? `> ${line}` : ">").join("\n");
export const withComments = (comments: readonly Comment[], text: string): string =>
  [...comments.map(({ quote, comment }) => `${quoted(quote)}\n${comment.trim()}`), ...text.trim() ? [text] : []].join("\n\n");
