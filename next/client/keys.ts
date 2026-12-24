import { type RefObject, useLayoutEffect } from "react";
import { settings } from "./settings.ts";
import { used } from "./used.ts";

/** Everything a key does, wherever one types, with the old client's name for it. The one for who waits is new; no browser takes it for itself. */
const KEYS = { waiting: ["1", null], search: ["k", "palette"], face: ["j", "toggle-view"], quote: ["9", "quote-chat"], find: ["f", "find"] } as const;
export type Key = keyof typeof KEYS;

const MAC = /Mac|iP/.test(navigator.platform);
const NAMES: Readonly<Record<string, string>> = MAC ? { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", meta: "Meta" };

/** As the old client keeps a key somebody chose instead: `k` goes with Ctrl or ⌘ and Shift, `ctrl+alt+k` is all of it, null is none. */
function chordOf(key: Key): string | null {
  const [usual, name] = KEYS[key], own = name === null ? undefined : settings.keys[name], wanted = own === undefined ? usual : own;
  return wanted === null || wanted.includes("+") ? wanted : MAC ? `shift+meta+${wanted}` : `ctrl+shift+${wanted}`;
}
const isOwn = (key: Key): boolean => { const [, name] = KEYS[key]; return name !== null && settings.keys[name] !== undefined; };
// what somebody chose comes before the usual one of another
const chords = new Map((Object.keys(KEYS) as Key[]).sort((a, b) => Number(isOwn(a)) - Number(isOwn(b))).map((key) => [chordOf(key), key]));

const SIGNS: Readonly<Record<string, string>> = { Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backslash: "\\", IntlBackslash: "§", Minus: "-", Equal: "=", Backquote: "`" };
/** A Latin letter is the one that was typed. Any other key is known by its place: so are Hangul, a shifted 1 or comma, and the signs a Mac types with ⌥. */
function nameOf({ key, code, altKey }: KeyboardEvent): string {
  const place = /^(?:Key|Digit)(.)$/.exec(code)?.[1]!.toLowerCase() ?? SIGNS[code], typed = key.length === 1 ? key.toLowerCase() : key, letter = code.startsWith("Key");
  const latin = letter ? !altKey && /^\p{Script=Latin}$/u.test(typed) : /^[a-z]$/.test(typed);
  return latin ? typed : place ?? typed;
}
const pressed = (event: KeyboardEvent): string =>
  [event.ctrlKey && "ctrl", event.altKey && "alt", event.shiftKey && "shift", event.metaKey && "meta", nameOf(event)].filter(Boolean).join("+");

/** The key ends a syllable or picks a Chinese character. Safari says so only by the number. */
export const composes = ({ isComposing, keyCode }: KeyboardEvent): boolean => isComposing || keyCode === 229;

interface Act { act: () => void; room: RefObject<HTMLElement | null> | undefined }
const acts = new Map<Key, readonly Act[]>();
/** Of several the one that is typed into, else the one that is for the whole screen. */
const actOf = (key: Key): (() => void) | undefined => {
  const all = acts.get(key) ?? [];
  return (all.find(({ room }) => room?.current?.contains(document.activeElement)) ?? all.findLast(({ room }) => !room) ?? all.at(-1))?.act;
};
// before the terminal and the message box: what is a key here is none there
window.addEventListener("keydown", (event) => {
  const key = composes(event) ? undefined : chords.get(pressed(event)), act = key && actOf(key);
  if (!act) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return;
  act();
  // one somebody chose for themselves
  if (isOwn(key)) used("own_shortcut");
}, true);

/** What `key` does while this is on the page, from the moment it is drawn; without `act` it is nobody's, and goes where one types. With a `room` it does so for what is typed there, and elsewhere if nobody else wants it. */
export function useKey(key: Key, act: (() => void) | undefined, room?: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    if (!act) return;
    const mine = { act, room };
    acts.set(key, [...acts.get(key) ?? [], mine]);
    return () => { acts.set(key, acts.get(key)!.filter((one) => one !== mine)); };
  });
}
/** Does what the key does. */
export const press = (key: Key): void => actOf(key)?.();

/** The key as it is written on a keyboard: `Ctrl+Shift+K`, or `⇧⌘K` on a Mac. None is, where somebody chose it for another one. */
export function written(key: Key): string | undefined {
  const chord = chordOf(key);
  return chords.get(chord) !== key ? undefined : chord?.split("+").map((part) => NAMES[part] ?? (part.length === 1 ? part.toUpperCase() : part)).join(MAC ? "" : "+");
}
