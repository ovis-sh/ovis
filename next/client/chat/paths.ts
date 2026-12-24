const LETTER = "\\p{L}\\p{N}\\p{M}_", ROOT = "(?:~\\/|[A-Za-z]:\\/|\\.{1,2}\\/|\\/)", END = "\\.[A-Za-z\\d]{1,8}", LINE = "(?::\\d+(?::\\d+)?|#L\\d+(?:-L?\\d+)?)?";
const PART = `[${LETTER}@.+-]+`, NAME = `[${LETTER}@+-][${LETTER}@.+-]*${END}`;
/** It begins where a run of its letters does: from each of them a line of `+` would be tried anew. */
const BARE = new RegExp(`(?:^|[^${LETTER}/.@~+-]|\\+(?=~))(${ROOT}?(?:${PART}\\/)+${NAME}${LINE})(?![\\w/])`, "gu");
// in code its end is known, so it may have blanks: behind its first folder, or `run a.ts` would be one
const WORDS = `${PART}(?: ${PART})*`, LAST = `[${LETTER}@+-](?:[${LETTER}@.+-]| (?=[${LETTER}@.+-]))*${END}`;
const CODE = new RegExp(`^(?:${ROOT}(?:${WORDS}\\/)*${LAST}|${PART}\\/(?:${WORDS}\\/)*${LAST}|${NAME})${LINE}$`, "u"), WINDOWS = new RegExp(`^(?:[a-z]:|\\.{1,2}|${PART})\\\\(?:${PART}[\\\\/])*${NAME}${LINE}$`, "iu");
/** Names of code that look like files. One by one: `tool.ts`, `os.py` and `Math.js` are files. */
const NONE = /^(?:process\.(?:env|argv|cwd|exit|platform|std(?:out|err|in))(?:\.\w+)?|Math\.(?:random|floor|ceil|round|max|min|abs|pow|sqrt|trunc|sign)|JSON\.(?:parse|stringify)|console\.(?:log|error|warn|info|debug)|Object\.(?:keys|values|entries|assign|freeze)|Array\.(?:from|isArray)|Promise\.(?:all|race|any|allSettled|resolve|reject)|Number\.(?:isFinite|isInteger|parseInt|parseFloat)|tool\.(?:monitor|read|bash|grep|write|edit)|os\.(?:path|environ|getcwd|getenv)|sys\.(?:argv|path|exit|stdout|stderr)|window\.(?:location|history|open)|document\.(?:body|title|cookie))$/;
/** `1.0/2.5` is none. */
const hasWord = (path: string): boolean => /\p{L}/u.test(path.replace(/(?::\d+)+$|#L[\d-L]+$/, "").replace(/\.[A-Za-z\d]{1,8}$/, ""));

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

/** The files a text names, with a folder and an end, and the words between them. */
export function pathsIn(text: string): (string | { path: string })[] {
  if (!text.includes("/") || !text.includes(".")) return [text];
  const parts: (string | { path: string })[] = [];
  let start = 0, from = 0;
  for (const run of runs(text)) {
    for (const { index, 0: all, 1: path = "" } of run.matchAll(BARE)) {
      const at = start + index + all.length - path.length;
      if (!hasWord(path)) continue;
      if (at > from) parts.push(text.slice(from, at));
      parts.push({ path });
      from = at + path.length;
    }
    start += run.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}

/** Whether a piece of code is one file and nothing else: `README.md`, `src/a.ts:12`, `~/My Docs/a.md`. */
export const isPath = (code: string): boolean => WINDOWS.test(code) || (CODE.test(code) && !NONE.test(code) && hasWord(code) && code.split(" ").filter((word) => CODE.test(word)).length < 2);
