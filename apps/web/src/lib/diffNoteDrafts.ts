/**
 * The notes being written on a diff's lines and not added yet, kept for this window over a reload. The viewer writes
 * them (components/RepoDiffViewer.tsx); a document panel asks before a tab goes to make room (lib/docPanels.ts).
 */
import type { RepoDiffTarget } from "./repoDiff.ts";
import type { DiffFindLine } from "./repoDiffFind.ts";

/** The line a note is being written on, and the quote it goes with. */
export interface Writing { line: DiffFindLine; quote: string }

interface DiffNoteDraft {
  writing: Writing;
  text: string;
  open: boolean;
}

const diffTargetDrafts = new Map<string, DiffNoteDraft>();
interface DiffLineDraft { text: string; quote: string }
const diffLineDrafts = new Map<string, DiffLineDraft>();

type NoteTarget = Pick<RepoDiffTarget, "machineId" | "paneId" | "directory" | "scope" | "base" | "head" | "path">;

function diffTargetDraftKey(target: NoteTarget): string {
  return `${target.machineId}\n${target.paneId ?? ""}\n${target.directory ?? ""}\n${target.scope}\n${target.base ?? ""}\n${target.head ?? ""}\n${target.path}`;
}

function diffLineDraftKey(target: NoteTarget, line: Pick<DiffFindLine, "side" | "line">): string {
  return `${diffTargetDraftKey(target)}\n${line.side}:${line.line}`;
}

const TARGET_STORAGE = "ovis:diff-note-target:", LINE_STORAGE = "ovis:diff-note-line:";

function targetDraftAt(key: string): DiffNoteDraft | null {
  const mem = diffTargetDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(TARGET_STORAGE + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiffNoteDraft>;
    if (parsed.writing && typeof parsed.text === "string") {
      return { writing: parsed.writing, text: parsed.text, open: parsed.open === true };
    }
  } catch {}
  return null;
}

function lineDraftAt(key: string): DiffLineDraft | null {
  const mem = diffLineDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(LINE_STORAGE + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiffLineDraft>;
    if (typeof parsed.text === "string" && typeof parsed.quote === "string") return { text: parsed.text, quote: parsed.quote };
  } catch {}
  return null;
}

function keepAt<T extends { text: string }>(drafts: Map<string, T>, storage: string, key: string, draft: T | null): void {
  if (draft === null || draft.text.trim() === "") {
    drafts.delete(key);
    try { window.sessionStorage?.removeItem(storage + key); } catch {}
    return;
  }
  drafts.set(key, draft);
  try { window.sessionStorage?.setItem(storage + key, JSON.stringify(draft)); } catch {}
}

export const readDiffTargetDraft = (target: NoteTarget): DiffNoteDraft | null => targetDraftAt(diffTargetDraftKey(target));

export function writeDiffTargetDraft(target: NoteTarget, draft: DiffNoteDraft | null): void {
  keepAt(diffTargetDrafts, TARGET_STORAGE, diffTargetDraftKey(target), draft);
}

export const readDiffLineDraft = (target: NoteTarget, line: Pick<DiffFindLine, "side" | "line">): DiffLineDraft | null => lineDraftAt(diffLineDraftKey(target, line));

export function writeDiffLineDraft(target: NoteTarget, writing: Writing, text: string): void {
  keepAt(diffLineDrafts, LINE_STORAGE, diffLineDraftKey(target, writing.line), { text, quote: writing.quote });
}

/** Whether a note stands open on the diff with words in it. */
export function hasDiffNote(target: NoteTarget): boolean {
  const draft = readDiffTargetDraft(target);
  return draft !== null && draft.open && draft.text.trim() !== "";
}

/** The drafts under `prefix`, those a reload left in storage among them. */
function keysUnder(drafts: ReadonlyMap<string, unknown>, storage: string, prefix: string): string[] {
  const keys = new Set([...drafts.keys()].filter((key) => key.startsWith(prefix)));
  try {
    const kept = window.sessionStorage;
    for (let index = 0; index < kept.length; index++) {
      const key = kept.key(index);
      if (key?.startsWith(storage + prefix)) keys.add(key.slice(storage.length));
    }
  } catch {}
  return [...keys];
}

/** How often a note was carried to each diff: a viewer that drew the diff before must read its note again. */
const carried = new Map<string, number>();
export const diffNotesCarried = (target: NoteTarget): number => carried.get(diffTargetDraftKey(target)) ?? 0;

/**
 * The notes written beside pane `from` go to `to`, which shows its diffs from now on. Two notes on one line become one,
 * the words of `to` first. Where both have a note open on different lines of a diff, that of `to` stays open and the
 * other waits on its line, as a note does when another line is pressed.
 */
export function carryDiffNotes(machineId: string, from: string, to: string): void {
  const before = `${machineId}\n${from}\n`, after = `${machineId}\n${to}\n`;
  const show = (key: string, draft: DiffNoteDraft): void => {
    keepAt(diffTargetDrafts, TARGET_STORAGE, key, draft);
    carried.set(key, (carried.get(key) ?? 0) + 1);
  };
  for (const key of keysUnder(diffLineDrafts, LINE_STORAGE, before)) {
    const draft = lineDraftAt(key);
    if (draft === null) continue;
    const there = after + key.slice(before.length);
    const held = lineDraftAt(there);
    const joined = held === null || held.text === draft.text ? draft : { ...held, text: `${held.text}\n\n${draft.text}` };
    keepAt(diffLineDrafts, LINE_STORAGE, there, joined);
    keepAt(diffLineDrafts, LINE_STORAGE, key, null);
    const target = there.slice(0, there.lastIndexOf("\n"));
    const open = targetDraftAt(target);
    if (open !== null && there === `${target}\n${open.writing.line.side}:${open.writing.line.line}`) show(target, { ...open, text: joined.text });
  }
  for (const key of keysUnder(diffTargetDrafts, TARGET_STORAGE, before)) {
    const draft = targetDraftAt(key);
    const there = after + key.slice(before.length);
    if (draft !== null && targetDraftAt(there)?.open !== true) show(there, { ...draft, text: lineDraftAt(`${there}\n${draft.writing.line.side}:${draft.writing.line.line}`)?.text ?? draft.text });
    keepAt(diffTargetDrafts, TARGET_STORAGE, key, null);
  }
}
