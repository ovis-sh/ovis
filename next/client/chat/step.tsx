import { Check, Circle, Copy, LoaderCircle } from "lucide-react";
import { Fragment, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { Detail } from "../../protocol/v1.ts";
import { withoutPart } from "../box/files.ts";
import { t } from "../words.ts";
import { copy } from "../copy.ts";
import { Drawing, isDrawing } from "./drawing.tsx";
import { BoxAddress } from "./markdown.tsx";
import { upTo } from "./scroll.ts";

type Given = Detail["given"];
/** Of an answer with more lines than this so many are shown. */
const LONG = 30, HEAD = 20;
const TEXT = "break-words whitespace-pre-wrap px-3 py-2";

function CopyIt({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const timer = setTimeout(() => setDone(false), 1_500); return () => clearTimeout(timer); }, [done]);
  return <button type="button" className="float-right mt-1 mr-1 ml-1 grid size-7 flex-none place-items-center rounded-sm text-dim hover:bg-hover touch:size-11" aria-label={done ? t.copied : t.copy} title={t.copy} onClick={() => void copy(text).then(setDone)}>{done ? <Check size={13} className="text-done" /> : <Copy size={13} />}</button>;
}

/** The file a step worked on, at the head of what it did there. */
function File({ path, more = "" }: { path: string; more?: string }) {
  const address = useContext(BoxAddress)(withoutPart(path));
  return <p className="px-3 py-2 break-all text-strong">{address === null ? path : <a className="underline decoration-dim decoration-dotted underline-offset-3 hover:text-accent" href={address}>{path}</a>}<span className="text-dim">{more}</span></p>;
}

type Sign = "+" | "-" | "@" | "";
const Lines = ({ lines }: { lines: readonly (readonly [Sign, string])[] }) => <pre className="overflow-x-auto overscroll-x-contain py-2"><div className="w-max min-w-full">{lines.map(([sign, text], i) =>
  <div key={i} className={`px-3 ${sign === "+" ? "bg-done-soft" : sign === "-" ? "bg-blocked-soft" : sign === "@" ? "text-dim" : ""}`}>{sign === "@" ? text : `${sign || " "} ${text}`}{"\n"}</div>)}</div></pre>;

/** What became of the lines of a text. Two long ones are told apart by their beginnings and ends alone. */
export function linesOf(before: string, after: string): [Sign, string][] {
  const old = before === "" ? [] : before.replace(/\n$/, "").split("\n"), now = after === "" ? [] : after.replace(/\n$/, "").split("\n");
  let from = 0, end = 0;
  while (from < old.length && from < now.length && old[from] === now[from]) from++;
  while (end < old.length - from && end < now.length - from && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  const a = old.slice(from, old.length - end), b = now.slice(from, now.length - end), same = (line: string): [Sign, string] => ["", line], told: [Sign, string][] = old.slice(0, from).map(same);
  if (a.length * b.length > 250_000) told.push(...a.map((line): [Sign, string] => ["-", line]), ...b.map((line): [Sign, string] => ["+", line]));
  else {
    // by how many lines the rest of both have in common
    const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    for (let i = 0, j = 0; i < a.length || j < b.length;) {
      if (i < a.length && j < b.length && a[i] === b[j]) { told.push(same(a[i]!)); i++; j++; }
      else if (i < a.length && (j === b.length || common[i + 1]![j]! >= common[i]![j + 1]!)) told.push(["-", a[i++]!]);
      else told.push(["+", b[j++]!]);
    }
  }
  return [...told, ...old.slice(old.length - end).map(same)];
}

/** Each file of a patch as Codex writes one. */
function Patch({ text }: { text: string }) {
  const files: { path: string; more: string; lines: [Sign, string][] }[] = [];
  for (const line of text.split("\n")) {
    const [, what, path] = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line) ?? [];
    if (path) files.push({ path: path.trim(), more: what === "Update" ? "" : ` (${what!.toLowerCase()})`, lines: [] });
    else if (files.length > 0 && !/^\*\*\* End/.test(line) && line !== "@@") files[files.length - 1]!.lines.push(/^[+-]/.test(line) ? [line[0] as Sign, line.slice(1)] : /^(?:@@|\*\*\*)/.test(line) ? ["@", line] : ["", line.slice(1)]);
  }
  return <>{files.map(({ path, more, lines }, i) => <Fragment key={i}><File path={path} more={more} />{lines.some(([, line]) => line) && <Lines lines={lines} />}</Fragment>)}</>;
}

/** The steps of a plan, by how far each is. */
function Plan({ steps }: { steps: readonly Record<string, unknown>[] }) {
  return <ul className="flex flex-col gap-1 px-3 py-2 font-sans text-sm">{steps.map(({ status, content, step, title }, i) => {
    const Sign = status === "completed" ? Check : status === "in_progress" ? LoaderCircle : Circle;
    return <li key={i} className={`flex gap-2 ${status === "completed" ? "text-dim" : ""}`}><Sign size={13} className={`mt-1 flex-none ${status === "completed" ? "text-done" : status === "in_progress" ? "text-accent" : "text-dim"}`} />{[content, step, title].find((words) => typeof words === "string") as string | undefined}</li>;
  })}</ul>;
}

/** What a tool was given, the way a person reads it: a command, a change, a plan, a file, or else each thing by its name. */
function given(input: Given, summary: string): { shown: ReactNode; change?: true } {
  const text = (...names: string[]): string | undefined => names.map((name) => input[name]).find((value) => typeof value === "string") as string | undefined;
  const list = (value: unknown): Record<string, unknown>[] | null => Array.isArray(value) && value.length > 0 && value.every((item) => item !== null && typeof item === "object") ? value as Record<string, unknown>[] : null;
  const file = text("file_path", "path", "notebook_path", "target_file", "TargetFile", "AbsolutePath"), command = text("command", "cmd", "CommandLine"), content = text("content", "file_text");
  if (command !== undefined) return { shown: <div className="flow-root"><CopyIt text={command} /><pre className={TEXT}><span className="mr-2 text-accent select-none" aria-hidden>$</span>{command}</pre></div> };
  if (text("patch")?.includes("*** ")) return { shown: <Patch text={text("patch")!} />, change: true };
  const was = ["old_string", "oldText", "old_str"], is = ["new_string", "newText", "new_str"], word = (of: Record<string, unknown>, names: string[]): string => String(names.map((name) => of[name]).find((value) => typeof value === "string") ?? "");
  const edits = (list(input["edits"]) ?? [input]).filter((edit) => [...was, ...is].some((name) => typeof edit[name] === "string"));
  if (edits.length > 0) return { shown: <>{file && <File path={file} />}{edits.map((edit, i) => <Lines key={i} lines={linesOf(word(edit, was), word(edit, is))} />)}</>, change: true };
  const steps = list(input["todos"]) ?? list(input["plan"]);
  if (steps) return { shown: <Plan steps={steps} /> };
  if (file && content !== undefined) return { shown: <><File path={file} /><pre className={TEXT}>{content}</pre></> };
  const others = Object.entries(input).filter(([name, value]) => value !== file && !(name === "description" && value === summary));
  return { shown: <>{file && <File path={file} />}{others.length > 0 && <pre className={TEXT}>{others.map(([name, value], i) => <Fragment key={name}>{i > 0 && "\n"}<span className="text-dim">{name}: </span>{typeof value === "string" ? value : JSON.stringify(value, null, 1)}</Fragment>)}</pre>}</> };
}

function Answer({ text }: { text: string }) {
  const lines = text.replace(/\n+$/, "").split("\n"), long = lines.length > LONG || text.length > 6_000, [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  const shown = long && !open ? lines.slice(0, HEAD).join("\n").slice(0, 4_000) : text;
  const fold = (): void => { setOpen(!open); if (open) upTo(box.current!); };
  return <div ref={box} className="flow-root"><CopyIt text={text} />
    <pre className={isDrawing(shown) ? "overflow-x-auto overscroll-x-contain px-3 py-2" : TEXT}><Drawing text={shown} /></pre>
    {long && <button type="button" className="block min-h-8.5 w-full border-t border-line px-3 text-left text-dim select-none hover:bg-hover hover:text-text touch:min-h-11" aria-expanded={open} onClick={fold}>{open ? t.showLess : t.allLines(lines.length)}</button>}
  </div>;
}

/** All of one step: what the tool was given, and what it answered. A change that went well says all there is. */
export function Step({ detail: { given: input, answer }, ok, summary }: { detail: Detail; ok: boolean | null; summary: string }) {
  const { shown, change } = given(input, summary);
  return <div className="mb-2 divide-y divide-hair overflow-hidden rounded-md border border-hair-strong bg-code font-mono text-xs/normal">{shown}{answer?.trim() && !(change && ok) && <Answer text={answer} />}</div>;
}
