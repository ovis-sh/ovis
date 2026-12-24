import { isMacPlatform } from "../../packages/terminal/platform.ts";
import { evaluateKeyboardEvent } from "../../packages/terminal/terminalInput/keyboard.ts";
import { composes } from "./keys.ts";

/** So long at most a menu that closes hands the keyboard on by itself. */
const CLOSES_MS = 500;
/** A Hangul syllable may go on for as long as nobody pauses: Safari does not say while one is written, and elsewhere the last one of a word stays open until another key. */
const PAUSE_MS = 1_000, SYLLABLE = /[\u3131-\u318e\uac00-\ud7a3]$/;

/** `from`: the screen it was asked for at. `leads`: the pane it is for, by its address at its PC, once that is known. */
interface Ahead { field: HTMLTextAreaElement; from: string; leads?: string; composes: boolean; put: number; /** Who had the keyboard before. */ before: Element | null; over: AbortController }
let ahead: Ahead | undefined;

function end(): void { const own = ahead; ahead = undefined; own?.over.abort(); own?.field.remove(); }

/** The key as the terminal would give it to the shell, where it is one and no text, which is left to the field with what composes it. */
function bytesOf(event: KeyboardEvent): string | undefined {
  const { key, keyCode, ctrlKey, altKey, metaKey } = event, mac = isMacPlatform(), sign = key.length === 1;
  // a sign of the third level, and what pastes
  if (metaKey || (sign && (ctrlKey === altKey || (altKey && mac))) || (ctrlKey && keyCode === 86)) return undefined;
  return evaluateKeyboardEvent(event, false, mac, false).key;
}

/**
 * Takes the keyboard while a terminal is made that somebody asked for at the screen `from`. What they type went into the
 * one they looked at or to the button, which a space or Enter pressed once more. The field is out of sight, and what
 * is typed there is mended by the shell itself.
 */
export function typeAhead(from: string): void {
  end();
  const field = document.createElement("textarea"), over = new AbortController(), { signal } = over, before = document.activeElement;
  const own: Ahead = ahead = { field, from, composes: false, put: 0, before, over };
  field.className = "fixed size-px opacity-0";
  // the keyboard of a touch screen stays if it is there, and else none comes
  field.inputMode = before instanceof HTMLTextAreaElement ? before.inputMode : "none";
  for (const [name, value] of [["autocapitalize", "none"], ["autocorrect", "off"], ["spellcheck", "false"]] as const) field.setAttribute(name, value);
  field.addEventListener("keydown", (event) => {
    if (composes(event)) return;
    const keys = bytesOf(event);
    if (keys === undefined) return;
    event.preventDefault();
    field.setRangeText(keys, field.selectionStart, field.selectionEnd, "end");
  });
  // each line of it would be a command at once, that nobody has seen there
  field.addEventListener("paste", (event) => { if (/[\r\n]/.test(event.clipboardData?.getData("text/plain") ?? "")) event.preventDefault(); });
  field.addEventListener("compositionstart", () => { own.composes = true; });
  field.addEventListener("compositionend", () => { own.composes = false; });
  field.addEventListener("input", () => { own.put = performance.now(); });
  // whoever presses or clicks something since may go elsewhere with it. Before that it is the menu this was chosen in, which
  // hands the keyboard back to where it was; and a window that comes to the front again gives it back here
  const began = performance.now();
  let used = false;
  for (const type of ["keydown", "pointerdown"]) document.addEventListener(type, () => { used = true; }, { capture: true, signal });
  field.addEventListener("blur", () => {
    if (ahead !== own || !document.hasFocus()) return;
    if (used || performance.now() - began > CLOSES_MS) return end();
    queueMicrotask(() => { if (ahead === own) { own.before = document.activeElement; field.focus({ preventScroll: true }); } });
  });
  document.body.append(field);
  field.focus({ preventScroll: true });
}

/** No terminal comes of what was asked for at `from`, or not to where somebody is now. What was typed goes nowhere, and who has typed nothing has the keyboard where it was. */
export function letGo(from: string): void {
  if (ahead?.from !== from || ahead.leads !== undefined) return;
  const { before, field } = ahead, back = field.value === "" && document.activeElement === field;
  end();
  if (back) (before as HTMLElement | null)?.focus({ preventScroll: true });
}

/** `pane` is the one that was asked for at `from`. Whether it may have the keyboard: somebody may type elsewhere by now. */
export function leadTo(pane: string, from: string): boolean {
  if (ahead?.from === from) ahead.leads = pane;
  return ahead !== undefined || !document.activeElement?.matches("input, textarea, [contenteditable]");
}
export const typesAhead = (pane: string): boolean => ahead?.leads === pane;

/** Gives what was typed to the terminal, which takes the keyboard, once no word is in the middle of being written: it would come apart. Until then it can be called off. */
export function handOver(take: (typed: string) => void): () => void {
  const own = ahead!, { field } = own;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const give = (): void => {
    if (ahead !== own) return;
    if (SYLLABLE.test(field.value) ? performance.now() - own.put < PAUSE_MS : own.composes) { timer = setTimeout(give, 50); return; }
    ahead = undefined;
    own.over.abort();
    take(field.value);
    field.remove();
  };
  give();
  return () => clearTimeout(timer);
}
