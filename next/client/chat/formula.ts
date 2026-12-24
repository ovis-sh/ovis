import type { TokenizerAndRendererExtension } from "marked";

/** From the start of a line to the end of one, over several lines, none of them empty. */
const BLOCK = /^ {0,3}(?:\$\$((?:(?!\$\$|\n[ \t]*\n)[^])+)\$\$|\\\[((?:(?!\\\]|\n[ \t]*\n)[^])+)\\\])[ \t]*(?:\n+|$)/;
/** In a line. Sums of money (`$5 and $10`), and names in a shell (`$HOME/$USER`), are none. */
const INLINE = /^(?:\\\((.+?)\\\)|(?!\$\d[\d.,]*\s+\p{L})\$([^\s$\\`]|[^\s$`][^\n$`]*[^\s$\\`])\$(?![A-Za-z\d_${#@*(`]))/u;

const formula = (found: RegExpExecArray | null) => found ? { type: "maths", raw: found[0], text: (found[1] ?? found[2])!.trim() } : undefined;
export const formulas: TokenizerAndRendererExtension[] = [
  { name: "maths", level: "block", start: (text) => /^ {0,3}(?:\$\$|\\\[)/m.exec(text)?.index, tokenizer: (text) => formula(BLOCK.exec(text)) },
  // a `$` right after a word begins none, and whoever reads the `$` no longer sees the word
  { name: "text", level: "inline", start: (text) => /[A-Za-z\d]+\$/.exec(text)?.index, tokenizer: (text) => { const raw = /^[A-Za-z\d]+\$/.exec(text)?.[0]; return raw ? { type: "text", raw, text: raw } : undefined; } },
  { name: "maths", level: "inline", start: (text) => /\\\(|\$/.exec(text)?.index, tokenizer: (text) => formula(INLINE.exec(text)) },
];
