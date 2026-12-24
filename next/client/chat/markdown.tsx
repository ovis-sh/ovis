import { Globe } from "lucide-react";
import { Marked, type Token, type Tokens } from "marked";
import cjkFriendly from "marked-cjk-friendly";
import { createContext, Fragment, memo, type ReactNode, useContext } from "react";
import { later } from "../later.ts";
import { withoutPart } from "../box/files.ts";
import { isLocalPage } from "../box/pages.ts";
import { Code } from "./code.tsx";
import { Drawing, isDrawing } from "./drawing.tsx";
import { formulas } from "./formula.ts";

/** Reads the text only; what is shown is made here from what it read, so nothing an agent writes becomes HTML. */
const reader = new Marked(cjkFriendly(), { extensions: formulas });

// what draws comes with the first thing to draw, and until then its text stands there
const useMaths = later(() => import("./maths.tsx")), useDiagram = later(() => import("./diagram.tsx"));
function Formula({ tex, block, written }: { tex: string; block: boolean; written: ReactNode }) {
  const part = useMaths();
  return part ? <part.Maths {...{ tex, block, written }} /> : <>{written}</>;
}
function Diagram({ code, children }: { code: string; children: ReactNode }) {
  const part = useDiagram();
  return part ? <part.Diagram code={code}>{children}</part.Diagram> : children;
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  // thousands of quotes in quotes are too deep for the stack; one such answer must not take the chat with it
  try { return <>{blocks(reader.lexer(text))}</>; } catch { return <p className="whitespace-pre-wrap">{text}</p>; }
});

const each = (tokens: readonly Token[] | undefined, show: (token: Token) => ReactNode): ReactNode => tokens?.map((token, i) => <Fragment key={i}>{show(token)}</Fragment>);
const blocks = (tokens: readonly Token[]): ReactNode => each(tokens, block);
const inline = (tokens: readonly Token[] | undefined, text = ""): ReactNode => tokens ? each(tokens, words) : plain(text);

function block(token: Token): ReactNode {
  switch (token.type) {
    case "space": case "def": case "checkbox": return null;
    case "code": { const code = token["text"], language = String(token["lang"] ?? "").split(/[\s{,:]/)[0]!.toLowerCase(); const plain = <Code code={code} language={language} />;
      // while it is still being written it is only the beginning of one
      if (!/^ {0,3}(```+|~~~+)(?![`~])[^]*\n {0,3}\1[`~]*\s*$/.test(token.raw)) return plain;
      return language === "mermaid" ? <Diagram code={code}>{plain}</Diagram> : language === "math" ? <Formula tex={code} block written={plain} /> : plain; }
    case "maths": return <p className="whitespace-pre-wrap"><Formula tex={token["text"]} block written={token.raw.trimEnd()} /></p>;
    case "heading": { const Heading = `h${Math.min(6, token["depth"] + 2)}` as "h3"; return <Heading>{inline(token.tokens)}</Heading>; }
    case "hr": return <hr />;
    case "blockquote": return <blockquote>{blocks(token.tokens ?? [])}</blockquote>;
    case "list": return list(token as Tokens.List);
    case "table": return table(token as Tokens.Table);
    case "paragraph": return isDrawing(token.raw) ? <pre className="overflow-x-auto overscroll-x-contain text-sm/normal"><Drawing text={token.raw.trimEnd()} /></pre> : <p>{inline(token.tokens, token["text"])}</p>;
    // the words of a list item
    case "text": return inline(token.tokens, token["text"]);
    default: return <p>{token.raw}</p>;
  }
}

function list({ ordered, start, items }: Tokens.List): ReactNode {
  const rows = items.map((item, i) => <li key={i} className={item.task ? "task" : undefined}>
    {item.task && <input type="checkbox" checked={item.checked ?? false} readOnly disabled />}
    {blocks(item.tokens)}
  </li>);
  return ordered ? <ol start={start === "" ? 1 : start}>{rows}</ol> : <ul>{rows}</ul>;
}

function table({ header, rows }: Tokens.Table): ReactNode {
  const cell = (Cell: "th" | "td") => ({ tokens, align }: Tokens.TableCell, i: number) => <Cell key={i} style={align ? { textAlign: align } : undefined}>{inline(tokens)}</Cell>;
  return (
    <div className="overflow-x-auto overscroll-x-contain"><table>
      <thead><tr>{header.map(cell("th"))}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>{row.map(cell("td"))}</tr>)}</tbody>
    </table></div>
  );
}

function words(token: Token): ReactNode {
  switch (token.type) {
    case "text": return inline(token.tokens, token["text"]);
    case "maths": return <Formula tex={token["text"]} block={false} written={token.raw} />;
    case "escape": return token["text"];
    case "strong": return <strong>{inline(token.tokens)}</strong>;
    case "em": return <em>{inline(token.tokens)}</em>;
    case "del": return <del>{inline(token.tokens)}</del>;
    case "codespan": { const code = <code>{token["text"]}</code>; return isLocalPage(token["text"]) ? <Link href={token["text"]}>{code}</Link> : FILE.test(token["text"]) ? <OfThePc path={token["text"]}>{code}</OfThePc> : code; }
    case "br": return <br />;
    // the list draws its own
    case "checkbox": return null;
    // a picture elsewhere is a link: loading it would tell its server who reads
    case "link": case "image": return <Link href={token["href"]}><Within.Provider value>{token["text"] && token.type === "image" ? token["text"] : inline(token.tokens)}</Within.Provider></Link>;
    default: return token.raw;
  }
}

function Link({ href, children }: { href: string; children: ReactNode }) {
  const address = useContext(BoxAddress);
  if (useContext(Within)) return children;
  if (!/^(?:https?:|mailto:)/i.test(href)) return <OfThePc path={href}>{children}</OfThePc>;
  const box = isLocalPage(href) ? address(href) : null;
  return <a className="web" href={box ?? href} {...box ? {} : { target: "_blank", rel: "noreferrer" }}><Globe aria-hidden />{children}</a>;
}

/** The address of the box that shows a file or a local page of the PC, as the text names it; null where it has none. `whole`: all of it is the name of a file, also `notes:12`. */
export const BoxAddress = createContext<(named: string, whole?: boolean) => string | null>(() => null);
/** In the words of a link, which leads where it says and not to a file they name. */
const Within = createContext(false);
/** A word that is surely a file: it has a folder before it and an end after its name. */
const FILE = /^(?:~\/|\.{0,2}\/|\.{1,2}\\|[a-z]:[\\/])?(?:[\p{L}\p{N}\p{M}_@.+-]+[\\/])+[\p{L}\p{N}\p{M}_@+-][\p{L}\p{N}\p{M}_@.+-]*\.[a-z\d]{1,8}(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)?$/iu;

function OfThePc({ path, children }: { path: string; children: ReactNode }) {
  const address = useContext(BoxAddress);
  if (useContext(Within)) return children;
  // what else has a scheme leads to another program or another PC, and `#part` to a place in the same text; `a.ts:12` is a file
  if (/^(?:(?!file:\/\/(?:localhost)?\/|[^:]+\.[a-z\d]+:\d+(?::\d+)?$)[a-z][a-z\d+.-]+:|#|$)/i.test(path)) return <span title={path}>{children}</span>;
  let plain = withoutPart(path).replace(/^file:\/\/(?:localhost)?/i, "");
  try { plain = decodeURIComponent(plain); } catch { /* a percent sign of its own */ }
  // file:///C:/a.ts
  plain = plain.replace(/^\/(?=[a-z]:[\\/])/i, "");
  const file = address(plain);
  return file === null ? <span title={path}>{children}</span> : <a className="file" href={file}>{children}</a>;
}

/** Text with `&lt;` and the like as the signs they stand for, which the browser knows; the pattern lets no tag through. */
const plain = (text: string): string => text.replace(/&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/gi, (sign) => { field.innerHTML = sign; return field.value; });
const field = document.createElement("textarea");
