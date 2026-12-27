import { memo, type TextareaHTMLAttributes, useEffect, useMemo, useState } from "react";
import { coloured, MOST, type Token } from "../chat/colours.ts";
import { byLine } from "./lines.tsx";
import { languageOf } from "./source.tsx";
import "../chat/code.css";

/** The colours of the text `was` on what it became: what was typed inside a word, a comment or a string goes on in its colour, until its own are here. */
export function carried(tokens: readonly Token[], was: string, now: string): Token[] {
  if (was === now) return [...tokens];
  const least = Math.min(was.length, now.length);
  let from = 0, behind = 0;
  while (from < least && was[from] === now[from]) from++;
  while (behind < least - from && was.at(-1 - behind) === now.at(-1 - behind)) behind++;
  const before: Token[] = [], after: Token[] = [], until = was.length - behind;
  let at = 0, inside: string | undefined;
  for (const { text, type } of tokens) {
    const end = at + text.length;
    if (at < from) before.push({ text: text.slice(0, from - at), type });
    if (at < from && end > from) inside = type;
    if (end > until) after.push({ text: text.slice(Math.max(0, until - at)), type });
    at = end;
  }
  return [...before, { text: now.slice(from, now.length - behind), type: inside }, ...after].filter(({ text }) => text);
}

const Row = memo(({ tokens }: { tokens: readonly Token[] }) => <div>{tokens.map(({ text, type }, i) => type ? <span key={i} className={`c-${type}`}>{text}</span> : text)}{"\n"}</div>,
  (one, other) => one.tokens.length === other.tokens.length && one.tokens.every(({ text, type }, i) => text === other.tokens[i]!.text && type === other.tokens[i]!.type));

const TYPE = "px-4 py-2 font-mono text-sm leading-[calc(1.25rem*var(--file-lead))] [tab-size:8] [font-variant-ligatures:none] touch:text-field touch:leading-[max(1.5rem,calc(1.5rem*var(--file-lead)))]";
/** After a pause this long the colours of a longer text are made anew: until then those it had go along. */
const LONG = 5_000, PAUSE_MS = 150;

/**
 * A text that is written in, in the colours it is read in. They stand under the field, whose own letters nobody sees,
 * and both grow with the text: what scrolls is the box around them, so that no letter leaves its colour.
 */
export function Typed({ path, value, wrap, hidden, ...field }: { path: string; value: string; wrap: boolean; hidden: boolean } & Pick<TextareaHTMLAttributes<HTMLTextAreaElement>, "autoFocus" | "aria-label" | "onChange" | "onKeyDown">) {
  // it stays the same field however long the text becomes: another one would lose the keys
  const [draws] = useState(value.length <= MOST), [done, setDone] = useState<{ of: string; tokens: Token[] } | null>(null);
  useEffect(() => {
    if (!draws) return;
    let here = true;
    const wait = setTimeout(() => void coloured(value, languageOf(path)).then((tokens) => {
      // a highlighter that leaves out a sign would set all behind it off their places
      if (here) setDone(tokens && tokens.map(({ text }) => text).join("") === value ? { of: value, tokens } : null);
    }, () => {}), value.length > LONG ? PAUSE_MS : 0);
    return () => { here = false; clearTimeout(wait); };
  }, [value, path, draws]);
  const lines = useMemo(() => draws ? byLine(done ? carried(done.tokens, done.of, value) : [{ text: value, type: undefined }]) : [], [value, done, draws]);
  const rest = { value, spellCheck: false, autoCapitalize: "off", autoCorrect: "off", autoComplete: "off", ...field };
  if (!draws) return <textarea {...rest} className={`of-file min-h-0 w-full flex-1 resize-none bg-panel outline-none ${TYPE} ${wrap ? "" : "whitespace-pre"} ${hidden ? "hidden" : ""}`} />;
  const both = `${TYPE} col-start-1 row-start-1 m-0 ${wrap ? "whitespace-pre-wrap wrap-break-word" : "whitespace-pre"}`;
  return <div className={`of-file min-h-0 flex-1 overflow-auto overscroll-contain bg-panel ${hidden ? "hidden" : ""}`}>
    <div className={`grid min-h-full ${wrap ? "grid-cols-[minmax(0,1fr)]" : "w-max min-w-full"}`}>
      <div aria-hidden className={`pointer-events-none text-text select-none forced-colors:invisible ${both}`}>{lines.map((tokens, i) => <Row key={i} tokens={tokens} />)}</div>
      <textarea {...rest} className={`block size-full resize-none overflow-hidden border-0 bg-transparent text-text outline-none [-webkit-text-fill-color:transparent] selection:bg-accent/30 forced-colors:[-webkit-text-fill-color:currentcolor] ${both}`} />
    </div>
  </div>;
}
