/** What a key is to a shell that a field has another use for, or that would mend here what the shell has to. */
const KEYS: Readonly<Record<string, string>> = { Tab: "\t", Backspace: "\x7f", Escape: "\x1b", ArrowUp: "\x1b[A", ArrowDown: "\x1b[B", ArrowRight: "\x1b[C", ArrowLeft: "\x1b[D" };

/** So long at most a menu that closes hands the keyboard on by itself. */
const CLOSES_MS = 500;

let field: HTMLTextAreaElement | undefined, composes = false, leads: string | undefined, over = new AbortController();

/** Somebody went elsewhere, or there will be no terminal: what was typed for it goes nowhere. */
export function letGo(): void { const own = field; field = leads = undefined; over.abort(); own?.remove(); }

/**
 * Takes the keyboard while a terminal is made that somebody asked for. What they type went into the one they looked at
 * or to the button, which a space or Enter pressed once more. The field is out of sight, and takes composed syllables too.
 */
export function typeAhead(): void {
  letGo();
  const before = document.activeElement, own = document.createElement("textarea"), put = (keys: string): void => own.setRangeText(keys, own.selectionStart, own.selectionEnd, "end");
  own.className = "fixed size-px opacity-0";
  // the keyboard of a touch screen stays if it is there, and else none comes
  own.inputMode = before instanceof HTMLTextAreaElement ? before.inputMode : "none";
  for (const [name, value] of [["autocapitalize", "none"], ["autocorrect", "off"], ["spellcheck", "false"]] as const) own.setAttribute(name, value);
  own.addEventListener("keydown", (event) => {
    const { key, ctrlKey, altKey, metaKey, shiftKey, isComposing } = event;
    if (isComposing || altKey || metaKey || shiftKey) return;
    // but for the one that pastes
    const keys = !ctrlKey ? KEYS[key] : /^[a-uw-z]$/.test(key) ? String.fromCharCode(key.charCodeAt(0) & 31) : undefined;
    if (keys === undefined) return;
    event.preventDefault();
    put(keys);
  });
  // each line of it would be a command at once, that nobody has seen there
  own.addEventListener("paste", (event) => { if (/[\r\n]/.test(event.clipboardData?.getData("text/plain") ?? "")) event.preventDefault(); });
  composes = false;
  own.addEventListener("compositionstart", () => { composes = true; });
  own.addEventListener("compositionend", () => { composes = false; });
  // whoever presses or clicks something since may go elsewhere with it. Before that it is the menu this was chosen in, which
  // hands the keyboard back to where it was; and a window that comes to the front again gives it back here
  const began = performance.now();
  let used = false;
  over = new AbortController();
  for (const type of ["keydown", "pointerdown"]) document.addEventListener(type, () => { used = true; }, { capture: true, signal: over.signal });
  own.addEventListener("blur", () => {
    if (field !== own || !document.hasFocus()) return;
    if (used || performance.now() - began > CLOSES_MS) letGo(); else queueMicrotask(() => { if (field === own) own.focus({ preventScroll: true }); });
  });
  document.body.append(own);
  own.focus({ preventScroll: true });
  field = own;
}

/** `pane`, by its address at its PC, is the one it was typed for. Whether it may have the keyboard: somebody may type elsewhere by now. */
export function leadTo(pane: string): boolean {
  leads = pane;
  return field !== undefined || !document.activeElement?.matches("input, textarea, [contenteditable]");
}
export const typesAhead = (pane: string): boolean => field !== undefined && leads === pane;

/** Gives what was typed to the terminal, which takes the keyboard. A syllable that is being written is waited for, or it would come apart. */
export function handOver(take: (typed: string) => void): void {
  const own = field!, give = (): void => {
    if (field !== own) return;
    field = leads = undefined;
    over.abort();
    take(own.value.replaceAll("\n", "\r"));
    own.remove();
  };
  if (composes) own.addEventListener("compositionend", give, { once: true }); else give();
}
