import { useSyncExternalStore } from "react";
import { later } from "../later.ts";
import { oldName, recall, remember } from "../remember.ts";

/** What selects, writes and shows them. */
export const usePassage = later(() => import("./passage.tsx"));

/** What somebody has to say on a passage of a reply or of a diff. It goes out with their next message, the passage before it as a quote. */
export interface Comment { id: string; quote: string; comment: string; source?: "diff"; /** The old client is sending it. */ heldFor?: { draft: string; at: number } }

/** The old client's, under its keys: what waits in one waits in the other. */
const KEPT = "ovis:reply-comments:", SENDING = "ovis:composer-sending:", DRAFT = "ovis:composer-draft:", LEASE_MS = 120_000;
/**
 * `chat` names a pane as its draft does: the address of its PC, `|`, its id. A PC with a name of its own keeps them under
 * that, though the old client calls it `local` on the PC's own page: every such page is of one origin, and what is said
 * to an agent of one PC must not go to that of another.
 */
export function keyOf(chat: string): string {
  const [, address, pane] = /^([^|]*)\|(.*)$/s.exec(chat)!;
  return KEPT + (address ? `remote:${encodeURIComponent(oldName(address))}:${encodeURIComponent(pane!)}` : pane);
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
/** Whether they wait changed, and not what they say: that is shown anew all the same. */
const anew = (): void => { read.clear(); tell(); };
window.addEventListener("storage", ({ key }) => {
  if (key === null || key.startsWith(KEPT)) tell();
  // the old client has until then to send them
  if (key?.startsWith(SENDING)) { anew(); setTimeout(anew, LEASE_MS); }
});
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

/** `words` behind a draft, as a paragraph of their own. */
export const behind = (draft: string, words: string): string => `${draft}${!draft || draft.endsWith("\n\n") ? "" : draft.endsWith("\n") ? "\n" : "\n\n"}${words}`;
/** As many characters as the old client lets a message have. */
export const MOST = 20_000;

/** When the old client began to send this draft, if that is still on its way: the comments with it are still written here. */
function leased(draft: string): number | null {
  try { const { at } = JSON.parse(recall(SENDING + draft) ?? "{}"); return Date.now() - at < LEASE_MS ? at : null; } catch { return null; }
}
/** On their way in a message that is not written down yet. */
const going = new Set<string>();
export const isCommand = (text: string): boolean => /^\s*[/!]/.test(text);
/** Those that go out with `text`. A command is no command any more after a quote. */
export const goWith = (chat: string, text: string): readonly Comment[] => isCommand(text) || leased(keyOf(chat).replace(KEPT, DRAFT)) !== null ? NONE
  : commentsOf(chat).filter(({ id, heldFor }) => !going.has(id) && !(heldFor && leased(heldFor.draft) === heldFor.at));
/** They leave once the message they went with is kept. */
export function went(chat: string, comments: readonly Comment[], kept: Promise<void>): void {
  if (comments.length === 0) return;
  for (const { id } of comments) going.add(id);
  void kept.then(() => { dropComments(chat, comments); for (const { id } of comments) going.delete(id); });
}

export const quoted = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/^\s*\n/, "").trimEnd().split("\n").map((line) => line.trim() ? `> ${line}` : ">").join("\n");
export const withComments = (comments: readonly Comment[], text: string): string =>
  [...comments.map(({ quote, comment }) => `${quoted(quote)}\n${comment.trim()}`), ...text.trim() ? [text] : []].join("\n\n");
