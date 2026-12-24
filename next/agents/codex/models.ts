import type { Runs } from "../../protocol/v1.ts";
import type { Press, Screen } from "../agent.ts";
import { askProgram, keptList, type ModelChoice } from "../models.ts";
import { linesOf } from "../screen.ts";
import { press, question } from "./screen.ts";

/** An effort as the menu calls it. The last two stand in a menu of their own. */
const LEVELS: Readonly<Record<string, string>> = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", persistent: "Persistent", max: "Max", ultra: "Ultra" };

/** `gpt-6.2-astra` is GPT-6.2-Astra. */
export const modelOf = (id: string): NonNullable<Runs["model"]> =>
  ({ id, name: /^gpt-[\w.-]+$/.test(id) ? id.replace(/^gpt/, "GPT").replace(/-([a-z])/g, (_, letter: string) => `-${letter.toUpperCase()}`) : id });

/** The line under its box says it at once, its record only with the next turn. */
export function runs(screen: Screen, recorded: Runs): Runs {
  const [, name, effort] = [...Bun.stripANSI(screen).matchAll(/^ {2}(\S[^·]*?) (default|none|minimal|low|medium|high|xhigh|max|ultra|persistent) · /gm)].at(-1) ?? [];
  if (!name) return recorded;
  const id = name.toLowerCase().replaceAll(" ", "-");
  return { model: { id, name: modelOf(id).name === id ? name : name.replace(/^gpt/, "GPT") }, effort: effort === "default" ? null : effort! };
}

/** The list of models: the one at `›`, and those in sight. Past the ninth they have no numbers. */
function pick(screen: Screen, wanted: (label: string) => boolean): Press | null {
  const lines = linesOf(screen), top = lines.findLastIndex((line) => /^ {2}Select Model and Effort$/.test(line));
  if (top < 0 || !lines.some((line, at) => at > top && /^ {2}enter select · esc back$/.test(line))) return null;
  const rows = lines.slice(top + 1).flatMap((line) => { const [, mark, label] = /^([› ]) {1,5}(?:\d+\. )?(\S.*?)(?: {2,}\S.*)?$/.exec(line) ?? []; return label && !/^enter /.test(label) ? [{ on: mark === "›", label }] : []; });
  const at = rows.findIndex(({ on }) => on), to = rows.findIndex(({ label }) => wanted(label));
  return at < 0 ? null : { at: `models ${rows[at]!.label}`, key: to === at ? "enter" : to >= 0 && to < at ? "up" : "down" };
}

/** The list of efforts, and that of the two greatest behind its last row. Without one that is wanted, the row it stands at. */
function choose(screen: Screen, effort: string | null): Press | null {
  const asked = question(screen);
  if (!asked || !/^(?:Select Reasoning Level for|Advanced Reasoning)/.test(asked.text)) return null;
  const at = (label: string): string | undefined => asked.options.find((option) => option.label.replace(/(?: \((?:default|current)\))+$/, "") === label)?.id;
  const to = (effort && (at(LEVELS[effort] ?? effort) ?? at("More reasoning…"))) || standing(screen);
  return to ? press(screen, { options: [to], text: null }) : null;
}
const standing = (screen: Screen): string | undefined => /^› (\d+)\. /m.exec(Bun.stripANSI(screen))?.[1];

export const models: ModelChoice = {
  list: keptList(() => askProgram(["codex", "app-server"], [
    { id: 1, method: "initialize", params: { clientInfo: { name: "ovis", title: "Ovis", version: "0" }, capabilities: { experimentalApi: true } } },
    { method: "initialized" }, { id: 2, method: "model/list", params: { limit: 100 } },
  ].map((message) => `${JSON.stringify(message)}\n`).join(""), (line) => line.id !== 2 ? undefined
    : (line.result.data as any[]).filter(({ hidden }) => !hidden).map(({ id, displayName, supportedReasoningEfforts, defaultReasoningEffort }) =>
      ({ id: id as string, name: (displayName || modelOf(id).name) as string, efforts: supportedReasoningEfforts.map(({ reasoningEffort }: any) => reasoningEffort) as string[], usual: (defaultReasoningEffort ?? null) as string | null })))),
  change(to, { effort }, listed) {
    const model = "model" in to ? listed.find(({ id }) => id === to.model) : undefined;
    if ("model" in to && !model) return null;
    // another model keeps the effort, where it has that one
    const level = "effort" in to ? to.effort : effort && model!.efforts.includes(effort) ? effort : null;
    return {
      words: "/model",
      press: (screen) => pick(screen, model ? (label) => label.replace(/ \(current\)$/, "") === model.name : (label) => label.endsWith(" (current)")) ?? choose(screen, level),
      done: new RegExp(`• Model changed to ${model ? model.id.replaceAll(".", "\\.") : "\\S+"} ${"effort" in to ? `${to.effort} ` : ""}`),
    };
  },
};
