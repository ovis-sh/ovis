import { type CSSProperties, memo, useEffect, useMemo, useRef, useState } from "react";
import { coloured, type Token } from "../chat/code.tsx";
import { nameOf } from "./files.ts";

/** So many lines are drawn as one part, which costs nothing until it comes near. */
const PART = 200;

const languageOf = (path: string): string => { const name = nameOf(path).toLowerCase(); return name.includes(".") ? name.split(".").at(-1)! : name; };

/** The colours of a text, line by line: a comment over several lines is cut where they end. */
function byLine(tokens: readonly Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const { text, type } of tokens) text.split("\n").forEach((part, i) => {
    if (i > 0) lines.push([]);
    if (part) lines.at(-1)!.push({ text: part, type });
  });
  return lines;
}

/** A text with the numbers of its lines, which are not copied with it. */
export function Source({ path, text, wrap, line }: { path: string; text: string; wrap: boolean; line: number | null }) {
  const plain = useMemo(() => text.replace(/\n$/, "").split("\n").map((text): Token[] => [{ text, type: undefined }]), [text]);
  const [done, setDone] = useState<{ text: string; lines: Token[][] } | null>(null), box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    let here = true;
    // a language it does not know stays plain, and so does what is long
    coloured(text, languageOf(path)).then((tokens) => { if (here && tokens) setDone({ text, lines: byLine(tokens) }); }, () => {});
    return () => { here = false; };
  }, [path, text]);
  const lines = done?.text === text ? done.lines : plain, last = plain.length;
  const parts = useMemo(() => Array.from({ length: Math.ceil(last / PART) }, (_, i) => lines.slice(i * PART, Math.min(last, (i + 1) * PART))), [lines, last]);
  useEffect(() => { if (line !== null) box.current?.querySelector(`[data-n="${line}"]`)?.scrollIntoView({ block: "center" }); }, [line]);
  return (
    <pre ref={box} tabIndex={0} aria-label={nameOf(path)} className={`source min-h-0 flex-1 overflow-auto overscroll-contain py-2 text-sm/5 outline-none ${wrap ? "wraps" : ""}`} style={{ "--n": `${Math.max(3, String(last).length)}ch` } as CSSProperties}>
      {parts.map((lines, i) => <Part key={i} from={i * PART} lines={lines} mark={line} />)}
    </pre>
  );
}

const Part = memo(function Part({ from, lines, mark }: { from: number; lines: Token[][]; mark: number | null }) {
  return <div className="part" style={{ containIntrinsicSize: `auto 100% auto ${lines.length * 1.25}rem` }}>{lines.map((tokens, i) => (
    <div key={i} data-n={from + i + 1} className={from + i + 1 === mark ? "bg-accent-soft" : undefined}>{tokens.map(({ text, type }, i) => type ? <span key={i} className={`c-${type}`}>{text}</span> : text)}{"\n"}</div>
  ))}</div>;
});
