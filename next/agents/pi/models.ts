import type { Runs } from "../../protocol/v1.ts";
import type { Screen } from "../agent.ts";
import { askProgram, jsonOf, keptList, literal, type ModelChoice } from "../models.ts";
import { written } from "./screen.ts";

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** `anthropic/claude-opus-5-6`: the same model may be had from several. */
export const modelOf = (provider: unknown, id: unknown): Runs["model"] =>
  typeof provider === "string" && typeof id === "string" && provider && id ? { id: `${provider}/${id}`, name: id } : undefined;

/** Its record says all of it, but only once there is an answer. Under its box stands `(stub) stub-large • medium`, or without whom it is from; a model that does not reason has no level. */
export function runs(screen: Screen, recorded: Runs | null): Runs {
  if (!recorded || (recorded.model && recorded.effort !== undefined)) return recorded ?? {};
  const [, provider, id, level] = [...Bun.stripANSI(screen).matchAll(/^\S.*%\/\S+ .* {2,}(?:\(([^() ]+)\) )?(\S+)(?: • (?:thinking )?(off|minimal|low|medium|high|xhigh|max))?\s*$/gm)].at(-1) ?? [];
  return id ? { model: modelOf(provider, id) ?? { id, name: id }, effort: level ?? null, ...recorded } : recorded;
}

/** What pi and the programs made from it are asked, and what they do for it. */
export const modelsOf = (program: string, line: ModelChoice["written"]): ModelChoice => ({
  // without the person's extensions, which would run
  list: keptList(() => askProgram([program, "--mode", "rpc", "--no-session", "--no-extensions"], `${JSON.stringify({ type: "get_available_models" })}\n`, jsonOf((said) =>
    said.command !== "get_available_models" ? undefined : (said.data.models as any[]).flatMap(({ provider, id, name, reasoning, thinkingLevelMap: map, supportedThinkingLevels: levels }) => {
      const model = modelOf(provider, id);
      return model ? [{ id: model.id, name: name || id, usual: null, efforts: levels ?? (reasoning ? LEVELS.filter((level) => map?.[level] !== null && (map?.[level] !== undefined || !/^(?:xhigh|max)$/.test(level))) : []) }] : [];
    })))),
  written: line,
  change: (to) => "effort" in to ? { words: `/thinking ${to.effort}`, done: new RegExp(` Thinking level: ${to.effort}(?!\\S)`) }
    : { words: `/model ${to.model}`, done: new RegExp(` Model: ${literal(to.model.slice(to.model.indexOf("/") + 1))}(?!\\S)`) },
});

export const models: ModelChoice = { ...modelsOf("pi", written), late: true };
