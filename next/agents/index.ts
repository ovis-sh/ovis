import type { Agent, Asked } from "./agent.ts";
import { agy } from "./agy/agent.ts";
import { claude } from "./claude/agent.ts";
import { codex } from "./codex/agent.ts";
import { grok } from "./grok/agent.ts";
import { hermes } from "./hermes/agent.ts";
import { omo } from "./omo/agent.ts";
import { omp } from "./omp/agent.ts";
import { opencode } from "./opencode/agent.ts";
import { pi } from "./pi/agent.ts";

/** Every agent with a folder here: a new one is its folder and its line. */
export const AGENTS: readonly Agent[] = [claude, codex, agy, pi, omp, opencode, omo, hermes, grok];

const byName = new Map(AGENTS.flatMap((agent) => [agent.id, ...agent.reportedAs ?? []].map((name) => [name, agent] as const)));

/** Whether a program of this name is an agent known here. */
export const isAgent = (name: string): boolean => byName.has(name);

/** The folder of the agent a runtime calls `name`, where there is one. */
export const agentOf = (name: string): Agent | undefined => byName.get(name);

/** The agent a runtime calls `name`; one without a folder keeps the runtime's word. */
export function agentNamed(name: string): { id: string; name: string } {
  const agent = byName.get(name);
  return agent ? { id: agent.id, name: agent.name } : { id: name, name };
}

/**
 * Whether two readings of a pane are of one question. A program may show only the answer at its pointer whole and end the
 * others with `…`: its words then change with the pointer, and the question does not.
 */
export function sameQuestion(one: Asked, other: Asked): boolean {
  const same = (a: string | null, b: string | null): boolean => a === b || (a !== null && b !== null && (a.endsWith("…") || b.endsWith("…")) && begins(a, b));
  return one.text === other.text && one.about === other.about && one.many === other.many && one.write === other.write && one.options.length === other.options.length
    && one.options.every(({ label, detail }, at) => same(label, other.options[at]!.label) && same(detail, other.options[at]!.detail));
}

const begins = (a: string, b: string): boolean => {
  const [short, long] = [a, b].map((text) => text.replace(/…$/, "").trimEnd()).sort((a, b) => a.length - b.length) as [string, string];
  return long.startsWith(short);
};
