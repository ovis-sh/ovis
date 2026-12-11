/**
 * The one suggestion to move this PC from herdr to herdr-core: a line in the notice stack, shown while the move (or the
 * install before it) is offered and nothing of a move has happened yet, until it is answered. Any answer (Move…, Not
 * now, closing it) is kept in the shared preferences (`moveSuggestionDismissed`), on the PC, so its other devices stop
 * asking too; Settings → Runtime keeps the move either way. Move… asks once what moves and what does not, then starts
 * the move Settings → Runtime offers through its own API, and hands the rest (a wait for busy panes, the progress) to
 * that page.
 */
import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { createPortal } from "react-dom";

import "./LanExposureNotice.css";
import "./MoveSuggestion.css";

import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { fetchMovePlan, installHerdrCore, startMove } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { agentName, paneAgent, said } from "../lib/runtimeMove.ts";
import { useSettings } from "../lib/settings.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";

/** offered, and untouched: no move waits, runs or ended, and no earlier move's terminals hold it back */
function suggested(answer: MovePlanResponse): boolean {
  if (answer.status.state !== "idle") return false;
  return answer.available ? answer.previous === undefined : answer.install !== undefined;
}

/** `enabled`: this page drives the PC that served it, that PC is the one in view, and nothing more pressing is on screen */
export function MoveSuggestion({ enabled, onStarted }: { enabled: boolean; onStarted: () => void }) {
  const t = useT();
  const { settings, update } = useSettings();
  const [answer, setAnswer] = useState<MovePlanResponse | null>(null);
  const [confirming, setConfirming] = useState(false);
  const asking = enabled && !settings.moveSuggestionDismissed;

  useEffect(() => {
    if (!asking) return;
    const asked = new AbortController();
    // a page that may not move this PC is refused (403): then there is nothing to suggest
    void fetchMovePlan(asked.signal).then((next) => { if (!asked.signal.aborted) setAnswer(next); }, () => {});
    return () => asked.abort();
  }, [asking]);

  if (confirming && answer !== null) return <MoveConfirm answer={answer} onClose={() => setConfirming(false)} onStarted={() => { setConfirming(false); onStarted(); }} />;
  if (!asking || answer === null || !suggested(answer)) return null;
  const answered = (): void => update({ moveSuggestionDismissed: true });
  return (
    <div className="update-notice" role="status" data-testid="move-suggestion">
      <span>{t("herdr-core uses several times less CPU and keys respond faster. Move this PC's terminals and agents to it?")}</span>
      <div className="lan-exposure-actions">
        <button type="button" className="btn" onClick={() => { answered(); setConfirming(true); }}>{t("Move…|move suggestion")}</button>
        <button type="button" className="btn btn-ghost" onClick={answered}>{t("Not now")}</button>
        <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={answered}><X /></button>
      </div>
    </div>
  );
}

function MoveConfirm({ answer, onClose, onStarted }: { answer: MovePlanResponse; onClose: () => void; onStarted: () => void }) {
  const t = useT();
  const id = useId();
  const first = useRef<HTMLButtonElement>(null);
  const surface = useFocusTrap<HTMLDivElement>(true, { initialFocus: first });
  const [current, setCurrent] = useState(answer);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  usePhoneSheetBack(() => { if (pending) return false; onClose(); });

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || nativeModalOver(surface.current)) return;
      event.stopPropagation();
      event.preventDefault();
      if (!pending) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, pending]);

  const plan = current.available ? current.plan : null;
  const shells = plan?.panes.filter((pane) => paneAgent(pane) === null).length ?? 0;
  const agents = [...new Set(plan?.panes.flatMap((pane) => { const agent = paneAgent(pane); return agent === null ? [] : [agentName(agent)]; }) ?? [])];
  const install = current.available ? null : current.install ?? null;

  const move = async (): Promise<void> => {
    setPending(true);
    setError(null);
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
      setPending(false);
      // a plan that changed meanwhile is refused: the next press names the one the server holds now
      void fetchMovePlan().then(setCurrent, () => {});
    }
  };

  return createPortal(
    <div className="modal-scrim" onMouseDown={(event) => { if (event.target === event.currentTarget && !pending) onClose(); }}>
      <div ref={surface} className="modal move-suggestion" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1} data-testid="move-suggestion-confirm">
        <header className="modal-header">
          <h2 className="modal-title" id={`${id}-title`}>{t("Move to herdr-core?")}</h2>
          <button type="button" className="icon-button" aria-label={t("Close")} disabled={pending} onClick={onClose}><X aria-hidden="true" /></button>
        </header>
        <div className="modal-body">
          <h3 className="move-suggestion-heading">{t("Moves")}</h3>
          <ul className="move-suggestion-list">
            <li>{t("Workspaces, tabs and splits")}</li>
            {plan === null ? <li>{t("Every terminal and agent")}</li> : <>
              <li>{t("Terminals: {count}", { count: shells })}</li>
              {agents.length > 0 && <li>{t("Agents, on their own conversations where Ovis finds them: {names}", { names: agents.join(", ") })}</li>}
            </>}
          </ul>
          <h3 className="move-suggestion-heading">{t("Stays behind")}</h3>
          <ul className="move-suggestion-list">
            <li>{t("Scrollback (earlier output)")}</li>
            <li>{t("Programs running in a shell")}</li>
          </ul>
          {plan !== null && !plan.ready && <p className="move-suggestion-note">{t("Some agents or commands are busy: the move waits for them, and Settings → Runtime shows the wait.")}</p>}
          {install !== null && <p className="move-suggestion-note">{t("First installs herdr-core {version} into ~/.local/bin.", { version: install.version })}</p>}
          <p className="move-suggestion-note">{t("herdr stays as it is. To undo, switch back to herdr in Settings → Runtime.")}</p>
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
