/**
 * Send pressed while the message's files still upload. This is the one owner of that press: whether the box says it
 * waits, and whether and when it goes, are both read from here, so no other note of the box can hide a Send that is
 * still to come. A model checks it (formal/upload-wait.tla.ts).
 */

/** What a press goes by, as the box shows it: the wait goes on only while all of it stays as it was pressed on. */
export interface UploadWaitView {
  readonly text: string;
  readonly draftKey: string;
  /** composerDrafts.replacements: a write from elsewhere, though of the same text, took the files out of it */
  readonly replacements: number;
  /** the dropped connections and Codex moves so far: one that came back in between is still a change */
  readonly drops: number;
  readonly agent: string | null;
  /** the conversation open in the pane, whichever agent's (keyedConversation); null while the host names none */
  readonly conversation: string | null;
  /** the question card open, which the message answers: with another, or none, it would be another message */
  readonly card: string | null;
  readonly comments: string;
}

export interface UploadWaitFile { readonly id: number; readonly state: "uploading" | "ready" | "error" | "no-room" }

interface Press extends UploadWaitView {
  readonly files: readonly number[];
  readonly uploads: readonly number[];
  readonly now: boolean;
  readonly hold: boolean;
}

/**
 * `told`: nothing is left to say. The box shows why (the failed file's own note, the count of characters over), or another
 * tab took the message out of it.
 */
export type UploadWaitStep =
  | { readonly is: "none" | "waiting" | "told" | "disconnected" | "changed" }
  | { readonly is: "send"; readonly now: boolean; readonly hold: boolean };

const VIEW = ["text", "draftKey", "replacements", "drops", "agent", "card", "comments"] as const satisfies readonly (keyof UploadWaitView)[];

/** The presses a box took with it when it left the page, by draft: the conversation each was for. */
const left = new Map<string, string | null>();

export class UploadWait {
  private pressed: Press | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly waiting = (): boolean => this.pressed !== null;

  /** The first press counts, as it would with no upload: a second one, plain where the first was a hold, changes nothing. */
  press(view: UploadWaitView, files: readonly UploadWaitFile[], how: { readonly now: boolean; readonly hold: boolean }): void {
    if (this.pressed !== null) return;
    this.pressed = { ...view, ...how, files: files.map(({ id }) => id), uploads: files.filter(({ state }) => state === "uploading").map(({ id }) => id) };
    this.tell();
  }

  /** An upload put its path in the text: the one edit the wait follows. */
  follow(from: string, to: string): void {
    if (this.pressed?.text === from) this.pressed = { ...this.pressed, text: to };
  }

  /** The person took the press back. Answers whether there was one. */
  end(): boolean {
    if (this.pressed === null) return false;
    this.pressed = null;
    this.tell();
    return true;
  }

  /** What becomes of the press, for the box as it is now. Anything but `waiting` ends the wait, before the message goes. */
  next(view: UploadWaitView, connected: boolean, files: readonly UploadWaitFile[]): UploadWaitStep {
    const pressed = this.pressed;
    if (pressed === null) return { is: "none" };
    const step = judge(pressed, view, connected, files);
    if (step.is !== "waiting") this.end();
    return step;
  }

  /** The box leaves the page, and its uploads with it: the press is kept as one to tell of (`takeLeft`), never to send. */
  leave(): void {
    if (this.pressed !== null) left.set(this.pressed.draftKey, this.pressed.conversation);
    this.end();
  }

  private tell(): void { for (const listener of [...this.listeners]) listener(); }
}

function judge(pressed: Press, view: UploadWaitView, connected: boolean, files: readonly UploadWaitFile[]): UploadWaitStep {
  if (!connected) return { is: "disconnected" };
  if (files.some(({ id, state }) => (state === "error" || state === "no-room") && pressed.uploads.includes(id))) return { is: "told" };
  const moved = view.conversation !== pressed.conversation;
  if (VIEW.some((name) => pressed[name] !== view[name]) || (moved && view.conversation !== null)
    || files.length !== pressed.files.length || !files.every(({ id }) => pressed.files.includes(id))) return { is: pressed.text !== "" && view.text === "" ? "told" : "changed" };
  // the host names no conversation for a moment while it looks again: that ends no wait, but nothing goes until it does
  if (files.some(({ state }) => state === "uploading")) return { is: "waiting" };
  if (moved) return { is: "changed" };
  return { is: "send", now: pressed.now, hold: pressed.hold };
}

/** Whether a press waited in this draft's box when it left the page, for the conversation shown now. Told once. */
export function takeLeft(draftKey: string, conversation: string | null): boolean {
  const kept = left.get(draftKey);
  return left.delete(draftKey) && kept === conversation;
}
