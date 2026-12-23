import { createConnection } from "node:net";

/** The frames of herdr-core's connections (its schema/README.md): `[channel u32][kind u8][length u32][payload]`. */
const DATA = 0, CREDIT = 1, CLOSE = 2, HEAD = 9;
function frame(channel: number, kind: number, payload: string | Uint8Array): Buffer {
  const body = Buffer.from(payload as string), head = Buffer.alloc(HEAD);
  head.writeUInt32LE(channel, 0);
  head[4] = kind;
  head.writeUInt32LE(body.length, 5);
  return Buffer.concat([head, body]);
}

/** Where a first paint ends, and what stands before each screen of it: a clear for the main one, a switch for the alternate one. */
const END = "\x1b[?9001";
const SCREEN = /^[\s\S]*(?:\x1b\[H\x1b\[2J|\x1b\[\?1049h)/;
/** Any escape sequence but a colour or a style. */
const NOT_STYLE = /\x1b(?:\[(?![\d;:]*m)[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[ -/]*[0-Z\\^-~])/g;

const KEYS: Record<string, number> = { enter: 13, tab: 9, esc: 27, space: 32, backspace: 127 };
const ARROWS: Record<string, string> = { up: "A", down: "B", right: "C", left: "D" };
const WITH: Record<string, number> = { shift: 1, alt: 2, ctrl: 4 };

/** The bytes of a key (`s`, `down`, `ctrl+u`) as a program in these modes reads it: the paint sets them as the program did. */
function bytesOf(key: string, paint: string): string {
  if (ARROWS[key]) return `\x1b${paint.includes("\x1b[?1h") ? "O" : "["}${ARROWS[key]}`;
  const [, modifiers, name] = /^((?:(?:shift|alt|ctrl)\+)*)(.+)$/.exec(key)!, held = modifiers!.split("+").filter(Boolean);
  const code = KEYS[name!] ?? ([...name!].length === 1 ? name!.codePointAt(0)! : undefined), mask = held.reduce((sum, one) => sum + WITH[one]!, 0);
  if (code === undefined) throw new Error(`No key ${key}`);
  // kitty's way, where a program asks for it: the keys whose old bytes mean two things
  if (/\x1b\[=[1-9]\d*;1u/.test(paint) && (mask || name === "esc")) return `\x1b[${code}${mask ? `;${mask + 1}` : ""}u`;
  if (key === "shift+tab") return "\x1b[Z";
  return `${held.includes("alt") ? "\x1b" : ""}${String.fromCodePoint(held.includes("ctrl") ? code & 31 : code)}`;
}

/**
 * Looks at a terminal, and types into it where `write` is given. herdr-core's own calls do not serve here: `terminal.read`
 * leaves the colours out, and `terminal.keys` holds a key until nobody has typed for 3 s and presses it on whatever is
 * there by then. An attached viewer gets a paint of the whole screen first, and what it types goes in at once.
 * It has the terminal's own size, as one that types sets it. Resolved once herdr-core has taken what was typed.
 */
export function attach(
  socket: string, { address, cols, rows }: { address: string; cols: number; rows: number },
  write?: (keys: (key: string) => string) => string, ms = 10_000,
): Promise<{ screen: string; alternate: boolean }> {
  return new Promise((resolve, reject) => {
    const connection = createConnection(socket);
    const decoder = new TextDecoder();
    let rest: Buffer = Buffer.alloc(0), framed = false, paint = "", seen: { screen: string; alternate: boolean } | undefined;
    const fail = (why: string): void => { connection.destroy(); reject(new Error(`terminal.attach: ${why}`)); };
    connection.setTimeout(ms, () => fail(`no answer in ${ms} ms`));
    connection.once("error", (error) => fail(error.message));
    connection.once("close", () => fail("closed without an answer"));
    connection.once("connect", () => connection.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { framed: true, generation: 1 } })}\n`));

    const answered = (line: Buffer): void => {
      const { error } = JSON.parse(line.toString()) as { error?: { message: string } };
      if (error) fail(error.message);
    };
    const took = (channel: number, kind: number, payload: Buffer): void => {
      if (channel === 0) return answered(payload);
      if (kind === CLOSE) {
        if (!seen) return fail("the terminal ended");
        connection.destroy();
        return resolve(seen);
      }
      if (kind !== DATA || seen) return;
      const credit = Buffer.alloc(4);
      credit.writeUInt32LE(payload.length);
      connection.write(frame(channel, CREDIT, credit));
      paint += decoder.decode(payload, { stream: true });
      const end = paint.indexOf(END);
      if (end < 0) return;
      const all = paint.slice(0, end), shown = all.replace(SCREEN, "");
      seen = { screen: shown.replace(NOT_STYLE, "").replaceAll("\r\n", "\n"), alternate: all.includes("\x1b[?1049h") };
      if (write) connection.write(frame(channel, DATA, write((key) => bytesOf(key, shown))));
      connection.write(frame(channel, CLOSE, ""));
    };
    connection.on("data", (part: Buffer) => {
      rest = Buffer.concat([rest, part]);
      try {
        if (!framed) {
          const end = rest.indexOf("\n");
          if (end < 0) return;
          answered(rest.subarray(0, end));
          framed = true;
          rest = rest.subarray(end + 1);
          connection.write(frame(0, DATA, JSON.stringify({ jsonrpc: "2.0", id: 2, method: "terminal.attach", params: { terminal: address, cols, rows, observe: !write } })));
        }
        for (let length; rest.length >= HEAD && rest.length >= (length = HEAD + rest.readUInt32LE(5)); rest = rest.subarray(length)) {
          took(rest.readUInt32LE(0), rest[4]!, rest.subarray(HEAD, length));
        }
      } catch (error) { fail(error instanceof Error ? error.message : String(error)); }
    });
  });
}
