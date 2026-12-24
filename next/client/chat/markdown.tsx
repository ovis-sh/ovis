import { Globe } from "lucide-react";
import { Marked, type Token, type Tokens } from "marked";
import cjkFriendly from "marked-cjk-friendly";
import { Fragment, memo, type ReactNode } from "react";
import { Code } from "./code.tsx";
import { Drawing, isDrawing } from "./drawing.tsx";

/** Reads the text only; what is shown is made here from what it read, so nothing an agent writes becomes HTML. */
const reader = new Marked(cjkFriendly());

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
    case "code": return <Code code={token["text"]} language={String(token["lang"] ?? "").split(/[\s{,:]/)[0]!.toLowerCase()} />;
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
    case "escape": return token["text"];
    case "strong": return <strong>{inline(token.tokens)}</strong>;
    case "em": return <em>{inline(token.tokens)}</em>;
    case "del": return <del>{inline(token.tokens)}</del>;
    case "codespan": return <code>{token["text"]}</code>;
    case "br": return <br />;
    // the list draws its own
    case "checkbox": return null;
    // a picture elsewhere is a link: loading it would tell its server who reads
    case "link": case "image": return link(token["href"], token["text"] && token.type === "image" ? token["text"] : inline(token.tokens));
    default: return token.raw;
  }
}

/** Only what leads to the web is a link: a path on the PC waits for the box that shows files. */
const link = (href: string, shown: ReactNode): ReactNode =>
  /^(?:https?:|mailto:)/i.test(href) ? <a className="web" href={href} target="_blank" rel="noreferrer"><Globe aria-hidden />{shown}</a> : <span title={href}>{shown}</span>;

/** Text with `&lt;` and the like as the signs they stand for, which the browser knows; the pattern lets no tag through. */
const plain = (text: string): string => text.replace(/&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/gi, (sign) => { field.innerHTML = sign; return field.value; });
const field = document.createElement("textarea");
