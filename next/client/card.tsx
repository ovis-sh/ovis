import { Check, ChevronDown, ChevronUp, LoaderCircle } from "lucide-react";
import { type PointerEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { grants } from "../protocol/plain.ts";
import type { Question } from "../protocol/v1.ts";
import { Drawing } from "./chat/drawing.tsx";
import { later } from "./later.ts";
import { isOpen, isTrouble, type Sent } from "./outbox.ts";
import { TOOL } from "./parts.tsx";
import { chatSettings as settings } from "./chat/settings.ts";
import { t } from "./card-words.ts";

const useKeyed = later(() => import("./keyed.tsx"));

/** So long a new card takes no tap: nobody has read it, and the thumb may have meant what stood there before. */
export const FRESH_MS = 600;

/** All that is asked, as one text: the same question may be drawn anew with other words, and is then as new as another one. */
export const askedIn = ({ id, text, about, options, screen }: Question): string => JSON.stringify([id, text, about, options, screen?.id]);

/** When the press that is under way began, on the clock of the events: on a slow device its handler runs much later. A held Enter presses again and again, and none of those is one. */
let pressed: number | undefined;
const presses = ({ key }: KeyboardEvent): boolean => key === "Enter" || key === " ";
document.addEventListener("pointerdown", ({ timeStamp }) => { pressed = timeStamp; }, true);
document.addEventListener("keydown", (event) => { if (presses(event)) pressed = !event.repeat ? event.timeStamp : event.key === "Enter" ? -Infinity : pressed; }, true);
// it is over once everybody has heard of its end, by when the next one may have begun
for (const end of ["click", "keyup", "pointercancel"] as const) document.addEventListener(end, (event) => { if (event instanceof KeyboardEvent && !presses(event)) return; const over = pressed; setTimeout(() => { if (pressed === over) pressed = undefined; }); }, true);

/**
 * Whether the press that is under way is meant for `what`: that was on the screen, and stood there for a moment, before the
 * finger or the key came down. `anew` lets that moment begin again, as after a press that came too early to a question: so a
 * run of taps never gets through. `read` is told once somebody can have read it. Undefined is nothing, and not new where one begins with it.
 */
export function useMeant(what: unknown, read?: () => void): { isMeant: () => boolean; anew: () => void } {
  const since = useRef(what === undefined ? -Infinity : Infinity), anew = (): void => { if (since.current < Infinity) since.current = performance.now(); };
  useLayoutEffect(() => {
    if (what === undefined && since.current === -Infinity) return;
    since.current = Infinity;
    // the second frame begins once the first is drawn: a slow device takes long for that, and a hidden page does it not at all
    let timer: ReturnType<typeof setTimeout> | undefined, frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => { since.current = performance.now(); timer = setTimeout(() => read?.(), FRESH_MS); });
    });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, [what]);
  return { anew, isMeant: () => (pressed ?? performance.now()) - since.current >= FRESH_MS };
}

/** The same for a question, whose `content` is shown as `fresh` until it can have been read. */
export function useRead(content: string) {
  const [stands, setStands] = useState({ content }), [read, setRead] = useState<typeof stands>();
  // at once: words that come back are as new as others
  if (stands.content !== content) setStands({ content });
  const fresh = stands.content !== content || read !== stands, { isMeant } = useMeant(stands, () => setRead(stands));
  /** The same words are new again, as where they came to stand under the finger. */
  const anew = (): void => setStands({ content });
  return {
    fresh, anew,
    begins: { onPointerDownCapture: (event: PointerEvent): void => { if (fresh) { event.preventDefault(); anew(); } } },
    isMeant: (): boolean => { const is = isMeant(); if (!is) anew(); return is; },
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

/** What an option is called, without the "(Recommended)" that Claude Code writes into its own pick: that is shown beside it. */
const nameOf = (label: string): { name: string; pick: boolean } => { const name = label.replace(/^\(recommended\)\s+|\s*\(recommended\)$/i, ""); return { name: name || label, pick: name !== "" && name !== label }; };

/** The label of what was answered, or the key that was pressed in a dialog that nobody can read. */
export const answerOf = ({ question, options, text }: Extract<Sent["what"], { kind: "answer" }>): string =>
  [...options.flatMap((id) => question.screen ? id : question.options.filter((option) => option.id === id).slice(0, 1).map(({ label }) => nameOf(label).name)), ...text ? [text] : []].join(", ");

/**
 * The question of a pane and its answers. `sent` is the last answer given to it, which the outbox keeps, so the card
 * may close and open again and still says what was pressed. Give it the question's id as `key`: another question is another card.
 */
export function Card({ question, behind, sent, answer, watch, terminal }: {
  question: Question; /** Something covers it: nobody has read it before that is gone. */ behind: boolean; sent: Sent | undefined; answer: (options: string[], text: string | null) => void; /** Nobody can answer from here. */ watch: boolean; terminal: ReactNode;
}) {
  const { text, about, options, many, write, screen } = question, keyed = useKeyed(screen !== undefined);
  const given = sent?.what.kind === "answer" ? sent.what : undefined;
  /** What is on its way, also from the message box or another tab: it shows instead of what was picked here. A key is that until the screen has changed. */
  const out = sent && !isTrouble(sent) && given?.question.screen?.id === screen?.id ? given : undefined;
  const [chosen, setChosen] = useState<readonly string[]>(given?.options ?? []);
  const [own, setOwn] = useState(screen ? "" : given?.text ?? "");
  const { fresh, anew, begins, isMeant } = useRead(`${askedIn(question)}${sent && isTrouble(sent) ? sent.request : ""}${behind}${screen !== undefined && !keyed}`);
  /** Down to one line, so that what the answer depends on can be read above it. */
  const [folded, setFolded] = useState(false);
  const still = fresh || watch || out !== undefined;
  const words = own.trim() || null;
  const press = (id: string): void => {
    if (!isMeant() || still) return;
    if (!many) return answer([id], null);
    setChosen((now) => now.includes(id) ? now.filter((other) => other !== id) : [...now, id]);
  };
  const hand = (): void => { if (isMeant() && !still && (words || chosen.length > 0)) answer(many ? chosen.filter((id) => options.some((option) => option.id === id)) : [], words); };
  const said = sent && saidOf(sent);

  const kinds = grants(options.map(({ label }) => label));
  const panel = "flex-none rounded-xl border border-hair bg-frame shadow-edge";
  return (
    <section className="card mx-auto mb-2 flex max-h-[60%] w-[calc(100%-1.5rem)] max-w-(--chat-width) flex-col gap-2 overflow-y-auto overscroll-contain rounded-2xl border border-hair-strong bg-well p-2 shadow-card" aria-label={t.question} {...begins}>
      <header className="flex flex-none items-center gap-2 pl-2">
        <i className="size-1.75 flex-none rounded-full bg-accent" />
        <h2 className={`min-w-0 flex-1 text-sm font-semibold whitespace-pre-wrap text-strong ${folded ? "truncate" : ""}`}>{screen ? t.unreadable : text}</h2>
        {/* unfolded, the answers come to stand under the finger: they are new again */}
        <button type="button" className={`${TOOL} mr-1 self-start text-dim`} aria-label={t.wholeQuestion} aria-expanded={!folded} onClick={() => { setFolded(!folded); anew(); }}>{folded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</button>
      </header>
      {!folded && <>
        {about && <pre className={`${panel} px-3 py-2 text-xs/normal break-words whitespace-pre-wrap`} tabIndex={0}><Drawing text={about} /></pre>}
        {options.length === 0 && !write && (screen && keyed
          ? <keyed.Keyed {...{ screen, sent, still, terminal, own, setOwn }} busy={out !== undefined} press={watch ? null : (key, words, free) => { const goes = isMeant() ? !still : free && !out; if (goes) answer(key ? [key] : [], words); return goes; }} />
          : <p className="px-2 pb-1 text-sm text-dim">{watch ? t.unreadable : t.answerInTerminal} {terminal}</p>)}
        {options.length > 0 && <div className={`${panel} divide-y divide-hair overflow-hidden`} role={many ? "group" : undefined}>
          {options.map(({ id, label, detail }, i) => {
            const on = (out?.options ?? (many ? chosen : [])).includes(id), kind = kinds[i], { name, pick } = nameOf(label);
            return (
              <button key={id} type="button" aria-pressed={on} aria-disabled={still} disabled={watch} onClick={() => press(id)}
                className="option flex min-h-8.5 w-full items-baseline gap-2 px-3 py-2 text-left text-sm text-strong hover:bg-hover aria-disabled:text-dim aria-pressed:bg-accent-soft aria-pressed:text-strong aria-pressed:shadow-[inset_0_0_0_1px_var(--accent)] touch:min-h-11 touch:text-lg">
                <i className="grid h-4.5 min-w-5 flex-none place-items-center rounded-xs bg-key px-1 font-mono text-2xs font-medium text-dim not-italic">{many && on ? <Check size={12} /> : i + 1}</i>
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1 font-medium">
                  <span className="min-w-0">{name}</span>
                  {pick && <small className="rounded-full bg-accent-soft px-1.75 text-xs/5 font-normal text-accent">{t.recommended}</small>}
                  {kind && <small className="ml-auto rounded-full bg-raised px-1.75 text-xs/5 font-normal text-dim">{t.grants[kind]}</small>}
                  {detail && <small className="basis-full text-xs font-normal text-dim touch:text-base">{detail}</small>}
                </span>
                {on && !many && isOpen(sent!) && <LoaderCircle size={16} className="flex-none animate-spin self-center text-accent" />}
              </button>
            );
          })}
        </div>}
        {write && !watch && <label className="flex flex-none flex-col gap-1 px-2 text-xs text-dim">{options.length > 0 && t.orOwnWords}
          <textarea className="max-h-36 min-h-8.5 w-full resize-none rounded-md border border-line-strong bg-input px-3 py-1.5 text-text [field-sizing:content] touch:min-h-11 touch:py-2.5 text-chat/normal touch:text-[length:max(16px,var(--chat-size))]" rows={1} value={out ? out.text ?? "" : own} placeholder={t.ownWords} aria-label={t.ownWords} readOnly={out !== undefined} onChange={(event) => setOwn(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing && event.keyCode !== 229 && (settings.enterSends || event.metaKey || event.ctrlKey)) { event.preventDefault(); if (words) hand(); } }} />
        </label>}
        {!watch && (many || words) && <button type="button" className="mx-2 mb-1 min-h-8.5 flex-none self-start rounded-md bg-primary px-4 font-medium text-on-primary aria-disabled:opacity-50 touch:min-h-11" aria-disabled={still || (!words && chosen.length === 0)} onClick={hand}>{t.submit}</button>}
      </>}
      <p className={`px-2 text-xs/normal empty:hidden ${sent && isTrouble(sent) ? "text-blocked" : "text-dim"}`} role="status">{said}</p>
    </section>
  );
}
