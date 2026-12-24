import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import type { Question } from "../protocol/v1.ts";
import type { Sent } from "./outbox.ts";
import { t } from "./words.ts";

/** So long a new card takes no tap: nobody has read it, and the thumb may have meant what stood there before. */
export const FRESH_MS = 600;

/** All that is asked, as one text: the same question may be drawn anew with other words, and is then as new as another one. */
export const askedIn = ({ id, text, about, options, screen }: Question): string => JSON.stringify([id, text, about, options, screen?.id]);

/**
 * Whether `content` has stood long enough to be read. A press before that is none, and so is one that began before it or
 * on other words, however late the finger or the key is let go: `begins` hears on the box where a press begins, `isMeant` says at its end
 * whether it counts.
 */
export function useRead(content: string) {
  const [stands, setStands] = useState({ content, read: false });
  // at once: words that come back are as new as others
  if (stands.content !== content) setStands({ content, read: false });
  const fresh = stands.content !== content || !stands.read;
  useEffect(() => {
    if (stands.read) return;
    // from the picture on: a slow device draws it long after it was made, a hidden page not at all
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => { timer = setTimeout(() => setStands({ ...stands, read: true }), FRESH_MS); });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [stands]);
  /** What stood there when the press began; null where that could not be read, undefined where nobody heard it begin. */
  const began = useRef<typeof stands | null>(undefined);
  return {
    fresh,
    /** The same words are new again, as where they came to stand under the finger. */
    anew: (): void => setStands({ content, read: false }),
    begins: {
      onPointerDownCapture: (event: PointerEvent): void => { began.current = fresh ? null : stands; if (fresh) event.preventDefault(); },
      // any other key, pressed while one of these is held, begins nothing; a held Enter presses again and again, a held Space once
      onKeyDownCapture: ({ key, repeat }: KeyboardEvent): void => { if (key === "Enter" || (key === " " && !repeat)) began.current = fresh || repeat ? null : stands; },
    },
    isMeant: (): boolean => { const on = began.current; began.current = undefined; return !fresh && (on === undefined || on === stands); },
  };
}

/** What became of an answer, in words; null while there is nothing to say. */
export function saidOf({ state, what, unsure }: Sent): string | null {
  const answer = what.kind === "answer";
  switch (state) {
    case "sending": return t.sending;
    case "waiting": return answer ? t.waitsForConnection : unsure ? t.messageUnsure : t.messageWaits;
    case "expired": return t.answerExpired;
    case "gone": return t.answerGone;
    case "refused": return t.answerRefused;
    case "unclear": return answer ? t.answerUnclear : t.messageUnclear;
    case "missing": return t.messageMissing;
    case "delivered": return null;
  }
}
