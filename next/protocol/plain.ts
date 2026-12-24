import type { Question } from "./v1.ts";

const YES = /^(?:(?:yes|allow|approve)(?: once)?|yes, (?:proceed|run (?:it|command)|accept this change|allow(?: once| creation)?))$/;
const NO = /^(?:no|deny|reject|no, (?:cancel|reject(?: this change)?|deny(?: creation)?|and tell \w+ what to do differently))$/;
/** What stands behind a no and only says how to give it. Any other addition changes what the word grants. */
const HOW = / \((?:esc|type to add feedback)\)$/;

/**
 * The answers of a question that is only a yes or a no, where there are such: `yes` grants what is asked this once and
 * nothing more, `no` grants nothing. For the places that show these two and not the whole card. Read off the words the
 * agents use and never guessed: any others, two of a kind, or a question that takes more than one word have none. Nor has
 * one that comes without the command or the file it is about: nobody can say yes to what is not told.
 */
export function plain({ about, options, many, write }: Question): { yes: string; no: string } | null {
  if (about === null || many || write) return null;
  // what stands under a "Yes" may grant more than the word does
  const said = options.filter(({ detail }) => detail === null).map(({ id, label }) => ({ id, words: label.trim().toLowerCase().replace(HOW, "") }));
  const [yes, ...others] = said.filter(({ words }) => YES.test(words)), [no, ...more] = said.filter(({ words }) => NO.test(words));
  return yes && no && others.length + more.length === 0 ? { yes: yes.id, no: no.id } : null;
}
