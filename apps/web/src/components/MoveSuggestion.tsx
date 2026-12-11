/**
 * The one suggestion to move this PC from herdr to herdr-core: a line in the notice stack, shown while the move (or the
 * install before it) is offered, no move was ever tried here and nothing of a move is going on, until it is answered.
 * Only on the PC's own app in a browser: never in the desktop app's window, nor on a PC reached through the hosted
 * shell. The answer (Not now, closing the line, or the confirm's end either way) goes to the PC's shared preferences
 * (`moveSuggestionDismissed`), which keep it for every device of that PC and never take it back; Settings → Runtime keeps
 * the move. Move… asks once what moves and what does not, then starts the move through its own API, once, and hands the
 * rest (a wait for busy panes, the progress) to Settings → Runtime.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";

import "./LanExposureNotice.css";
import "./MoveSuggestion.css";

import type { MovePlan, MovePlanResponse, MoveSuggestionFacts } from "../../../../packages/protocol/runtime-move.ts";
import { desktopAccount } from "../lib/account/desktop.ts";
import { fetchMovePlan, fetchMoveSuggestion, installHerdrCore, startMove } from "../lib/api.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { inDesktopApp } from "../lib/nativeApp.ts";
import { agentName, paneAgent, said } from "../lib/runtimeMove.ts";
import { useSettings } from "../lib/settings.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { shellMode } from "../lib/shellMode.ts";
import { controlAfter, nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";

/** the page is the PC's own app in a browser, a phone's included: not the desktop app's window, nor the hosted shell's page of a PC */
function surfaceOffersMove(): boolean {
  return !inDesktopApp() && desktopAccount() === null && shellMode() === null;
}

/** offered, never tried here, and untouched: no move waits, runs or ended, and no earlier move's terminals hold it back */
function suggested(answer: MovePlanResponse, facts: MoveSuggestionFacts): boolean {
  if (facts.tried || answer.status.state !== "idle") return false;
  return answer.available ? answer.previous === undefined : answer.install !== undefined;
}

/** what the suggestion made of the server's answers, on its anchor for the tests: off (not asked), asking, none, shown, confirming */
type Phase = "off" | "asking" | "none" | "shown" | "confirming";

/** `enabled`: this page drives the PC that served it, that PC is the one in view, and nothing more pressing is on screen */
export function MoveSuggestion({ enabled, onStarted }: { enabled: boolean; onStarted: () => void }) {
  const t = useT();
  const { settings, update } = useSettings();
  const [read, setRead] = useState<{ answer: MovePlanResponse | null; suggest: boolean } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [refocus, setRefocus] = useState(0);
  const anchor = useRef<HTMLSpanElement>(null);
  // the confirm's start went out: from then on nothing closes it, and nothing sends it again
  const sending = useRef(false);
  // this page gave the answer: one that arrives from another device closes the confirm open here instead
  const answeredHere = useRef(false);
  const answered = settings.moveSuggestionDismissed;
  const asking = enabled && !answered && surfaceOffersMove();

  useEffect(() => {
    if (!asking) return;
    const asked = new AbortController();
    // a page that may not move this PC is refused (403), as is an older server: then there is nothing to suggest
    void Promise.all([fetchMovePlan(asked.signal), fetchMoveSuggestion(asked.signal)]).then(
      ([answer, facts]) => { if (!asked.signal.aborted) setRead({ answer, suggest: suggested(answer, facts) }); },
      () => { if (!asked.signal.aborted) setRead({ answer: null, suggest: false }); },
    );
    return () => asked.abort();
  }, [asking]);
  useEffect(() => { if (confirming && answered && !answeredHere.current) setConfirming(false); }, [confirming, answered]);
  // the control that opened what just went is gone with it: the focus goes to the next one, not to the page
  useLayoutEffect(() => {
    if (refocus === 0 || anchor.current === null) return;
    controlAfter(anchor.current)?.focus({ preventScroll: true });
  }, [refocus]);

  const answer = (): void => {
    answeredHere.current = true;
    update({ moveSuggestionDismissed: true });
  };
  const leave = (): void => {
    answer();
    setRefocus((count) => count + 1);
  };
  const phase: Phase = confirming ? "confirming" : !asking ? "off" : read === null ? "asking" : read.suggest ? "shown" : "none";
  return (
    <>
      <span ref={anchor} hidden data-move-suggestion={phase} />
      {phase === "shown" && (
        <div className="update-notice" role="status" data-testid="move-suggestion">
          <span>{t("herdr-core uses several times less CPU and keys respond faster. Move this PC's terminals and agents to it?")}</span>
          <div className="lan-exposure-actions">
            <button type="button" className="btn" onClick={() => setConfirming(true)}>{t("Move…|move suggestion")}</button>
            <button type="button" className="btn btn-ghost" onClick={leave}>{t("Not now")}</button>
            <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={leave}><X /></button>
          </div>
        </div>
      )}
      {confirming && read?.answer && <MoveConfirm answer={read.answer} sending={sending} onAnswer={answer}
        onClose={() => { if (sending.current) return; leave(); setConfirming(false); }}
        onStarted={() => { setConfirming(false); onStarted(); }} />}
    </>
  );
}

function MoveConfirm({ answer, sending, onAnswer, onClose, onStarted }: { answer: MovePlanResponse; sending: MutableRefObject<boolean>; onAnswer: () => void; onClose: () => void; onStarted: () => void }) {
  const t = useT();
  const id = useId();
  const first = useRef<HTMLButtonElement>(null);
  const surface = useFocusTrap<HTMLDivElement>(true, { initialFocus: first });
  const [current, setCurrent] = useState(answer);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  usePhoneSheetBack(() => { if (sending.current) return false; onClose(); });

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || nativeModalOver(surface.current)) return;
      event.stopPropagation();
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const plan = current.available ? current.plan : null;
  const install = current.available ? null : current.install ?? null;

  const move = async (): Promise<void> => {
    // taken at once, before React draws the pending state: a second press, or a close, finds it held
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setError(null);
    onAnswer();
    try {
      let revision = plan?.revision;
      if (revision === undefined) {
        await installHerdrCore();
        const next = await fetchMovePlan();
        setCurrent(next);
        if (!next.available) throw new Error(t("herdr-core is installed, but the move is not offered yet. Try it from Settings → Runtime."));
        revision = next.plan.revision;
      }
      await startMove(revision);
      onStarted();
    } catch (reason: unknown) {
      setError(said(reason));
      sending.current = false;
      setPending(false);
      // a plan that changed meanwhile is refused: the next press names the one the server holds now
      void fetchMovePlan().then(setCurrent, () => {});
    }
  };

  return createPortal(
    <div className="modal-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={surface} className="modal move-suggestion" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1} data-testid="move-suggestion-confirm">
        <header className="modal-header">
          <h2 className="modal-title" id={`${id}-title`}>{t("Move to herdr-core?")}</h2>
          <button type="button" className="icon-button" aria-label={t("Close")} disabled={pending} onClick={onClose}><X aria-hidden="true" /></button>
        </header>
        <div className="modal-body">
          <h3 className="move-suggestion-heading">{t("Moves")}</h3>
          <ul className="move-suggestion-list">
            <li>{t("Workspaces, tabs and splits")}</li>
            {plan === null ? <li>{t("Your terminals and agents, recreated on herdr-core")}</li> : <PlanMoves t={t} plan={plan} />}
          </ul>
          <h3 className="move-suggestion-heading">{t("Stays behind")}</h3>
          <ul className="move-suggestion-list">
            <li>{t("Scrollback (earlier output)")}</li>
            <li>{t("Programs running in a shell")}</li>
          </ul>
          {plan !== null && <PlanWait t={t} plan={plan} />}
          {install !== null && <p className="move-suggestion-note">{t("First installs herdr-core {version} into ~/.local/bin.", { version: install.version })}</p>}
          <p className="move-suggestion-note">{t("To go back, switch to herdr in Settings → Runtime. That changes which engine Ovis shows: it does not move terminals back or reopen the agents the move closed.")}</p>
          {error !== null && <p className="move-suggestion-error" role="alert">{error}</p>}
        </div>
        <footer className="modal-footer">
          <button ref={first} type="button" className="btn" disabled={pending} onClick={onClose}>{t("Cancel")}</button>
          <button type="button" className="btn btn-primary" disabled={pending} aria-busy={pending} onClick={() => void move()}>{t("Move to herdr-core")}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** the plan's terminals and agents, as the move recreates them */
function PlanMoves({ t, plan }: { t: Translate; plan: MovePlan }) {
  const shells = plan.panes.filter((pane) => paneAgent(pane) === null).length;
  const agents = [...new Set(plan.panes.flatMap((pane) => { const agent = paneAgent(pane); return agent === null ? [] : [agentName(agent)]; }))];
  return <>
    <li>{t("Terminals, as new shells in the same folders: {count}", { count: shells })}</li>
    {agents.length > 0 && <li>{t("Agents, closed in herdr and reopened on herdr-core where Ovis can: {names}", { names: agents.join(", ") })}</li>}
  </>;
}

/** why the move would not go at once: busy panes it waits for, and agents only the person can close */
function PlanWait({ t, plan }: { t: Translate; plan: MovePlan }) {
  const busy = plan.panes.some((pane) => pane.verdict.kind === "busy");
  const yours = plan.panes.some((pane) => pane.verdict.kind === "needs_you");
  if (!busy && !yours) return null;
  return <>
    {busy && <p className="move-suggestion-note">{t("Busy agents and running commands: the move waits until they finish.")}</p>}
    {yours && <p className="move-suggestion-note">{t("An agent with a draft in its input, or one Ovis cannot close, waits for you to close it.")}</p>}
    <p className="move-suggestion-note">{t("Settings → Runtime shows the wait.")}</p>
  </>;
}
