/**
 * Trims trailing horizontal whitespace (spaces/tabs) on each line and trailing blank lines
 * from copied terminal text, matching Ghostty's `clipboard-trim-trailing-spaces` default.
 * Preserves leading indentation, internal blank lines, and CRLF vs LF line endings.
 */
export function trimCopiedText(text: string): string {
  if (text === "") return "";
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+(\r?)$/, "$1"))
    .join("\n")
    .replace(/(?:\r?\n)+$/, "");
}
