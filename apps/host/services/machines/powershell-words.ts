/** What a PowerShell command that failed on a Windows PC said, in words a person can read. */

export const POWERSHELL_FAILED = "PowerShell failed";
/** where the text decoder's name for a Windows code page is not `windows-<number>` */
const DECODER_NAMES: Record<string, string> = { 932: "shift_jis", 936: "gbk", 950: "big5", 866: "ibm866" };

/**
 * What PowerShell 5 says on stderr over a pipe: its error records serialized as CLIXML, the
 * text in `<S S="Error">` elements with `_x000D__x000A_` for newlines. The words, nothing else.
 */
export function decodeClixml(stderr: string): string {
  const lines: string[] = [];
  for (const [, text] of stderr.matchAll(/<S S="Error">([^<]*)<\/S>/g)) {
    const decoded = text!.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
    lines.push(decoded);
  }
  const message = lines.join("").replace(/\r\n/g, "\n").trim();
  return message || stderr.replace(/#< CLIXML[\s\S]*/, "").trim() || POWERSHELL_FAILED;
}

const unreadable = (text: string): boolean => text.includes("\uFFFD");
const utf8 = new TextDecoder();

/** whether some of these bytes are not the UTF-8 a script's output is set to, but came in the PC's own code page */
export const inCodePage = (said: Uint8Array): boolean => unreadable(utf8.decode(said));

/** The decoder for the code page `chcp` answered, by the number in it alone; null for no number, and for one there is no decoder for (850, 437). */
export function codePageDecoder(answer: string): TextDecoder | null {
  const page = /\d{3,5}/.exec(answer)?.[0];
  if (page === undefined) return null;
  // Bun decodes these too, though its types name only a few
  try { return new TextDecoder((DECODER_NAMES[page] ?? `windows-${page}`) as ConstructorParameters<typeof TextDecoder>[0]); } catch { return null; }
}

/**
 * `decoder`: the PC's code page's (null: not known), for each line that is not UTF-8: a Windows program a script runs writes
 * its own lines beside PowerShell's. One that stays unreadable is left out, and what failed is said in its place. The `** `
 * lines are this side's ssh about the connection (OpenSSH 10.1), before anything the PC said.
 */
export function powerShellWords(said: Uint8Array, decoder: TextDecoder | null): string {
  // no byte of a character is a line break in any of these encodings
  const text = Buffer.from(said).toString("latin1").split("\n").map((line) => {
    const bytes = Buffer.from(line, "latin1");
    return (decoder && inCodePage(bytes) ? decoder : utf8).decode(bytes).replace(/\r$/, "");
  }).join("\n");
  const lines = (text.includes("#< CLIXML") ? decodeClixml(text) : text).split("\n").filter((line) => !line.startsWith("** "));
  const read = lines.filter((line) => !unreadable(line)), words = read.join("\n").trim();
  return read.length === lines.length && words !== "" ? words : `${words}\n${POWERSHELL_FAILED}`.trim();
}
