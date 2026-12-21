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

export function readDiffTargetDraft(target: NoteTarget): DiffNoteDraft | null {
  const key = diffTargetDraftKey(target);
  const mem = diffTargetDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(`ovis:diff-note-target:${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiffNoteDraft>;
    if (parsed.writing && typeof parsed.text === "string") {
      return { writing: parsed.writing, text: parsed.text, open: parsed.open === true };
    }
  } catch {}
  return null;
}

export function writeDiffTargetDraft(target: NoteTarget, draft: DiffNoteDraft | null): void {
  const key = diffTargetDraftKey(target);
  if (draft === null || draft.text.trim() === "") {
    diffTargetDrafts.delete(key);
    try { window.sessionStorage?.removeItem(`ovis:diff-note-target:${key}`); } catch {}
    return;
  }
  diffTargetDrafts.set(key, draft);
  try { window.sessionStorage?.setItem(`ovis:diff-note-target:${key}`, JSON.stringify(draft)); } catch {}
}

export function readDiffLineDraft(target: NoteTarget, line: Pick<DiffFindLine, "side" | "line">): DiffLineDraft | null {
  const key = diffLineDraftKey(target, line);
  const mem = diffLineDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(`ovis:diff-note-line:${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiffLineDraft>;
    if (typeof parsed.text === "string" && typeof parsed.quote === "string") return { text: parsed.text, quote: parsed.quote };
  } catch {}
  return null;
}

export function writeDiffLineDraft(target: NoteTarget, writing: Writing, text: string): void {
  const key = diffLineDraftKey(target, writing.line);
  if (text.trim() === "") {
    diffLineDrafts.delete(key);
    try { window.sessionStorage?.removeItem(`ovis:diff-note-line:${key}`); } catch {}
    return;
  }
  const draft = { text, quote: writing.quote };
  diffLineDrafts.set(key, draft);
  try { window.sessionStorage?.setItem(`ovis:diff-note-line:${key}`, JSON.stringify(draft)); } catch {}
}

/** Whether a note stands open on the diff with words in it. */
export function hasDiffNote(target: NoteTarget): boolean {
  const draft = readDiffTargetDraft(target);
  return draft !== null && draft.open && draft.text.trim() !== "";
}
