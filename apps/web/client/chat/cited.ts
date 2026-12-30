import type { TokenizerAndRendererExtension } from "marked";
import { isSure } from "./paths.ts";

const CITES = ":codex-file-citation{", CITED = /^:codex-file-citation\{(?:[ \t]*[a-z_]+="(?:[^"\\\n]|\\[^\n])*")+[ \t]*\}/;
/** The file that such a citation names; null where it names another thing, or more than one. */
function fileOf(citation: string): string | null {
  const said = new Map<string, string>();
  for (const [, name, value] of citation.matchAll(/([a-z_]+)=("(?:[^"\\]|\\.)*")/g)) {
    if (said.has(name!)) return null;
    try { said.set(name!, JSON.parse(value!) as string); } catch { return null; }
  }
  const path = said.get("path") ?? "";
  // only on this PC: to look at a path of a network, however it is written, a PC with Windows would call that network
  return /^(?:\/(?![\\/])|[A-Za-z]:[\\/])/.test(path) && !/\p{Cc}/u.test(path) && /^(?:source|output)$/.test(said.get("purpose") ?? "") && !said.has("mode") ? path : null;
}

/** A file that Codex made or read, as it names one among its words: `:codex-file-citation{path="/tmp/My report.pdf" purpose="output"}`. That is a link to it, by its name. */
export const cited: TokenizerAndRendererExtension = {
  name: "cited", level: "inline", start: (text) => { const at = text.indexOf(CITES); return at < 0 ? undefined : at; }, tokenizer(text) {
    const raw = CITED.exec(text)?.[0], path = raw ? fileOf(raw) : null, name = path?.split(/[\\/]/).at(-1);
    // its target is read as an address, in which `%20` is a blank and a place in the file stands behind a `#`; a name that may be more than one word is told as words of its own
    return raw && path && name ? { type: "link", raw, href: path.replace(/[%#]/g, encodeURIComponent), ...isSure(path) && { text: name }, tokens: [{ type: "text", raw: name, text: name }] } : undefined;
  },
};
