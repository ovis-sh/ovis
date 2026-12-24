import { ENDS } from "../kind-names.ts";

const LETTER = "\\p{L}\\p{N}\\p{M}_", ROOT = "(?:~\\/|[A-Za-z]:\\/|\\.{1,2}\\/|\\/)", END = "\\.[A-Za-z\\d]{1,8}", LINE = "(?::\\d+(?::\\d+)?|#L\\d+(?:-L?\\d+)?)?";
const ROOTED = new RegExp(`^${ROOT}`);
const PART = `[${LETTER}@.+-]+`, NAME = `[${LETTER}@+-][${LETTER}@.+-]*${END}`;
/** It begins where a run of its letters does: from each of them a line of `+` would be tried anew. */
const BARE = new RegExp(`(?:^|[^${LETTER}/.@~+-]|\\+(?=~))((?:${ROOT}?(?:${PART}\\/)+|@)${NAME}${LINE})(?![\\w/])`, "gu");
// in code its end is known, so it may have blanks: behind its first folder, or `run a.ts` would be one
const WORDS = `${PART}(?: ${PART})*`, LAST = `[${LETTER}@+-](?:[${LETTER}@.+-]| (?=[${LETTER}@.+-]))*${END}`;
const CODE = new RegExp(`^(?:${ROOT}(?:${WORDS}\\/)*${LAST}|${PART}\\/(?:${WORDS}\\/)*${LAST}|${NAME})${LINE}$`, "u"), WINDOWS = new RegExp(`^(?:[a-z]:|\\.{1,2}|${PART})\\\\(?:${PART}[\\\\/])*${NAME}${LINE}$`, "iu");
/** Names of code that look like files. One by one: `tool.ts`, `os.py` and `Math.js` are files. */
const NONE = /^(?:(?:Node|Next|Nuxt|Vue|Three|Express)\.js|process\.(?:env|argv|cwd|exit|platform|std(?:out|err|in))(?:\.\w+)?|Math\.(?:random|floor|ceil|round|max|min|abs|pow|sqrt|trunc|sign|log)|JSON\.(?:parse|stringify)|console\.(?:log|error|warn|info|debug)|Object\.(?:keys|values|entries|assign|freeze)|Array\.(?:from|isArray)|Promise\.(?:all|race|any|allSettled|resolve|reject)|Number\.(?:isFinite|isInteger|parseInt|parseFloat)|tool\.(?:monitor|read|bash|grep|write|edit)|os\.(?:path|environ|getcwd|getenv)|sys\.(?:argv|path|exit|stdout|stderr)|window\.(?:location|history|open)|document\.(?:body|title|cookie))$/;
/** The line in a file, at the end of its path. */
const AT = /(?::\d+)+$|#L[\d-L]+$/;
/** `1.0/2.5` is none. */
const hasWord = (path: string): boolean => /\p{L}/u.test(path.replace(AT, "").replace(/\.[A-Za-z\d]{1,8}$/, ""));
const endsAsFile = (name: string): boolean => ENDS.has(name.slice(name.lastIndexOf(".") + 1).toLowerCase());
/** `example.com/a.html` is a page, and `Vue.js/React.js` are two words. */
const isElse = (path: string): boolean => /^(?:[a-z\d-]+\.)+(?:com|org|net|io|dev|ai|co|kr|jp|cn|edu|gov)\//.test(path) || path.split(/[\\/]/).slice(0, -1).some((folder) => folder.lastIndexOf(".") > 0 && endsAsFile(folder));
/** Whether a name that stands by itself is one of a file, or a sentence went on without a blank: `him/her.Then`. */
const isKnown = (path: string): boolean => AT.test(path) || endsAsFile(path);

const FAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u, LATIN = /[A-Za-z]/;
/** A word of Korean, Japanese or Chinese may stand right at a path: `docs/a.md를`. */
function* runs(text: string): Generator<string> {
  if (!FAR.test(text)) return yield text;
  let start = 0, at = 0, before = "";
  for (const sign of text) {
    if ((LATIN.test(sign) && FAR.test(before)) || (LATIN.test(before) && FAR.test(sign))) { yield text.slice(start, at); start = at; }
    before = sign;
    at += sign.length;
  }
  yield text.slice(start);
}

/** The files a text names, with a folder and an end or as a person names one to an agent, `@a.ts`, and the words between them. */
export function pathsIn(text: string): (string | { path: string })[] {
  if (!/[/@]/.test(text) || !text.includes(".")) return [text];
  const parts: (string | { path: string })[] = [];
  let start = 0, from = 0;
  for (const run of runs(text)) {
    for (const { index, 0: all, 1: path = "" } of run.matchAll(BARE)) {
      const at = start + index + all.length - path.length;
      if (!hasWord(path) || isElse(path) || !(ROOTED.test(path) || isKnown(path))) continue;
      if (at > from) parts.push(text.slice(from, at));
      parts.push({ path });
      from = at + path.length;
    }
    start += run.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/** Whether a piece of code is a folder: `next/client/`, `~/shots/`. One that begins with a slash may as well be the address of a page. */
export const isFolder = (code: string): boolean => FOLDER.test(code) && hasWord(code);
const FOLDER = new RegExp(`^(?:~\\/)?(?:${PART}\\/)+$`, "u");

/** The last parts of a path, the very last first and without the line in it: what so many do not tell apart, more would not either. */
const partsOf = (path: string): string[] => path.replace(AT, "").replace(/^@|^(?:\.[\\/])+/, "").split(/[\\/]+/).filter(Boolean).slice(-12).reverse();
/**
 * The ends that files of different folders have in common, for `nameFrom`: `index.ts` where `api/index.ts` and
 * `web/index.ts` are among them. One that is the end of another is the same file, written short.
 */
export function sharedEnds(paths: Iterable<string>): string {
  const before = new Map<string, string>(), shared = new Set<string>();
  for (const path of paths) {
    let end = "";
    for (const part of partsOf(path)) {
      if (end && (before.get(end) ?? part) !== part) shared.add(`\n${end}\n`);
      before.set(end, part);
      end = `${part}/${end}`;
    }
  }
  return [...shared].join("");
}
/** Where in a path that begins which is shown of it: its name without an `@`, with as much of the folder as tells it from another with a shared end. */
export function nameFrom(path: string, shared: string): number {
  let at = path.length, end = "", from = 0;
  while (at > 1 && /[\\/]/.test(path[at - 1]!)) at--;
  for (const part of partsOf(path)) {
    at = Math.max(path.lastIndexOf("/", at - 1), path.lastIndexOf("\\", at - 1));
    if (!end || shared.includes(`\n${end}\n`)) from = at + 1;
    end = `${part}/${end}`;
  }
  return from + (path[from] === "@" ? 1 : 0);
}

/** Whether a piece of code is one file and nothing else: `README.md`, `src/a.ts:12`, `~/My Docs/a.md`. */
export const isPath = (code: string): boolean => WINDOWS.test(code) || (CODE.test(code) && !NONE.test(code) && hasWord(code) && !isElse(code) && (code.includes("/") || isKnown(code)) && code.split(" ").filter((word) => CODE.test(word)).length < 2);
