import { useEffect } from "react";
import { settings } from "./settings.ts";

/** Everything a key does, wherever one types, with the old client's name for it. The one for who waits is new; no browser takes it for itself. */
const KEYS = { waiting: ["1", null], search: ["k", "palette"], face: ["j", "toggle-view"] } as const;
export type Key = keyof typeof KEYS;

const MAC = /Mac|iP/.test(navigator.platform);
const NAMES: Readonly<Record<string, string>> = MAC ? { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", meta: "Meta" };

/** As the old client keeps a key somebody chose instead: `k` goes with Ctrl or ⌘ and Shift, `ctrl+alt+k` is all of it, null is none. */
function chordOf(key: Key): string | null {
  const [usual, name] = KEYS[key], own = name === null ? undefined : settings.keys[name], wanted = own === undefined ? usual : own;
  return wanted === null || wanted.includes("+") ? wanted : MAC ? `shift+meta+${wanted}` : `ctrl+shift+${wanted}`;
}
const chords = new Map((Object.keys(KEYS) as Key[]).map((key) => [chordOf(key), key]));

/** A Latin letter is the one that was typed; any other key is known by its place, so that Hangul or a shifted 1 changes nothing. */
const nameOf = ({ key, code }: KeyboardEvent): string => /^[a-z]$/i.test(key) ? key.toLowerCase() : /^(?:Key|Digit)(.)$/.exec(code)?.[1]!.toLowerCase() ?? key;
const pressed = (event: KeyboardEvent): string =>
  [event.ctrlKey && "ctrl", event.altKey && "alt", event.shiftKey && "shift", event.metaKey && "meta", nameOf(event)].filter(Boolean).join("+");

const acts = new Map<Key, () => void>();
// before the terminal and the message box: what is a key here is none there
window.addEventListener("keydown", (event) => {
  const key = event.isComposing || event.keyCode === 229 ? undefined : chords.get(pressed(event)), act = key && acts.get(key);
  if (!act) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) act();
}, true);

/** What `key` does while this is on the page; without `act` it is nobody's, and goes where one types. */
export function useKey(key: Key, act: (() => void) | undefined): void {
  useEffect(() => {
    if (!act) return;
    acts.set(key, act);
    return () => { if (acts.get(key) === act) acts.delete(key); };
  });
}
/** Does what the key does. */
export const press = (key: Key): void => acts.get(key)?.();

/** The key as it is written on a keyboard: `Ctrl+Shift+K`, or `⇧⌘K` on a Mac. */
export function written(key: Key): string | undefined {
  return chordOf(key)?.split("+").map((part) => NAMES[part] ?? (part.length === 1 ? part.toUpperCase() : part)).join(MAC ? "" : "+");
}
