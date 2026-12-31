import { expect, it } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Entry } from "../../../../packages/wire/v1.ts";
import type { Sent } from "../outbox.ts";
import type { ChatView } from "./reader.ts";
import { found } from "./rows.ts";

/** What the terminal hands on of a message, and an agent writes down: no control character, and one kind of line break. */
const recorded = (text: string): string => text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\t\n]/gu, "").trimEnd();

it("knows a message from here again in the record of its agent, also one with the colours of a log in it (#8910)", () => {
  const text = fc.array(fc.constantFrom("Fix it", "\x1b[31mred\x1b[0m", "\x07", "\v", "\f", "\t", "\r\n", "\n\n", "  ", "한글", "👍", "! ls", "$ ls"), { minLength: 1, maxLength: 12 }).map((parts) => parts.join("")).filter((text) => recorded(text).trim() !== "");
  fc.assert(fc.property(text, text, (text, other) => {
    const sent = { request: "1", made: 1, state: "delivered", what: { kind: "message", text, files: [], conversation: "a", after: null } } as unknown as Sent;
    const has = (words: string): ReturnType<typeof found> => found([sent], { conversation: "a", entries: [{ type: "user", id: "e", at: 2, text: words, files: [] } as Entry] } as unknown as ChatView);
    expect(has(recorded(text)).get("1")).toBe("a e");
    const plain = (words: string): string => recorded(words).replace(/\s+/g, " ").trim().replace(/^! ?/, "! ");
    expect(has(recorded(other)).has("1")).toBe(plain(other) === plain(text));
  }), { examples: [["\x1b[31mred\x1b[0m", "red"], ["Fix\vit\fnow", "Fix it now"]] });
});
