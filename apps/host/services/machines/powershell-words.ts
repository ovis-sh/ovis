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

/** The decoder for the code page `chcp` answered, by the number in it alone; null for no number, and for one there is no decoder for (850, 437). */
export function codePageDecoder(answer: string): TextDecoder | null {
  // the last one: the account's shell may print lines of its own first
  const page = answer.match(/\d{3,5}/g)?.at(-1);
  if (page === undefined) return null;
  // Bun decodes these too, though its types name only a few
  try { return new TextDecoder((DECODER_NAMES[page] ?? `windows-${page}`) as ConstructorParameters<typeof TextDecoder>[0]); } catch { return null; }
}

/**
 * The lines to show: PowerShell's errors alone where it serialized them, without the `** ` lines, which are this side's ssh
 * about the connection (OpenSSH 10.1). `decoder`: the PC's code page's (null: not known), for each part that is not UTF-8.
 */
function shown(said: Uint8Array, decoder: TextDecoder | null): string[] {
  // a part is a line or one CLIXML element, all of which come on one line: no byte of a character is a line break or a `<` in any of these encodings
  const text = Buffer.from(said).toString("latin1").split(/(?<=\n)|(?=<)/).map((part) => {
    const bytes = Buffer.from(part, "latin1"), read = utf8.decode(bytes);
    return decoder && unreadable(read) ? decoder.decode(bytes) : read;
  }).join("").replace(/\r\n/g, "\n");
  return (text.includes("#< CLIXML") ? decodeClixml(text) : text).split("\n").filter((line) => !line.startsWith("** "));
}

/** whether something to show is not the UTF-8 a script's output is set to, but came in the PC's own code page */
export const inCodePage = (said: Uint8Array): boolean => shown(said, null).some(unreadable);

/** What a failed command said. A line that stays unreadable is left out, and `failed` said in its place. */
export function powerShellWords(said: Uint8Array, decoder: TextDecoder | null, failed = POWERSHELL_FAILED): string {
  const lines = shown(said, decoder), read = lines.filter((line) => !unreadable(line)), words = read.join("\n").trim();
  return read.length === lines.length && words !== "" ? words : `${words}\n${failed}`.trim();
}
