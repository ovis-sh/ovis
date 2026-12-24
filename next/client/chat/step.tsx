import { Check, Circle, Copy, LoaderCircle, X } from "lucide-react";
import { Fragment, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { Detail } from "../../protocol/v1.ts";
import { withoutPart } from "../box/files.ts";
import { t } from "./words.ts";
import { copy } from "../copy.ts";
import { Drawing, isDrawing } from "./drawing.tsx";
import { BoxAddress } from "./markdown.tsx";
import { more as words } from "./more-words.ts";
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

/** What a step shows by its beginning: a press shows all of it, and one more the beginning again. */
function Folded({ many, size, children }: { many: number; /** All of it in letters. */ size: number; children: (open: boolean) => ReactNode }) {
  const [open, setOpen] = useState(false), long = many > LONG || size > 6_000, box = useRef<HTMLDivElement>(null);
  const fold = (): void => { setOpen(!open); if (open) upTo(box.current!); };
  return <div ref={box} className="flow-root">{children(open || !long)}
    {long && <button type="button" className="block min-h-8.5 w-full border-t border-line px-3 text-left font-mono text-dim select-none hover:bg-hover hover:text-text touch:min-h-11" aria-expanded={open} onClick={fold}>{open ? t.showLess : many > LONG ? t.allLines(many) : words.allSigns(size)}</button>}
  </div>;
}
/** A text by its lines, the first of them where it is long. */
function Long({ text, children }: { text: string; children?: ReactNode }) {
  const lines = text.replace(/\n+$/, "").split("\n");
  return <Folded many={lines.length} size={text.length}>{(open) => {
    const shown = open ? text : lines.slice(0, HEAD).join("\n").slice(0, 4_000);
    return <><CopyIt text={text} /><pre className={isDrawing(shown) ? "overflow-x-auto overscroll-x-contain px-3 py-2" : TEXT}>{children}<Drawing text={shown} /></pre></>;
  }}</Folded>;
}

type Sign = "+" | "-" | "@" | "";
const Lines = ({ lines }: { lines: readonly (readonly [Sign, string])[] }) => <Folded many={lines.length} size={0}>{(open) => <pre className="overflow-x-auto overscroll-x-contain py-2"><div className="w-max min-w-full">{(open ? lines : lines.slice(0, HEAD)).map(([sign, text], i) =>
  <div key={i} className={`px-3 ${sign === "+" ? "bg-done-soft" : sign === "-" ? "bg-blocked-soft" : sign === "@" ? "text-dim" : ""}`}>{sign === "@" ? text : `${sign || " "} ${text}`}{"\n"}</div>)}</div></pre>}</Folded>;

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
  let open = false;
  for (const line of text.split("\n")) {
    const [, what, path] = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(line) ?? [];
    if (path) { open = true; files.push({ path: path.trim(), more: what === "Update" ? "" : ` (${what!.toLowerCase()})`, lines: [] }); }
    // another one may follow
    else if (/^\*\*\* End Patch/.test(line)) open = false;
    else if (!open) continue;
    // the first place needs no sign that another one begins
    else if (!/^\*\*\* End/.test(line) && !(line.trim() === "@@" && files[files.length - 1]!.lines.length === 0)) files[files.length - 1]!.lines.push(/^[+-]/.test(line) ? [line[0] as Sign, line.slice(1)] : /^(?:@@|\*\*\*)/.test(line) ? ["@", line] : ["", line.slice(1)]);
  }
  return <>{files.map(({ path, more, lines }, i) => <Fragment key={i}><File path={path} more={more} />{lines.some(([, line]) => line) && <Lines lines={lines} />}</Fragment>)}</>;
}

/** The steps of a plan, by how far each is. */
function Plan({ steps }: { steps: readonly Record<string, unknown>[] }) {
  return <ul className="flex flex-col gap-1 px-3 py-2 font-sans text-sm">{steps.map(({ status, content, step, title }, i) => {
    const [Sign, tint, look, said] = status === "completed" ? [Check, "text-done", "text-dim", words.stepIs.done] as const : status === "in_progress" ? [LoaderCircle, "text-accent", "", words.stepIs.now] as const
      : status === "cancelled" ? [X, "text-dim", "text-dim line-through", words.stepIs.dropped] as const : [Circle, "text-dim", "", words.stepIs.open] as const;
    return <li key={i} className={`flex gap-2 ${look}`}><Sign size={13} className={`mt-1 flex-none ${tint}`} /><span><span className="sr-only">{said} </span>{[content, step, title].find((said) => typeof said === "string") as string | undefined}</span></li>;
  })}</ul>;
}

interface Asked { header: string; question: string; options: { label: string; description: string; preview: string }[]; /** null where the answer does not say. */ answer: string[] | null }
/** What an agent asked with its tool for that, and what was answered: Claude Code writes `"question"="answer"`, Codex the answers by the id of each. */
export function askedIn(input: Given, answer: string): Asked[] | null {
  const list: unknown[] = Array.isArray(input["questions"]) ? input["questions"] : Array.isArray(input["choices"]) ? [{ question: input["question"], options: input["choices"] }] : [], text = (value: unknown): string => typeof value === "string" ? value : "";
  let byId: Record<string, { answers?: unknown } | undefined> = {};
  try { byId = Object(JSON.parse(answer)?.answers); } catch { /* words */ }
  const asked = list.map((one): Asked => {
    const { id, header, question, options } = Object(one), own = byId[text(id)]?.answers, head = `"${text(question)}"="`, at = answer.indexOf(head);
    const [, said] = at < 0 ? [] : /^([^]*?)"(?=, "|\. |\.?$| (?:user notes|selected preview):)/.exec(answer.slice(at + head.length)) ?? [];
    return {
      header: text(header), question: text(question), answer: Array.isArray(own) ? own.map(String) : said === undefined ? null : [said],
      options: (Array.isArray(options) ? options : []).map((option) => typeof option === "string" ? { label: option, description: "", preview: "" } : { label: text(option?.label), description: text(option?.description), preview: text(option?.preview) }),
    };
  });
  return asked.length > 0 && asked.every(({ question, options }) => question && options.every(({ label }) => label)) ? asked : null;
}

/** Each question with its choices. Several that were chosen stand in one answer, with somebody's own words among them. */
const Questions = ({ asked }: { asked: readonly Asked[] }) => <ol className="flex flex-col gap-3 px-3 py-2 font-sans text-sm">{asked.map(({ header, question, options, answer }, i) => {
  const all = answer?.map((said) => `, ${said}, `) ?? [], isChosen = (label: string): boolean => all.some((said) => said.includes(`, ${label}, `));
  const own = options.reduce((left, { label }) => left.replace(`, ${label}, `, ", "), all.join("").replaceAll(", , ", ", ")).replace(/^[, ]+|[, ]+$/g, "").replace(/^user_note: /, "");
  const line = (label: string, chosen: boolean, more?: ReactNode): ReactNode => <li key={label} className={`flex gap-2 ${chosen ? "" : "text-dim"}`}>{chosen ? <Check size={13} className="mt-1 flex-none text-done" /> : <Circle size={13} className="mt-1 flex-none" />}<div className="min-w-0 flex-1 wrap-anywhere">{chosen && <span className="sr-only">{words.answer} </span>}{label}{more}</div></li>;
  return <li key={i}>{header && <p className="text-xs text-dim">{header}</p>}<p className="font-medium wrap-anywhere whitespace-pre-wrap text-strong">{question}</p>
    <ul className="mt-1.5 flex flex-col gap-1">{options.map(({ label, description, preview }) => line(label, isChosen(label), <>{description && <p className="text-xs text-dim">{description}</p>}{preview && <pre className="mt-1 overflow-x-auto overscroll-x-contain rounded-sm bg-raised p-2 text-xs/normal"><Drawing text={preview} /></pre>}</>))}{own && line(own, true)}</ul></li>;
})}</ol>;

/** What a tool was given, the way a person reads it: a command, a change, a question, a plan, a file, or else each thing by its name. null where its line said all of it. `whole`: what came of it stands there too. */
function given(input: Given, summary: string, answer: string, ok: boolean | null): { shown: ReactNode; whole?: boolean } {
  const told = new Set<string>(), named = (names: readonly string[], of: Record<string, unknown> = input): string | undefined => { const name = names.find((name) => typeof of[name] === "string"); if (name !== undefined) told.add(name); return of[name!] as string | undefined; };
  const list = (value: unknown): Record<string, unknown>[] | null => Array.isArray(value) && value.length > 0 && value.every((item) => item !== null && typeof item === "object") ? value as Record<string, unknown>[] : null;
  const patch = [input["patch"], input["patchText"]].find((text): text is string => typeof text === "string" && text.includes("*** ")), around = input["script"];
  // what else the script did has an answer of its own
  if (patch) return { shown: <><Patch text={patch} />{typeof around === "string" && <Long text={around} />}</>, whole: typeof around !== "string" && ok === true };
  const file = named(["file_path", "path", "filePath", "notebook_path", "target_file", "TargetFile", "AbsolutePath", "Path"]), head = file && <File path={file} />;
  const was = ["old_string", "oldText", "old_str", "oldString", "Target"], is = ["new_string", "newText", "new_str", "newString", "Replacement"];
  const edits = (list(input["edits"]) ?? [input]).filter((edit) => [...was, ...is].some((name) => typeof edit[name] === "string"));
  if (edits.length > 0) return { shown: <>{head}{edits.map((edit, i) => <Lines key={i} lines={linesOf(named(was, edit) ?? "", named(is, edit) ?? "")} />)}</>, whole: ok === true };
  const asked = askedIn(input, answer);
  if (asked) return { shown: <Questions asked={asked} />, whole: asked.every(({ answer }) => answer) && !/" (?:user notes|selected preview):/.test(answer) };
  const steps = list(input["todos"]) ?? list(input["plan"]);
  if (steps) return { shown: <Plan steps={steps} /> };
  // a script says more than the first command it runs
  const script = named(["script"]), command = named(["command", "cmd", "CommandLine"]), content = script === undefined && command === undefined ? named(["content", "file_text", "Content"]) : undefined;
  const others = Object.entries(input).filter(([name, value]) => !told.has(name) && !(name === "description" && value === summary));
  const rest = others.length > 0 && <Long text={others.map(([name, value]) => `${name}: ${typeof value === "string" ? value : JSON.stringify(value, null, 1)}`).join("\n")} />;
  if (script !== undefined) return { shown: <><Long text={script} />{rest}</> };
  if (command !== undefined) return { shown: <><Long text={command}><span className="mr-2 text-accent select-none" aria-hidden>$</span></Long>{head}{rest}</> };
  return { shown: content !== undefined ? <>{head}<Long text={content} />{rest}</> : head || rest ? <>{head}{rest}</> : null };
}

/** All of one step: what the tool was given, and what it answered. A change that went well says all there is. */
export function Step({ detail: { given: input, answer }, ok, summary }: { detail: Detail; ok: boolean | null; summary: string }) {
  const { shown, whole } = given(input, summary, answer ?? "", ok), said = answer?.trim() && !whole ? answer : null;
  if (!shown && said === null) return <p className="px-3 pb-2 text-xs text-dim">{t.nothingMore}</p>;
  return <div className="mb-2 divide-y divide-hair overflow-hidden rounded-md border border-hair-strong bg-code font-mono text-xs/normal">{shown}{said !== null && <Long text={said} />}</div>;
}
