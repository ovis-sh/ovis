/** Between these an answer says which of Codex's memories it used. That is for Codex itself, and its own screen leaves it out. */
const CITES = "<oai-mem-citation>", ENDS = "</oai-mem-citation>";
/** No text has these: one stands for the tag that is asked about, the other for what was taken out, so that all around it stands as it did. */
const ASKED = "\uFDD0", GONE = "\uFDD1";

/** Whether that tag stands in code, as Markdown has it. */
function isInCode(text: string): boolean {
  let found = false;
  const look = (code: string): string => { found ||= code.includes(ASKED); return ""; };
  Bun.markdown.render(text, { code: look, codespan: look });
  return found;
}

/** An answer without what it says of the memories it used. In code the same words are somebody's, and stay with all that comes after them. */
export function withoutMemories(text: string): string {
  let left = text;
  for (let at = left.indexOf(CITES); at >= 0; at = left.indexOf(CITES, at)) {
    // a sign of code in the lines after it says nothing of this one: it may be of what is said there of a memory
    const line = left.indexOf("\n", at), end = left.indexOf(ENDS, at);
    if (isInCode(left.slice(0, at) + ASKED + left.slice(at + CITES.length, line < 0 ? undefined : line))) at += CITES.length;
    else left = left.slice(0, at) + GONE + (end < 0 ? "" : left.slice(end + ENDS.length));
  }
  return left.replaceAll(GONE, "");
}
