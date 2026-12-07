/**
 * Each new word fades in, using a stagger inspired by Streamdown
 * (github.com/vercel/streamdown, Apache-2.0). Words take their room on the line as soon as they
 * arrive. The animation in MarkdownStream.css only changes their opacity.
 * The words an update brings are staggered STAGGER_MS apart, closer when that would put the last
 * one more than MAX_BACKLOG_MS out, so a burst reads as evenly as a trickle. A word keeps the
 * delay it was given, so a later update never replays or cuts short its fade.
 */
import { createContext, createElement, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { ConversationTurn } from "../../shared/protocol.ts";

interface MarkdownPieceProps {
  style?: CSSProperties;
  [data: `data-${string}`]: string | undefined;
}

interface MarkdownDraw {
  text(text: string, place: string): ReactNode;
  piece(place: string): MarkdownPieceProps | undefined;
}

export const MarkdownTextContext = createContext<MarkdownDraw | null>(null);

// Claim slots when React visits each child, not when a parent makes all its siblings.
// Otherwise the text after <strong> gets a slot before the words inside it.
function FadeText({ draw, text, place }: { draw: MarkdownDraw; text: string; place: string }): ReactNode {
  return draw.text(text, place);
}
export function drawFadeText(draw: MarkdownDraw | null, key: number, text: string, place: string): ReactNode {
  return draw === null ? text : createElement(FadeText, { key, draw, text, place });
}

type PieceRenderer = (props?: MarkdownPieceProps) => ReactNode;
function FadePiece({ draw, place, render }: { draw: MarkdownDraw; place: string; render: PieceRenderer }): ReactNode {
  return render(draw.piece(place));
}
export function drawFadePiece(draw: MarkdownDraw | null, key: string | number, place: string, render: PieceRenderer): ReactNode {
  return draw === null ? render() : createElement(FadePiece, { key, draw, place, render });
}

/** words 60ms apart, an update's words all started within 600ms (Streamdown: 40 and 320); the fade's 250ms is in MarkdownStream.css */
const STAGGER_MS = 60;
const MAX_BACKLOG_MS = 600;
const MIN_STEP_MS = 4;
/** the fade's own length (chat.css): a word has faded in this long after its delay */
const FADE_MS = 250;

const SPACE = /\s/;
const ONLY_SPACE = /^\s+$/;
// Markdown can give the full stop in `**done**.` its own text run, but it is not a new word.
const CLOSING_PUNCTUATION = /^[.,;:!?…、。！？：；\p{Pe}\p{Pf}]+\s*$/u;
/** CJK has no spaces between words: each of its characters is a word */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}　-〿＀-￯]/u;

/** `text` cut into words, each with the space after it (Streamdown's word split). */
export function splitWords(text: string): string[] {
  const words: string[] = [];
  let word = "";
  let inSpace = false;
  let cjk = false;
  for (const char of text) {
    const space = SPACE.test(char);
    const isCjk = !space && CJK.test(char);
    if (!space && word !== "" && (isCjk || cjk)) { words.push(word); word = ""; inSpace = false; }
    else if (space !== inSpace && word !== "") {
      if (space) { word += char; inSpace = true; continue; }
      words.push(word);
      word = "";
    }
    word += char;
    inSpace = space;
    cjk = isCjk;
  }
  if (word !== "") words.push(word);
  return words;
}

/** How many words a turn's text and thinking hold. */
export function turnWords(turn: ConversationTurn | undefined): number {
  let count = 0;
  for (const part of turn?.parts ?? []) {
    if (part.kind === "text" || part.kind === "thinking") count += splitWords(part.text).filter((word) => !ONLY_SPACE.test(word)).length;
  }
  return count;
}

export interface Pass {
  /** the first new word's delay and the time between new words */
  readonly base: number;
  readonly step: number;
  /** how many new words the pass may start */
  readonly count: number;
}

/**
 * The delays for `count` new words at `now`: they start where the last update's words stopped
 * (no earlier than now, no later than MAX_BACKLOG_MS out) and STAGGER_MS apart, closer when the
 * last would start past MAX_BACKLOG_MS. Streamdown's timeline `take`. `cursor` is when the last
 * update's words were all started; the new one is returned.
 */
export function takePass(cursor: number, count: number, now: number): { pass: Pass; cursor: number } {
  const start = Math.min(Math.max(cursor, now), now + MAX_BACKLOG_MS);
  const limit = now + MAX_BACKLOG_MS;
  let step = STAGGER_MS;
  if (count > 1 && start + (count - 1) * STAGGER_MS > limit) step = start < limit ? Math.max(MIN_STEP_MS, (limit - start) / (count - 1)) : MIN_STEP_MS;
  return { pass: { base: Math.round(start - now), step, count }, cursor: start + count * step };
}

/**
 * The state of the last reply's fade: which words were drawn (by their place in the tree) and the
 * delay each was given, null for one drawn without a fade.
 */
export class WordFade {
  private key: number | null = null;
  private words = 0;
  private cursor = 0;
  private seen = new Map<string, { delay: number; pass: Pass } | null>();
  private pass: Pass = { base: 0, step: 0, count: 0 };
  private started = 0;
  private lastDelay: number | null = null;
  /** the reply was drawn as plain text again (settle) and has not grown since */
  settled = false;

  /** When the last word given a fade has faded in (the clock `update` was given). */
  get settlesAt(): number {
    return this.cursor + FADE_MS;
  }

  /**
   * The reply is done and its fades have played: it is drawn as plain text, its word spans gone, and
   * each word drawn again later (the agent took the turn up again) is drawn as it is, not faded twice.
   */
  settle(): void {
    for (const place of this.seen.keys()) this.seen.set(place, null);
    this.pass = { base: 0, step: 0, count: 0 };
    this.lastDelay = null;
    this.settled = true;
  }

  /**
   * Starts an update's pass when the reply drawn at row `key` holds `words` words and held fewer
   * before. A reply on a row that was not there before (`newRow`) fades from its first word; one
   * that was (a send under it dropped) is drawn as it stands. While `still` (the chat was just
   * opened or is hidden) new words are drawn without a fade. Words drawn again in a place not seen
   * before (a fold opened, the row scrolled back in) get no fade unless the reply grew.
   */
  update(key: number | null, words: number, newRow: boolean, still: boolean, now: number): boolean {
    if (key !== this.key) {
      this.key = key;
      this.words = newRow && !still ? 0 : words;
      this.pass = { base: 0, step: 0, count: 0 };
      this.lastDelay = null;
      if (this.seen.size > 20_000) this.seen = new Map();
    }
    if (words === this.words) return false;
    const grew = still ? 0 : Math.max(0, words - this.words);
    this.words = words;
    if (grew > 0) this.settled = false;
    const taken = takePass(this.cursor, grew, now);
    if (grew > 0) this.cursor = taken.cursor;
    this.pass = taken.pass;
    this.started = 0;
    this.lastDelay = null;
    return true;
  }

  /** The delay of the word drawn at `place`: given once, the first time it is drawn; null draws it as it is. */
  delay(place: string, withPrevious = false): number | null {
    const known = this.seen.get(place);
    if (known !== undefined) {
      this.lastDelay = known?.pass === this.pass ? known.delay : null;
      return known?.delay ?? null;
    }
    const delay = withPrevious ? this.lastDelay
      : this.started < this.pass.count ? Math.round(this.pass.base + this.started++ * this.pass.step) : null;
    this.seen.set(place, delay === null ? null : { delay, pass: this.pass });
    this.lastDelay = delay;
    return delay;
  }

  /** `text` drawn a span per word, each new one fading in (MarkdownTextContext's drawing). */
  text(text: string, place: string): ReactNode {
    return splitWords(text).map((word, index) => {
      if (ONLY_SPACE.test(word)) return word;
      const withPrevious = index === 0 && CLOSING_PUNCTUATION.test(word);
      return createElement("span", { key: index, ...fadeProps(this.delay(`${place}:${index}`, withPrevious)) }, word);
    });
  }

  /**
   * A piece that is not a word (a bullet, code, a quote, a rule, a table, an image): it takes the
   * next turn among the words, so it never shows before the words written ahead of it. Its markup
   * (`-`, the backticks, the fence) is counted among the words, so it takes no turn from them.
   */
  piece(place: string): MarkdownPieceProps | undefined {
    return fadeProps(this.delay(`${place}#`));
  }
}

function fadeProps(delay: number | null): MarkdownPieceProps | undefined {
  return delay === null ? undefined : { "data-chat-word-fade": "", style: { animationDelay: `${delay}ms` } };
}

/**
 * Animate the newest assistant turn, including when its first update is a complete reply.
 * Rows the reader already saw seed the count without starting an animation. After the last
 * fade of a finished reply, drop the spans so they don't accumulate in the transcript.
 */
export function useWordFade(turn: ConversationTurn, enabled: boolean, seen: boolean, live: boolean): MarkdownDraw | null {
  const active = useRef<WordFade | null>(null);
  const drawn = useRef(false);
  const [, wake] = useState(0);
  const words = useMemo(() => enabled ? turnWords(turn) : 0, [enabled, turn]);
  const now = performance.now();
  if (!enabled) active.current = null;
  else {
    const still = seen || (active.current === null && drawn.current);
    const fade = active.current ??= new WordFade();
    fade.update(0, words, true, still, now);
    if (!live && now >= fade.settlesAt && !fade.settled) fade.settle();
    else if (live) fade.settled = false;
  }
  const fade = active.current;
  const settlesAt = fade?.settlesAt ?? 0;
  const plain = fade === null || fade.settled;
  useEffect(() => { drawn.current = true; }, []);
  useEffect(() => {
    if (live || plain) return;
    const timer = window.setTimeout(() => wake((count) => count + 1), Math.max(0, settlesAt - performance.now()) + 16);
    return () => window.clearTimeout(timer);
  }, [live, plain, settlesAt]);
  return useMemo(() => fade === null || plain ? null : ({ text: (text, place) => fade.text(text, place), piece: (place) => fade.piece(place) }), [fade, plain]);
}
