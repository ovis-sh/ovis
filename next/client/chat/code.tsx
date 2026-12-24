import { Check, Copy, WrapText } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { TOOL } from "../parts.tsx";
import { t } from "../words.ts";
import { later } from "../later.ts";
import { Drawing, isDrawing } from "./drawing.tsx";
import { upTo } from "./scroll.ts";

/** The highlighter's word for a language that people name otherwise. */
const NAMES: Record<string, string> = {
  javascript: "js", jsx: "js", mjs: "js", cjs: "js", typescript: "ts", tsx: "ts", mts: "ts", python: "py", rust: "rs", golang: "go", sh: "bash", shell: "bash", zsh: "bash",
  console: "bash", yml: "yaml", patch: "diff", cpp: "c", "c++": "c", h: "c", cs: "java", kotlin: "java", kt: "java", swift: "rs", scss: "css", svg: "xml", vue: "html", svelte: "html",
  jsonc: "json", json5: "json", dockerfile: "docker", makefile: "make", markdown: "md", perl: "pl",
};
/** Longer code stays plain: colours are not worth a phone standing still. */
const MOST = 60_000;

export interface Token { text: string; type: string | undefined }

/** Null for code that is too long for colours. */
export async function coloured(code: string, language: string): Promise<Token[] | null> {
  if (code.length > MOST) return null;
  // comes with the first code on the screen, after the page itself
  const { tokenize } = await import("@speed-highlight/core");
  const tokens: Token[] = [];
  await tokenize(code, NAMES[language] ?? language, (text, type) => { tokens.push({ text, type }); });
  return tokens;
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  return <button type="button" className={`${TOOL} w-auto min-w-8.5 grid-flow-col gap-1 px-1.5 font-sans`} aria-label={copied ? t.copied : t.copy} title={t.copy} onClick={() => { void copy(text).then(setCopied); }}>
    {copied ? <Check size={13} className="text-done" /> : <Copy size={13} />}<span className="touch:hidden" aria-hidden>{copied ? t.copied : t.copy}</span></button>;
}

/** The clipboard is there only on a page with HTTPS; elsewhere a hidden field does it. */
export async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* the other way */ }
  const field = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  field.style.cssText = "position:fixed;opacity:0";
  document.body.append(field);
  field.focus();
  field.select();
  try { return document.execCommand("copy"); } finally { field.remove(); }
}

const usePicture = later(() => import("./picture.tsx"));
const isPicture = (code: string, language: string): boolean => code.length <= MOST && /^(?:svg|xml|html)?$/.test(language) && /^\s*(?:<\?xml\s[^?]*\?>\s*)?<svg[\s>][^]*<\/svg>\s*$/.test(code);

/** `title`: the file it is of, where the agent says so. */
interface Written { code: string; language: string; title?: string | undefined }
/** Of code with more lines than this so many are shown; a picture drawn with boxes is cut only when it is taller. */
const LONG = 30, HEAD = 20, WHOLE = 60;

/** Code, or the picture that somebody drew as SVG. */
export const Code = memo(function Code(written: Written) {
  const drawn = isPicture(written.code, written.language), part = usePicture(drawn), plain = <Listing {...written} />;
  return drawn && part ? <part.Figure code={written.code}>{plain}</part.Figure> : plain;
});

function Listing({ code: whole, language, title }: Written) {
  const lines = whole.replace(/\n$/, "").split("\n"), long = lines.length > (/[┌╭╔][─━═]/.test(whole) ? WHOLE : LONG);
  const [open, setOpen] = useState(false), code = long && !open ? lines.slice(0, HEAD).join("\n") : whole, box = useRef<HTMLElement>(null);
  const fold = (): void => { setOpen(!open); if (open) upTo(box.current!); };
  const [done, setDone] = useState<{ code: string; tokens: Token[] } | null>(null);
  const tokens = done?.code === code ? done.tokens : null;
  const drawn = isDrawing(code);
  const [wrap, setWrap] = useState(false);
  useEffect(() => {
    if (!language || drawn) return;
    let here = true;
    // a language it does not know stays plain
    coloured(code, language).then((tokens) => { if (here && tokens) setDone({ code, tokens }); }, () => {});
    return () => { here = false; };
  }, [code, language, drawn]);
  return (
    <figure ref={box} className="overflow-hidden rounded-xl border border-hair-strong bg-code">
      <figcaption className="flex select-none items-center border-b border-hair bg-code-head py-1 pr-2 pl-3 font-mono text-xs text-dim"><span className="min-w-0 flex-1 truncate">{title ?? language}{title && language && <span className="ml-2 opacity-75">{language}</span>}{lines.length > 5 && <span className="ml-2 opacity-75">· {t.lines(lines.length)}</span>}</span>
        <button type="button" className={`${TOOL} aria-pressed:text-accent`} aria-label={t.wrap} title={t.wrap} aria-pressed={wrap} onClick={() => setWrap(!wrap)}><WrapText size={13} /></button><CopyButton text={whole} /></figcaption>
      <pre className={`overflow-x-auto overscroll-x-contain px-4 py-3 text-sm/[1.6] ${wrap ? "break-words whitespace-pre-wrap" : ""}`}><code>{tokens ? tokens.map(({ text, type }, i) => type ? <span key={i} className={`c-${type}`}>{text}</span> : text) : <Drawing text={code} />}</code></pre>
      {long && <button type="button" className="block min-h-8.5 w-full border-t border-line px-3 text-left font-mono text-xs text-dim select-none hover:bg-hover hover:text-text touch:min-h-11" aria-expanded={open} onClick={fold}>{open ? t.showLess : t.allLines(lines.length)}</button>}
    </figure>
  );
}
