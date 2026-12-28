import { useCallback, useEffect, useMemo, useState } from "react";
import { coloured, MOST, type Token } from "../chat/colours.ts";
import { nameOf } from "./files.ts";
import { byLine, type Line, Lines, Parts } from "./lines.tsx";
import { t } from "./words.ts";

export const languageOf = (path: string): string => { const name = nameOf(path).toLowerCase(); return name.includes(".") ? name.split(".").at(-1)! : name; };

/** The lines of each text in the colours of what `path` is; null until they are here, and for a language nobody knows or a long text. */
export function useColours(path: string, texts: readonly string[]): Token[][][] | null {
  const [done, setDone] = useState<{ of: readonly string[]; lines: Token[][][] } | null>(null);
  useEffect(() => {
    let here = true;
    Promise.all(texts.map((text) => coloured(text, languageOf(path)))).then((all) => {
      const lines = all.flatMap((tokens) => tokens ? [byLine(tokens)] : []);
      if (here && lines.length === texts.length) setDone({ of: texts, lines });
    }, () => {});
    return () => { here = false; };
  }, [path, texts]);
  return done?.of === texts ? done.lines : null;
}

/** So much of a text tells whether it has any colours: the highlighter takes a language it does not know as well, and gives it none. */
const PROBE = 2_000;
/** Whether one of these texts would have its colours and is only too long for them. */
export function useTooLong(path: string, texts: readonly string[]): boolean {
  const long = texts.find((text) => text.length > MOST), [found, setFound] = useState<string>();
  useEffect(() => {
    if (long === undefined) return;
    let here = true;
    coloured(long.slice(0, PROBE), languageOf(path)).then((tokens) => { if (here && tokens?.some(({ type }) => type)) setFound(long); }, () => {});
    return () => { here = false; };
  }, [path, long]);
  return long !== undefined && found === long;
}
export const TooLong = () => <p role="status" className="flex-none border-b border-hair px-4 py-2 text-sm text-dim">{t.longToColour}</p>;

/** A text with the numbers of its lines, which are not copied with it. */
export function Source({ path, text, wrap, line: mark, part = false }: { path: string; text: string; wrap: boolean; line: number | null; /** There is more of it than this. */ part?: boolean }) {
  const plain = useMemo(() => text.replace(/\n$/, "").split("\n"), [text]), texts = useMemo(() => [text], [text]), colours = useColours(path, texts)?.[0], isLong = useTooLong(path, texts);
  const line = useCallback((at: number): Line => ({ n: at + 1, text: colours?.[at] ?? plain[at]! }), [plain, colours]);
  return <>
    {mark !== null && mark > plain.length && <p role="status" className="flex-none border-b border-hair px-4 py-2 text-sm text-dim">{part ? t.notShownHere(mark) : t.noLine(mark, plain.length)}</p>}
    {isLong && <TooLong />}
    <Lines most={plain.length} mark={mark} wrap={wrap} label={nameOf(path)}><Parts count={plain.length} line={line} mark={mark} /></Lines>
  </>;
}
