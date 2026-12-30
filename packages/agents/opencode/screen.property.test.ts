import { expect, test } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";
import { shows, wrapped } from "../shown.fixture.ts";

const opencode = agentOf("opencode")!;

/** Its text goes on in the next row behind these signs too (packages/native/src/utf8.zig of opentui). */
const PARTS = /[^\s\-/\\.,;:!?()[\]{}]*[\s\-/\\.,;:!?()[\]{}]?/g;
const on = (back: string, text: string): string => `\x1b[0m\x1b[38;2;238;238;238m\x1b[48;2;${back}m${text}\x1b[0m`, OUT = "10;10;10", BOX = "20;20;20", FOOT = "30;30;30", CHOSEN = "250;178;131";

/**
 * The box in which OpenCode 2 asks (packages/tui/src/routes/session/permission.tsx), in the colours of the recorded ones: no higher than 15 rows,
 * unless somebody has it fill the screen, and what has no room is left out without a sign.
 */
function asks(title: string, about: string, pane: number, fills: number): { screen: string; full: boolean } {
  const isNarrow = pane < 80, inner = pane - 5, named = title ? wrapped(title, inner - 7, PARTS) : [], rows = about.split("\n").flatMap((line) => wrapped(line, inner - 5, PARTS));
  const above = 3 + named.length, under = isNarrow ? 6 : 4, height = Math.max(fills, Math.min(15, above + rows.length + under)), room = height - above - under;
  const row = (back: string, text: string): string => `${on(OUT, "  ")}${on(BOX, "┃")}${text}${on(back, " ".repeat(Math.max(0, inner - Bun.stringWidth(Bun.stripANSI(text)))))}${on(OUT, "  ")}`, foot = (text = ""): string => row(FOOT, on(FOOT, `  ${text}`));
  const buttons = `${["Allow once", "Always allow", "Reject"].map((label, at) => on(at === 0 ? CHOSEN : FOOT, ` ${label} `)).join(on(FOOT, " "))}`, keys = `ctrl+f ${fills ? "minimize" : "fullscreen"}  ⇆ select  enter confirm`;
  return {
    full: height >= 15,
    screen: ["", "  Here it comes.", "", ...["", "  △ Permission required", ...named.map((words, at) => `    ${at === 0 ? "→" : " "} ${words}`), "", ...Array.from({ length: room }, (_, at) => `  ${rows[at] ?? ""}`), ""].map((text) => row(BOX, on(BOX, text))),
      foot(), row(FOOT, `${on(FOOT, "  ")}${buttons}${isNarrow ? "" : on(FOOT, `   ${keys}`)}`), ...isNarrow ? [foot(), foot(keys)] : [], foot(), ""].join("\n"),
  };
}

const word = fc.string({ unit: fc.constantFrom("a", "e", "x", "0", "한", "$", "|", "'", "/", "-", ".", ";"), minLength: 1, maxLength: 30 });
/** Lines of a script, and such as the box itself has. */
const line = fc.oneof(
  { weight: 4, arbitrary: fc.tuple(fc.constantFrom("", "", "  ", "    "), fc.array(word, { minLength: 1, maxLength: 14 })).map(([indent, words]) => indent + words.join(" ")) },
  { weight: 2, arbitrary: fc.constant("") },
  { weight: 2, arbitrary: fc.constantFrom("Allow once || true", " Allow once   Always allow   Reject", "△ Permission required", "$ ls -la", "- ls *", "enter confirm", "rm -rf /srv/old", `cat ${"/a-long-one".repeat(14)}`) },
);
const command = fc.tuple(fc.constantFrom("ls -la", "set -e", "Allow once", "for i in 1 2 3; do"), fc.array(line, { maxLength: 12 })).map(([first, more]) => [first, ...more].join("\n").trimEnd());
/** What another tool than the shell is to do. */
const title = fc.oneof({ weight: 3, arbitrary: fc.constant("") }, { weight: 1, arbitrary: fc.array(word, { minLength: 1, maxLength: 9 }).map((parts) => `Edit /srv/${parts.join("/")}`) });

test("OpenCode's permission card has each line of the command as it is run, or says that it may be cut (#4533)", () => {
  const seven = ["set -e", "cd /srv/shop", "git fetch origin", "git checkout main", "npm ci", "npm run build", "npm test"];
  fc.assert(fc.property(title, command, fc.integer({ min: 44, max: 170 }), fc.constantFrom(0, 0, 0, 38), (title, command, pane, fills) => {
    const { screen, full } = asks(title, title ? command : `$ ${command}`, pane, fills), asked = opencode.question!(screen) || null;
    expect(asked?.options.map(({ label }) => label)).toEqual(["Allow once", "Always allow", "Reject"]);
    // what may be cut is read from the record, and where no call there has it nobody can allow it from a card
    expect(Boolean(asked!.cut)).toBe(full);
    if (!full) expect([asked!.about, shows(asked!.about, command)]).toEqual([asked!.about, true]);
    expect([asked!.text, shows(asked!.text, title || "Permission required")]).toEqual([asked!.text, true]);
  }), { examples: [
    ["", [...seven, "", "rm -rf /srv/old", "systemctl restart shop"].join("\n"), 119, 0],
    ["", "ls -la\n\nAllow once || true\nrm -rf /srv/old", 119, 0],
    ["", `ls -la${"\n".repeat(31)}rm -rf /srv/old`, 119, 38],
  ] });
});
