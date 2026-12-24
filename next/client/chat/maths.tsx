import katex from "katex";
import "katex/contrib/copy-tex";
import "katex/dist/katex.min.css";
import { type ReactNode, useMemo } from "react";

/** Deeper in braces than anybody writes: KaTeX has a second and more to read thousands of them, and the page stands still. */
const DEEP = 100;
function tooDeep(tex: string): boolean {
  let depth = 0;
  for (const sign of tex.replace(/\\./gs, "")) if (sign === "{") { if (++depth > DEEP) return true; } else if (sign === "}" && depth > 0) depth--;
  return false;
}

/**
 * A formula, or `written` where it is none that KaTeX knows. KaTeX makes signs and lines out of it and escapes all else;
 * as it trusts nobody by default, links, pictures and classes in it are refused. `maxSize`: nothing in it covers the page.
 */
export function Maths({ tex, block, written }: { tex: string; block: boolean; written: ReactNode }) {
  const html = useMemo(() => {
    // Korean in a formula is fine
    try { return tooDeep(tex) ? null : katex.renderToString(tex, { displayMode: block, strict: "ignore", maxSize: 30, maxExpand: 500 }); } catch { return null; }
  }, [tex, block]);
  if (html === null) return <>{written}</>;
  return <span className={block ? "block max-w-full overflow-x-auto overflow-y-hidden overscroll-x-contain py-1" : "maths"} dangerouslySetInnerHTML={{ __html: html }} />;
}
