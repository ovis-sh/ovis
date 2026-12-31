import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import type { Agent, Running } from "../agents/agent.ts";
import type { Look } from "./questions.ts";

/** A word that may be the name of a skill: a list of an agent's own opens only where one begins, and closes at a blank. That of a folder has no slash. */
const NAMED = /(?<!\S)@([^\s\\/]+)(?!\S)/g;
/** So many keys at most lead to a row in such a list. */
const ROWS = 10;

/** Whether these words may name a skill that this agent takes only from a list of its own: which ones it has is certain once it runs. */
export const mayName = (words: string, agent: Agent | undefined): boolean => agent?.picks !== undefined && words.search(NAMED) >= 0;
/** A Mac may keep the name of a folder in other letters than somebody writes it in, though both read the same. */
const isSame = (one: string, other: string): boolean => one.normalize("NFC") === other.normalize("NFC");
/** The skills that these words name, of an agent that takes one only from a list of its own; `where` it works. For words without such a name nothing is read. */
export async function skillsIn(words: string, agent: Agent | null | undefined, where: () => Promise<Pick<Running, "folder" | "processes">>): Promise<string[]> {
  const named = agent?.picks ? Array.from(words.matchAll(NAMED), ([, name = ""]) => name) : [];
  if (named.length === 0) return [];
  const { folder, processes } = await where(), commands = await agent!.commands?.(isAbsolute(folder) ? folder : homedir(), processes) ?? [];
  return commands.flatMap(({ name, sign }) => sign === "@" && named.some((one) => isSame(one, name)) ? [name] : []);
}

/** What goes into a line at once; `skill`: a name that the agent then has to take from its list. */
export interface Part { text: string; skill?: string }
/** Words in the parts in which they go in: each skill by itself, where it is named first, and as its agent has it. That puts a blank behind it that nobody wrote, so one that is there stays out. */
export function partsOf(words: string, skills: readonly string[]): Part[] {
  const parts: Part[] = [], left = new Set(skills);
  let from = 0;
  for (const { 0: text, 1: name = "", index } of words.matchAll(NAMED)) {
    const skill = [...left].find((one) => isSame(one, name));
    if (skill === undefined) continue;
    left.delete(skill);
    if (index > from) parts.push({ text: words.slice(from, index) });
    parts.push({ text: `@${skill}`, skill });
    from = index + text.length;
    if (words[from] === " ") from++;
  }
  return from < words.length ? [...parts, { text: words.slice(from) }] : parts;
}

interface Seen { seen: boolean; look: Look | null }
type Wanted = (now: Look | null) => boolean;
/** How somebody types there: `paste` is false where nothing may go in any more, and `see` looks until it sees what is wanted. */
interface Hands { paste(text: string): Promise<boolean>; press(key: string): Promise<void>; see(wanted: Wanted): Promise<Seen> }

/**
 * Has the agent take a skill whose name has opened its list, and tells whether it did. A key goes in only for what the last look
 * has shown, where the line is `ready` still, and none after it before something has come of it.
 */
async function takes(skill: string, ready: Wanted, hands: Hands): Promise<Seen> {
  const next = (now: Look | null) => (ready(now) && now?.agent?.picks?.(now.screen, skill)) || null;
  let last: { at: string; last?: true } | undefined;
  for (let keys = 0; ; keys++) {
    const { seen, look } = await hands.see((now) => { const to = next(now); return to === "taken" || (to !== null && !last?.last && to.at !== last?.at); }), to = next(look);
    if (!seen || to === null || to === "taken" || keys === ROWS) return { seen: to === "taken", look };
    last = to;
    await hands.press(to.key);
  }
}

/**
 * Types all parts behind the first, which is in: `pastes` has those that are, and `ready` tells whether they stand there and nothing else.
 * Nothing goes in behind what does not, or behind a skill that the agent has not taken: then it is not `seen`. The last words nobody has looked at yet.
 */
export async function typesRest(parts: readonly Part[], pastes: string[], ready: Wanted, hands: Hands): Promise<Seen> {
  for (const [at, { text, skill }] of parts.entries()) {
    if (at > 0) {
      pastes.push(text);
      if (!await hands.paste(text)) return { seen: false, look: null };
    }
    const stands = skill !== undefined ? await takes(skill, ready, hands) : at < parts.length - 1 ? await hands.see(ready) : null;
    if (stands?.seen === false) return stands;
  }
  return { seen: true, look: null };
}
