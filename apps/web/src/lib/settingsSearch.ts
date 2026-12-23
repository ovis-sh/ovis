/** The search of Settings: what was typed as the words to look for, and whether the texts of a setting hold them. */
import { isValidElement, type ReactNode } from "react";

import { DICTIONARIES } from "./i18n/dictionaries.ts";
import { currentLanguage, type Translate } from "./i18n.ts";

/** Korean, Japanese and Chinese, whose words are often typed without the spaces between them */
const UNSPACED = String.raw`\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー`;
const ALL_UNSPACED = new RegExp(`^[${UNSPACED}]+$`, "u");
const WORDS = new RegExp(`[${UNSPACED}]+|[^\\s${UNSPACED}]+`, "gu");

const fold = (text: string): string => text.normalize("NFKC").toLocaleLowerCase();

/** What is looked for, word by word, without what every setting answers to: "change language" and 언어변경 both look for the language. */
export function settingsQueryWords(query: string, t: Translate): string[] {
  const typed: string[] = fold(query).match(WORDS) ?? [];
  const idle = new Set(fold(t("change set setting settings turn enable disable show hide on off how to my this the")).split(" "));
  const inUnspaced = [...idle].filter((word) => ALL_UNSPACED.test(word));
  const bare = (word: string): string => {
    if (!ALL_UNSPACED.test(word)) return word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word;
    const said = inUnspaced.find((each) => word.length > each.length + 1 && (word.endsWith(each) || word.startsWith(each)));
    return said === undefined ? word : bare(word.endsWith(said) ? word.slice(0, -said.length) : word.slice(said.length));
  };
  const words = typed.filter((word) => !idle.has(word)).map(bare).filter((word) => !idle.has(word));
  return words.length > 0 ? words : typed;
}

/**
 * The words to try when nothing holds them all: any one will do, and of an unspaced one any two letters side by side, as
 * nobody told where its words part. Null where that would ask for the same again.
 */
export function looserWords(words: readonly string[]): string[] | null {
  const any = words.flatMap((word) => word.length > 2 && ALL_UNSPACED.test(word) ? Array.from({ length: word.length - 1 }, (_, at) => word.slice(at, at + 2)) : word).filter((word) => word.length > 1);
  return any.length === 0 || (any.length === 1 && any[0] === words.join(" ")) ? null : [any.join("|")];
}

/** the English of each text of the app in another language: people type that too, and the names of things are often known by it */
const english = new WeakMap<Readonly<Record<string, string>>, Map<string, string>>();
function inEnglish(text: string): string {
  const dictionary = DICTIONARIES[currentLanguage()];
  if (dictionary === undefined) return "";
  let known = english.get(dictionary);
  if (known === undefined) english.set(dictionary, known = new Map(Object.entries(dictionary).map(([key, own]) => [own, key])));
  return known.get(text) ?? "";
}

function textOf(node: ReactNode): string {
  if (typeof node === "string") return `${node} ${inEnglish(node)}`;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (isValidElement<{ children?: ReactNode; "aria-label"?: unknown; placeholder?: unknown; title?: unknown }>(node)) {
    const { children, "aria-label": ariaLabel, placeholder, title } = node.props;
    return [textOf(children), ariaLabel, placeholder, title].filter((part): part is string => typeof part === "string" && part !== "").join(" ");
  }
  return "";
}

/** enough of a word to know it by, where "me" is no more than the start of a message */
const telling = (word: string): boolean => word.length > 2 || !/^[a-z]+$/.test(word);

/** Whether words that follow one another in a text, read without the spaces between them, make this one or begin with it: Dark mode makes darkmode, 글자 크기 makes 글자크기. */
function runsTogether(own: readonly string[], word: string): boolean {
  return own.some((first, from) => {
    if (first[0] !== word[0]) return false;
    let left = word;
    let known = true;
    for (const next of own.slice(from)) {
      if (!left.startsWith(next)) return known && telling(left) && next.startsWith(left);
      left = left.slice(next.length);
      if (left === "") return true;
      known &&= telling(next);
    }
    return false;
  });
}

/** Whether a text holds a word, written as one or apart: 기기연결 also finds 기기를 연결. */
function holdsWord(text: string, word: string): boolean {
  if (text.includes(word) || runsTogether(text.split(/[^\p{L}\p{N}]+/u).filter((own) => own !== ""), word)) return true;
  return ALL_UNSPACED.test(word) && Array.from({ length: Math.max(0, word.length - 3) }, (_, at) => at + 2).some((at) => text.includes(word.slice(0, at)) && holdsWord(text, word.slice(at)));
}

/** how many of the words that tell something, and of what looserWords makes of them, a text holds */
export function heldWords(words: readonly string[], text: string): number {
  const shown = fold(textOf(text));
  return words.flatMap((word) => word.split("|")).filter((word) => word !== "" && telling(word) && holdsWord(shown, word)).length;
}

export function matchesSettingsQuery(words: readonly string[], ...texts: ReactNode[]): boolean {
  const shown = fold(textOf(texts));
  return words.every((word) => word.split("|").some((each) => each !== "" && holdsWord(shown, each)));
}
