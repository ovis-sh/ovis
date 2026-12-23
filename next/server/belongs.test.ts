import { expect, it } from "bun:test";
import { belongs, holds } from "./belongs.ts";

const login = ["Fix the login", "npm test -- login", "**The login** works again, see [the test](login.test.ts)."];
const invoice = ["Write the invoice", "npm test -- login", "The invoice is in out/invoice.pdf."];
const PLAN = "Read the plan in ~/workspace/shop/plans/2026/december/the-";
const shown = (...lines: string[]): string => lines.join("\n");
const loginShown = ["❯ Fix the login", "● Bash(npm test -- login)", "  ⎿  2 pass", "● The login works", "  again, see the test."];

it.each([
  ["wrapped, marked and without its Markdown", loginShown, [invoice, login], 1],
  ["the one left before it stands further up", [...loginShown, "❯ Write the invoice", "● The invoice is in out/invoice.pdf."], [login, invoice], 1],
  ["a line that others said too is no evidence", ["● Bash(npm test -- login)"], [login, invoice], -1],
  ["a conversation of one line", ["❯ Write the invoice"], [login, invoice.slice(0, 1)], 1],
  ["short words only as a line of their own", ["❯ yes", "● ok", "yes, the token is okay"], [["on", "token"], ["yes", "ok"]], 1],
  ["one that ends the same but has more that is not there", ["❯ hi", "● Hello!"], [["Fix it", "Done.", "hi", "Hello!"], ["hi", "Hello!"]], 1],
  ["of two that begin alike the one that goes on as it does there", ["❯ Read the plan in ~/workspace/shop/plans/2026/december/the-", "  login.md and carry it out"], [[`${PLAN}invoice.md and carry it out`], [`${PLAN}login.md and carry it out`]], 1],
  ["also where both go on for long, and one ends sooner", ["❯ Read the plan in ~/workspace/shop/plans/2026/december/the-", "  login.md and carry it out"], [[`${PLAN}login.md`], [`${PLAN}login.md and carry it out`]], 1],
  ["nothing to compare", ["Welcome back!"], [[], login], -1],
] as const)("knows a terminal's record: %s", (_, lines, records, expected) => {
  expect(belongs(shown(...lines), records).at).toBe(expected);
});

it("stays in a conversation where another, that began as it did, has the words said just now", () => {
  const own = ["Fix the button", "The button is fixed. All tests pass."], fork = [...own, "Go on", "The next button is fixed too."];
  const just = shown(...own, "❯ Go on");
  expect(belongs(just, [own, fork], 0, true)).toEqual({ at: 0, ahead: true });
  // nor are words that stand in the line, and are not sent yet, anybody's
  expect(belongs(just, [own, fork], 0, true, "Go on")).toEqual({ at: 0, ahead: false });
  expect(belongs(shown("❯ Go on"), [["Go on", "It goes on."]], 0, true, "Go on").at).toBe(-1);
  // it went on with the other one: just now, or while nobody looked
  expect(belongs(shown(...fork), [own, fork], 0, true).at).toBe(1);
  expect(belongs(just, [own, fork], 0).at).toBe(1);
  // one that only says "ok" too is no fork
  const other = ["ok", "Write the invoice", "The invoice is written.", "And the reminder", "One moment."];
  expect(belongs(shown("Fix it", ...other.slice(0, -1)), [["Fix it", "ok"], other], 0, true).at).toBe(1);
});

it("knows the call that a dialog shows a part of", () => {
  const whole = "command: cd shop &&\ntouch part-40 && \\\ntouch part-41\ndescription: Create the parts";
  expect(holds(whole, "touch part-40 && \\\ntouch part-41\n\nCreate the parts")).toBe(true);
  expect(holds("file_path: a.ts\ncontent:\nexport const a = 1;\nexport const b = 2;", "60 export const a = 1;\n61 export const b = 2;")).toBe(true);
  expect(holds(whole, "rm -r build\nrm -r dist")).toBe(false);
  expect(holds(whole, "")).toBe(false);
});
