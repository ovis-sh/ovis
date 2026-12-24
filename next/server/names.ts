import { agentOf } from "../agents/index.ts";
import { panesIn } from "../protocol/shape.ts";
import type { Pane, Tab } from "../protocol/v1.ts";
import { type Found, folderName, isShells } from "./runtime.ts";

/**
 * What panes are called: what a person called one, or the tab of an agent, before what the agent calls its conversation,
 * and that before the folder. A person finds their own word again, while a program changes its title as it works.
 */
export class Names {
  /** By pane, the agent there, in which terminal, and what it called its conversation last: at times a title tells only what it does. */
  #topics = new Map<string, { agent: string; terminal: string; topic: string }>();

  of(found: readonly Found[], tabs: readonly Tab[]): Pane[] {
    const topics = new Map(found.flatMap((pane) => {
      const topic = this.#topicOf(pane);
      return pane.agent && topic ? [[pane.id, { agent: pane.agent.id, terminal: pane.terminal, topic }] as const] : [];
    }));
    this.#topics = topics;
    return found.map(({ given, titled: _titled, terminal: _terminal, ...pane }) => {
      const topic = topics.get(pane.id)?.topic, tab = tabs.find(({ shape }) => panesIn(shape).includes(pane.id));
      // beside an agent a terminal is not what its tab was named for
      const byTab = tab && (pane.agent || "pane" in tab.shape) ? tab.name : null;
      const title = given || byTab || topic || folderName(pane.folder);
      return { ...pane, title, ...topic && topic !== title ? { topic } : {} };
    });
  }

  #topicOf({ id, agent, titled, terminal, folder }: Found): string | null {
    if (!agent || !titled || isShells(titled)) return null;
    // many set a sign before it for how they stand ("✳ Fix the login")
    const bare = titled.replace(/^[\p{S}\p{Po}]\s+/u, "").trim(), known = agentOf(agent.id), topic = known?.topic ? known.topic(bare) : bare, before = this.#topics.get(id);
    if (topic === undefined) return before?.agent === agent.id && before.terminal === terminal ? before.topic : null;
    if (!topic || [folder, folderName(folder), agent.name].includes(topic)) return null;
    // some shells call the terminal by the command they run: `cd /shop && codex resume 1`, `agy --conversation 1`
    const [command = "", ...first] = topic.split("&&").reverse(), [program = "", next = "-"] = command.trim().split(/\s+/);
    return folderName(program) === agent.id && (first.length > 0 || next.startsWith("-")) ? null : topic;
  }
}
