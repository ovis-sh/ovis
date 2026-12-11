/**
 * The move row while an earlier move's terminals still run on herdr-core (the runtime went back to herdr): no
 * move is offered beside them. Shells with nothing in front end after one confirm; a terminal with a program or
 * agent in front is only listed, for the person to end on herdr-core.
 */
import { useState } from "react";

import type { MovePrevious } from "../../../../packages/protocol/runtime-move.ts";
import { endPreviousMove } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { said } from "../lib/runtimeMove.ts";
import { SettingsRow } from "./SettingsControls.tsx";

export function RuntimeMovePrevious({ previous, onEnded }: { previous: MovePrevious; onEnded: () => void }) {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { shells, running } = previous;
  const left = shells + running.length;
  const end = async (): Promise<void> => {
    setPending(true);
    setError(null);
    try { await endPreviousMove(); setConfirming(false); }
    catch (reason: unknown) { setError(said(reason)); }
    finally { setPending(false); onEnded(); }
  };
  return (
    // the row's whole point, so always in sight: a row's description is read only on a tap here
    <SettingsRow label={t("Move everything to herdr-core")}
      condition={<>
        <p className="runtime-move-previous-lead">{left === 1 ? t("An earlier move left one terminal running on herdr-core. Move again once it is ended, so nothing is copied twice.") : t("An earlier move left {n} terminals running on herdr-core. Move again once they are ended, so nothing is copied twice.", { n: left })}</p>
        {running.length > 0 && <>
          <p className="runtime-move-note">{t("A program runs in these, so Ovis leaves them alone. End them on herdr-core first, for example after switching the view to herdr-core:")}</p>
          <ul className="runtime-move-previous-list">{running.map((entry, index) => <li key={index}>{entry.command} · {entry.cwd}</li>)}</ul>
        </>}
        {confirming && <p className="runtime-move-confirm" role="alert">{shells === 1 ? t("Ends 1 shell on herdr-core that has nothing running in it.") : t("Ends {n} shells on herdr-core that have nothing running in them.", { n: shells })}</p>}
        {error && <p className="runtime-move-error" role="alert">{error}</p>}
      </>}>
      {shells > 0 && (confirming ? <span className="runtime-move-previous-actions">
        <button type="button" className="btn" disabled={pending} onClick={() => setConfirming(false)}>{t("Cancel")}</button>
        <button type="button" className="btn btn-danger" disabled={pending} onClick={() => void end()}>{t("End")}</button>
      </span> : <button type="button" className="btn" disabled={pending} onClick={() => setConfirming(true)}>{shells === 1 ? t("End the idle shell") : t("End {n} idle shells", { n: shells })}</button>)}
    </SettingsRow>
  );
}
