import { expect, it } from "bun:test";
import { join } from "node:path";
import type { Runs } from "../protocol/v1.ts";
import { models as claude, runsAfter } from "./claude/models.ts";
import { models as codex, runs } from "./codex/models.ts";

const recorded = (name: string): Promise<string> => Bun.file(join(import.meta.dir, name)).text();
const LISTED = [["gpt-6.3-astra", "GPT-6.3-Astra"], ["gpt-6.2-astra", "GPT-6.2-Astra"], ["gpt-5.6-sol", "GPT-5.6-Sol"], ["gpt-5.6-luna", "GPT-5.6-Luna"]]
  .map(([id, name]) => ({ id: id!, name: name!, efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], usual: "low" }));

it.each([
  ["to a model above", "scrolled", { model: "gpt-6.2-astra" }, "up"],
  ["to the one it stands at", "scrolled", { model: "gpt-5.6-sol" }, "enter"],
  ["to one that is not in sight yet", "scrolled", { model: "gpt-5.6-luna" }, "down"],
  ["to an effort in the first list", "effort", { effort: "high" }, "up"],
  ["to one behind its last row", "effort", { effort: "ultra" }, "enter"],
  ["with the effort it had", "effort", { model: "gpt-6.3-astra" }, "enter"],
  ["to the second of the two greatest", "advanced", { effort: "ultra" }, "down"],
  // Enter would make it the default for all that comes after
  ["to the one it stands at, for this conversation alone", "advanced", { effort: "max" }, "s"],
] as const)("goes through the menus of Codex %s", async (_, menu, to, key) => {
  const press = codex.change({ request: "r", ...to }, { effort: "max" }, LISTED).press!(await recorded(`codex/recordings/0.179.0-models-${menu}-46.ansi`));
  expect(press).toMatchObject({ key });
});

it("leaves a menu of Codex that has not what is wanted", async () => {
  const change = codex.change({ request: "r", effort: "none" }, {}, LISTED);
  expect(change.press!(await recorded("codex/recordings/0.179.0-models-advanced-46.ansi"))).toMatchObject({ key: "esc" });
  expect(change.press!(await recorded("codex/recordings/0.179.0-input-idle.ansi"))).toBeNull();
});

it("takes only the program's own line about what was asked for its word", () => {
  const told = (change: { done: RegExp }, line: string): boolean => change.done.test(line);
  const model = codex.change({ request: "r", model: "gpt-5.6-sol" }, {}, LISTED), effort = codex.change({ request: "r", effort: "high" }, {}, LISTED);
  expect(["• Model changed to gpt-5.6-sol low for this session only", "• Model changed to gpt-5x6-sol low", "• Model changed to gpt-5.6-sol-mini low"].map((line) => told(model, line))).toEqual([true, false, false]);
  expect(["• Model changed to gpt-6.3-astra high for this session only", "• Model changed to gpt-6.3-astra low"].map((line) => told(effort, line))).toEqual([true, false]);
  expect(["⎿ Set effort level to high (saved", "⎿ Set effort level to xhigh (saved", "/effort high"].map((line) => told(claude.change({ request: "r", effort: "high" }, {}, []), line))).toEqual([true, false, false]);
});

it.each<[string, Runs | null]>([
  ["Set model to Opus 5.6 and saved as your default for new sessions", { model: { id: "claude-opus-5-6", name: "Opus 5.6" } }],
  ["Set model to `us.anthropic.claude-x` with `high` effort", { model: { id: "us.anthropic.claude-x", name: "us.anthropic.claude-x" }, effort: "high" }],
  ["Set effort level to low (saved as your default for new sessions): Quick", { effort: "low" }],
  ["Effort level set to auto", { effort: null }],
  ["Kept model as Sonnet 5.6", null],
])("knows what Claude runs after it says %s", (said, after) => { expect(runsAfter(said)).toEqual(after); });

it("reads what Codex runs under its box, and keeps what was known while an animation covers that", () => {
  const known = { model: { id: "gpt-6.2-astra", name: "GPT-6.2-Astra" }, effort: "low" };
  expect(runs("› hi\n\n  GPT-6.3-Astra xhigh · ~/work · hello", known)).toEqual({ model: { id: "gpt-6.3-astra", name: "GPT-6.3-Astra" }, effort: "xhigh" });
  expect(runs("› hi\n\n        U  L T R  A", known)).toEqual(known);
});
