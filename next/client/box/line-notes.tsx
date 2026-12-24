import { MessageSquarePlus } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Changes } from "../../protocol/v1.ts";
import { addComment } from "../chat/comments.ts";
import { keep, kept } from "../kept.ts";
import { pcOf } from "../pcs.ts";
import { t } from "../words.ts";
import { nameOf } from "./files.ts";
import type { BoxProps } from "./frame.tsx";

/** A line as somebody picked it, and what the agent is told of it. */
interface Line { n: number; what: "added" | "removed" | "unchanged"; text: string }
/** It holds what was said of the line as it was picked: the agent may write the file again meanwhile. */
interface Picked { line: Line; path: string; quote: string }
/** A note that is being written. It is kept on the device until it goes with a message or is dropped. */
interface Draft extends Picked { text: string }

const lineOf = (row: HTMLElement): Line => ({ n: Number(row.dataset["n"]), what: row.dataset["s"] === "+" ? "added" : row.dataset["s"] === "-" ? "removed" : "unchanged", text: row.textContent.replace(/\n$/, "") });
const isAt = (line: Line, row: HTMLElement): boolean => row.dataset["n"] === String(line.n) && lineOf(row).what === line.what;

/** What stands before the note in the message, in the words of today's Ovis. A name is a JSON string, so that it is one line whatever it holds. */
export function quoteOf({ n, what, text }: Line, path: string, pc: string, { root, main, from }: Changes): string {
  const named = (name: string): string => JSON.stringify(name).replace(/[\u2028\u2029\u0085]/g, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`);
  // longer than any run of them in the line, which so cannot end it
  let longest = 2;
  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const fence = "`".repeat(longest + 1), blank = /^[\s\u0085]+$/.test(text);
  return [
    `Diff note on ${named(path)}, ${what === "removed" ? "deletions" : "additions"} side, line ${n} (${what})`,
    `PC ${named(pc)}, repository ${named(root)}`,
    `Compared as captured: working tree ${main === null ? `on HEAD ${from}` : `since ${from}, where the branch left ${named(main)}`}`,
    ...blank ? ["The line holds only whitespace, written below as a JSON string."] : [],
    fence, blank ? named(text) : text, fence,
  ].join("\n");
}

/**
 * Lets somebody pick one of the lines in it, and write to the pane's agent about it: the note goes with their next
 * message. What is being written stays here also when its file is no longer among those that changed.
 */
export function LineNotes({ pc, pane, ends, changes, path, children }: BoxProps & { changes: Changes | null; path: string | undefined; children: ReactNode }) {
  const key = `note:${pc.address}|${pane.id}`, box = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null), marked = useRef<Element>(null);
  const [picked, setPicked] = useState<Picked | null>(null), [said, setSaid] = useState("");
  /** Undefined until the device has told what it kept: nothing is written over that unseen. */
  const [draft, setDraft] = useState<Draft | null>();
  useEffect(() => { void kept<Draft>(key).catch(() => undefined).then((before) => setDraft(before ?? null)); }, [key]);
  const { editing } = ends, writes = !!draft;
  useEffect(() => { if (!writes) return; editing?.(true); return () => editing?.(false); }, [writes, editing]);

  const pickedAt = (line: Line): Picked | null => changes && path !== undefined ? { line, path, quote: quoteOf(line, path, pcOf(pc)?.name ?? "", changes) } : null;
  // of another file, or of one that was compared with something else, no line is picked
  const shown = (one: Picked | null | undefined): Picked | null => one && pickedAt(one.line)?.quote === one.quote ? one : null;
  const now = shown(picked), at = shown(draft) ?? (draft ? null : now), mark = at?.quote;
  // the lines are drawn without knowing of this
  useEffect(() => {
    marked.current?.removeAttribute("data-picked");
    marked.current = at && [...box.current!.querySelectorAll<HTMLElement>(`[data-n="${at.line.n}"]`)].find((row) => isAt(at.line, row)) || null;
    marked.current?.setAttribute("data-picked", "");
  }, [mark, children]);

  const pick = (row: HTMLElement): void => { if (!draft) { setPicked(pickedAt(lineOf(row))); setSaid(""); } };
  const begin = (): void => {
    if (!now || draft !== null) return;
    // in this very press, or a phone does not open its keyboard
    flushSync(() => { setDraft({ ...now, text: "" }); setSaid(""); });
    field.current?.focus();
  };
  /** Only what stands here: another tab may have gone on with it. */
  const clear = ({ quote, text }: Draft): void => { setDraft(null); void keep(key, undefined, (now) => (now as Draft | undefined)?.quote === quote && (now as Draft).text === text); };
  const add = (): void => {
    if (!draft?.text.trim()) return;
    if (!addComment(`${pc.address}|${pane.id}`, { quote: draft.quote, comment: draft.text.trim(), source: "diff" })) return setSaid(t.noteNotKept);
    clear(draft);
    setPicked(null);
    setSaid(t.noteAdded(pane.title));
  };
  const step = (event: KeyboardEvent): void => {
    if (draft || event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest("button,a")) return;
    if (event.key === "Enter" && now) { event.preventDefault(); return begin(); }
    const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    event.preventDefault();
    const rows = [...box.current!.querySelectorAll<HTMLElement>("[data-n]")], from = now ? rows.findIndex((row) => isAt(now.line, row)) : -1, next = rows[from < 0 ? 0 : Math.min(Math.max(from + by, 0), rows.length - 1)];
    if (next) { pick(next); next.scrollIntoView({ block: "nearest" }); }
  };

  const lines = path !== undefined;
  return <>
    <div ref={box} className="flex min-h-0 flex-1 flex-col [&_[data-picked]]:shadow-[inset_3px_0_0_var(--accent)]" onKeyDown={step}
      onClick={({ target }) => { const row = (target as Element).closest<HTMLElement>("[data-n]"); if (row && getSelection()?.type !== "Range") pick(row); }}>{children}</div>
    {draft ? <form className="flex max-h-full flex-none flex-col gap-2 overflow-y-auto border-t border-hair bg-chrome px-safe-3 pt-2 pb-[calc(.5rem+env(safe-area-inset-bottom,0px))]" onSubmit={(event) => { event.preventDefault(); add(); }}>
      <p className="flex-none truncate text-xs text-dim">{pane.title} · {nameOf(draft.path)} · {t.lineAt[draft.line.what](draft.line.n)} <code className="ml-1 font-mono text-text">{draft.line.text.trim()}</code></p>
      <textarea ref={field} rows={2} className="max-h-40 w-full flex-none resize-none rounded-md border border-line-strong bg-input px-3 py-2 text-sm text-text outline-none focus:border-accent touch:text-lg" aria-label={t.note} placeholder={t.aboutThisLine} value={draft.text}
        onChange={({ target }) => { const written = { ...draft, text: target.value }; setDraft(written); void keep(key, written); }}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); add(); } }} />
      <div className="flex flex-none items-center justify-end gap-2">
        <p role="alert" className="min-w-0 flex-1 text-sm text-blocked">{said}</p>
        <button type="button" className="h-8.5 rounded-md px-3 text-sm text-dim hover:bg-hover touch:h-11" onClick={() => { clear(draft); setSaid(""); }}>{t.cancel}</button>
        <button type="submit" className="h-8.5 rounded-md bg-primary px-3 text-sm font-semibold text-on-primary disabled:opacity-50 touch:h-11" disabled={!draft.text.trim()}>{t.addToMessage}</button>
      </div>
    </form> : (lines || said) && <div className="flex flex-none items-center gap-3 border-t border-hair bg-chrome px-safe-3 pt-1 pb-[calc(.25rem+env(safe-area-inset-bottom,0px))] text-sm">
      <p role="status" className="min-w-0 flex-1 text-dim">{said || (now ? t.lineAt[now.line.what](now.line.n) : t.pickLine)}</p>
      <button type="button" className="flex h-8.5 flex-none items-center gap-1.5 rounded-md border border-line px-3 text-text hover:bg-hover disabled:opacity-50 touch:h-11" disabled={!now || draft === undefined} onClick={begin}><MessageSquarePlus size={14} />{t.addNote}</button>
    </div>}
  </>;
}
