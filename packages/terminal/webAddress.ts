const LETTERS = "\\p{Script=Hangul}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー", SIGNS = "、。，！？：；…「」『』（）《》〈〉【】“”‘’", CLOSES = `${SIGNS}.,:;!?"'()\\]}*~`;
const SENTENCE = new RegExp(`([!-~])[${SIGNS}].*$`, "su"), SIGNS_LAST = new RegExp(`[${SIGNS}]+$`, "u");
const WORD = new RegExp(`([a-z\\d)\\]}"'*])[${LETTERS}][${LETTERS}${CLOSES}]*$`, "iu");
/** What only ever stands behind a word in Korean: alone behind a slash it is no name of a page either. */
const ENDING = new RegExp(`(/)(?:에서|에|으로|로|까지|부터|이라고|라고|입니다|이에요|예요|이고|이며|와|과|의|이|가|은|는|을|를|도|만)(?:는|은|도|만|의|요)?[${CLOSES}]*$`, "u");

/**
 * What of `text`, which has no space, is the address it begins with. Korean, Japanese and Chinese go on right behind one
 * (`…/pull/7907에서`, `localhost:3000/에서`, `…/guide。`). Their letters are its own behind a slash or a hyphen, and before
 * more of it: `/wiki/한글`, `/React에서-배우기`, `/2024년.pdf`.
 */
export const addressIn = (text: string): string => text.replace(SENTENCE, "$1").replace(SIGNS_LAST, "").replace(ENDING, "$1").replace(WORD, "$1");
