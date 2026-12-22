import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { holdingCore, PAINTS } from "../core/holding-core.fake.ts";
import * as agy from "./agy-selection.ts";
import { type CardMove, MOVES, plays } from "./card-moves.fixture.ts";
import { answer, card, heldScreen, omoFormScreen, omoTypingScreen, omoWidget, withOmo, withPane, type Pane } from "./prompt.answers.fixture.ts";
import { trustsAnswered } from "./prompt-askings.ts";
import * as recordCards from "./record-cards.ts";

// A question's or menu's key on herdr-core: hc holds one sent by name until nobody has typed for 3 s and presses it on
// what is there by then, and the attach that a key goes on at once takes time as well. The agent can show its next card,
// or none, meanwhile. The keys of an approval, one step at a time: prompt-core-approval.test.ts.
const ANOTHER = "another card";
const recorded = (name: string): string => readFileSync(new URL(`../fixtures/${name}.txt`, import.meta.url), "utf8");

/** The key Ovis pressed, from the bytes that reached the program in the modes of `PAINTS`; one hc pressed by name says so. */
const NAMES: Record<string, string> = {
  "\r": "enter", "\t": "tab", " ": "space", s: "text:s", "\u001b": "esc", "\u001b[27u": "esc",
  "\u0003": "ctrl+c", "\u001b[99;5u": "ctrl+c", "\u0004": "ctrl+d", "\u001b[100;5u": "ctrl+d", "\u000b": "ctrl+k", "\u001b[107;5u": "ctrl+k", "\u0015": "ctrl+u", "\u001b[117;5u": "ctrl+u",
  ...Object.fromEntries([["up", "A"], ["down", "B"], ["right", "C"], ["left", "D"]].flatMap(([name, letter]) => [
    [`\u001b[${letter}`, name], [`\u001b[1;1:1${letter}`, name], [`\u001b[1;3${letter}`, `alt+${name}`], [`\u001b[1;3:1${letter}`, `alt+${name}`],
  ])),
};
const named = (input: string): string => input.endsWith(" by name") ? input : NAMES[JSON.parse(input) as string] ?? input;

/**
 * The pane on herdr-core. Another card comes up while hc holds a key sent by name, or while the attach of key number
 * `changesAt` opens. `pressed`: each key the program got, and whether that was on another card; one typed as the
 * person's own input, for whose end hc would hold their next chat message, says so.
 */
function onCore(pane: Pane, paint: string, takes: (key: string) => void, changesAt?: number, another: () => void = () => { pane.screen = ANOTHER; }) {
  const pressed: string[] = [];
  let attaches = 0, other = false;
  const change = (): void => { other = true; another(); };
  const core = holdingCore(join(pane.root, "core"), {
    herdr: join(pane.root, "herdr.sock"), paint, held: change,
    painted: () => { if (attaches++ === changesAt) change(); },
    typed: () => { pressed.push("typed by the person:"); },
    reached: (input) => {
      const key = named(input);
      pressed.push(other ? `${key} on ${ANOTHER}` : key);
      if (!other) takes(key);
    },
  });
  return { pressed, [Symbol.dispose]: () => { core[Symbol.dispose](); } };
}

async function play(move: CardMove, paint: string, changesAt?: number) {
  let result: Awaited<ReturnType<typeof answer>> | undefined;
  let pressed: string[] = [];
  trustsAnswered.delete("p_1");
  await withPane(move.agent, move.status ?? "blocked", move.draw(move.start ?? 0, []), async (pane) => {
    using core = onCore(pane, paint, plays(pane, move), changesAt);
    result = await answer((await card())!.id, move.choice);
    ({ pressed } = core);
  });
  return { result, pressed };
}

/** Cards answered with a key of their own instead of a row. */
const KEYS: CardMove[] = [
  { name: "a message Claude holds: Discard", agent: "claude", status: "idle", rows: 1, draw: () => heldScreen("❯ helloworld test"), choice: { option_index: 1 }, sent: ["ctrl+c"] },
  { name: "Copilot's question: Decline", agent: "copilot", rows: 1, draw: () => recorded("copilot-1.0.121-ask"), choice: { option_index: 2 }, sent: ["ctrl+d"] },
  { name: "Copilot's question: Cancel", agent: "copilot", rows: 1, draw: () => recorded("copilot-1.0.121-ask"), choice: { option_index: 3 }, sent: ["esc"] },
  { name: "an answer typed into OmO's form: Discard it", agent: "omo", rows: 1, draw: () => omoTypingScreen(omoFormScreen(2), "x"), choice: { option_index: 1 }, sent: ["esc"] },
];
const copilotAsks = () => spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, source) =>
  source === "copilot-question" ? { id: "session\0ask", command: JSON.stringify(["Pick a color", ["Red", "Blue"]]), unchanged: () => true, stillForeground: async () => true, foregroundUnchanged: () => true } : null);
/** what the program of `move` asks of the keys it reads: Codex asks for event types too */
const paintOf = ({ agent }: CardMove): string => agent === "codex" ? PAINTS.kittyEvents : PAINTS.kitty;

test.each([...MOVES, ...KEYS].flatMap((move) => [[move.name, "its keyboard mode", move] as const, [move.name, "no keyboard mode", move] as const]))(
  "presses a card's keys at once on herdr-core, never on the card that comes up later: %s (%s)", async (_, mode, move) => {
    using _calls = copilotAsks();
    expect(await play(move, mode === "no keyboard mode" ? PAINTS.legacy : paintOf(move))).toEqual({ result: { status: 200, code: undefined }, pressed: move.sent });
  });

test.each([...MOVES, ...KEYS].map((move) => [move.name, move] as const))("presses no key of a card once another comes up while the key's attach opens on herdr-core: %s", async (_, move) => {
  using _calls = copilotAsks();
  // omp's older multiple choice is looked at before its first key alone, on either runtime
  for (const at of move.name === "omp's multiple choice" ? [0] : move.sent.keys()) {
    expect({ at, ...await play(move, paintOf(move), at) }).toEqual({ at, result: { status: 409, code: "prompt_changed" }, pressed: move.sent.slice(0, at) });
  }
});

test("presses no key once Antigravity shows the same question in another conversation while the key's attach opens on herdr-core", async () => {
  for (const changesAt of [undefined, 0]) await withPane("agy", "blocked", recorded("agy-1.5.6-ask"), async (pane) => {
    let conversation = "first";
    using _selected = spyOn(agy, "agySelection").mockImplementation(async () => conversation);
    const prompt = (await card())!;
    using core = onCore(pane, PAINTS.kitty, () => { pane.screen = "Working…"; }, changesAt, () => { conversation = "second"; });
    const { status } = await answer(prompt.id, { option_index: 0 });
    expect([status, core.pressed]).toEqual(changesAt === undefined ? [200, ["enter"]] : [409, []]);
  });
});

test("goes back to Codex's earlier question at once on herdr-core, never on the card that comes up later", async () => {
  for (const changesAt of [undefined, 0]) await withPane("codex", "blocked", recorded("question-steps-codex-0.166.0-q2"), async (pane) => {
    using core = onCore(pane, PAINTS.kittyEvents, () => { pane.screen = recorded("question-steps-codex-0.166.0-q1"); }, changesAt);
    const { status } = await answer((await card())!.id, { step_back: true });
    expect([status, core.pressed]).toEqual(changesAt === undefined ? [200, ["left"]] : [409, []]);
  });
});

test.skipIf(process.platform !== "linux")("opens OmO's pending question at once on herdr-core, or not at all once it is gone", async () => {
  for (const changesAt of [undefined, 0]) await withOmo(async (pane) => {
    let at = 0;
    pane.screen = omoWidget();
    const prompt = (await card())!;
    using core = onCore(pane, PAINTS.kitty, (key) => {
      if (key === "down") at += 1;
      pane.screen = key === "enter" ? "Working…" : omoFormScreen(at);
    }, changesAt);
    const { status, code } = await answer(prompt.id, { option_index: 1 });
    expect([status, code, core.pressed]).toEqual(changesAt === undefined ? [200, undefined, ["alt+up", "down", "enter"]] : [409, "prompt_changed", []]);
  });
});
