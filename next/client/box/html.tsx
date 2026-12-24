/** The HTML in a file that is read as a page, as READMEs have it: a logo in the middle, a row of badges, a table, a part that folds. */
import type { ReactNode } from "react";
import type { AsHtml } from "../chat/markdown.tsx";

/** These are shown as they are, without what else they were given: no look, no name and nothing that runs. */
const KEPT = new Set(["b", "strong", "i", "em", "u", "s", "del", "ins", "mark", "small", "sub", "sup", "kbd", "samp", "var", "code", "pre", "q", "cite", "abbr", "dfn", "p", "blockquote", "ul", "ol", "li", "dl", "dt", "dd", "figure", "figcaption", "summary", "thead", "tbody", "tfoot", "tr", "caption"]);
/** What of these stands between the tags is no text of the page. */
const LEFT_OUT = new Set(["script", "style", "template", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "svg", "math", "canvas", "audio", "video", "select", "textarea", "button", "form", "title", "link", "meta", "base"]);
/** No tag of anybody's is called so. */
const HOLE = `x-${crypto.randomUUID()}`;

/**
 * These parts of a text with the HTML among them, what the rest of them `show` in the places they have in it. The
 * browser reads the tags into a page of its own, which runs and loads nothing, and what is shown is made anew from what
 * that has: no markup of a file comes onto this page. undefined where a tag that was never closed took some of the text
 * for its own: then all of it stands as it was written.
 */
export const withHtml: AsHtml = (tokens, show, { linked, pictured }) => {
  const shown = new Set<number>();
  const { body } = new DOMParser().parseFromString(`<!doctype html><body>${tokens.map((token, i) => token.type === "html" ? token.raw : `<${HOLE} at="${i}"></${HOLE}>`).join("")}`, "text/html");
  const within = (node: ParentNode): ReactNode => { const all = [...node.childNodes].map(one); return all.length > 0 ? all : null; };
  const one = (node: ChildNode, key: number): ReactNode => {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
    if (!(node instanceof Element)) return null;
    const name = node.localName, said = (attribute: string): string => node.getAttribute(attribute)?.trim() ?? "", number = (attribute: string): number | undefined => Math.min(1_000, Number.parseInt(said(attribute), 10)) || undefined;
    if (name === HOLE) { const at = Number(said("at")); shown.add(at); return <Hole key={key}>{show(tokens[at]!)}</Hole>; }
    if (LEFT_OUT.has(name)) return null;
    const align = name === "center" ? "center" : /^(?:center|right|left)$/i.exec(said("align"))?.[0].toLowerCase() as "center" | undefined, look = align && { style: { textAlign: align } };
    if (KEPT.has(name)) { const Kept = name as "p"; return <Kept key={key} {...look}>{within(node)}</Kept>; }
    switch (name) {
      case "br": return <br key={key} />;
      case "hr": return <hr key={key} />;
      case "a": return <Hole key={key}>{said("href") ? linked(said("href"), within(node)) : within(node)}</Hole>;
      case "img": { const width = /^\d+%?$/.exec(said("width"))?.[0]; return said("src") && <span key={key} className="inline-block max-w-full align-middle" style={width ? { width: width.endsWith("%") ? width : `${width}px` } : undefined}>{pictured(said("src"), said("alt"))}</span>; }
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": { const Heading = `h${Math.min(6, Number(name[1]) + 2)}` as "h3"; return <Heading key={key} {...look}>{within(node)}</Heading>; }
      case "details": return <details key={key} open={node.hasAttribute("open")}>{within(node)}</details>;
      case "table": return <div key={key} className="overflow-x-auto overscroll-x-contain rounded-lg border border-hair bg-frame"><table>{within(node)}</table></div>;
      case "td": case "th": { const Cell = name as "td"; return <Cell key={key} {...look} colSpan={number("colspan")} rowSpan={number("rowspan")}>{within(node)}</Cell>; }
      case "div": case "center": case "section": case "article": case "header": case "footer": case "main": case "nav": case "aside": return <div key={key} {...look}>{within(node)}</div>;
      // the others are nothing but what is in them, as `span`, `font` and `picture`
      default: return <Hole key={key}>{within(node)}</Hole>;
    }
  };
  const all = within(body);
  return shown.size === tokens.filter(({ type }) => type !== "html").length ? all : undefined;
};
const Hole = ({ children }: { children: ReactNode }) => <>{children}</>;
