import { useEffect, useState } from "react";
import { Share2 } from "lucide-react";

import { useT } from "../lib/i18n.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { SettingsRow } from "./SettingsControls.tsx";

/** The hc session the desktop app's core runs on (apps/desktop/src/coreSession.ts sessionState), and whether its last switch failed. */
interface SessionState {
  session: string;
  offered: boolean;
  failed: boolean;
}

/** The desktop app's bridge (apps/desktop/src/preload.ts ovisSession); null elsewhere, where there is no row. */
interface SessionBridge {
  state(): Promise<unknown>;
  share(): Promise<unknown>;
}

function sessionBridge(): SessionBridge | null {
  const bridge = typeof window === "undefined" ? undefined : (window as Window & { ovisSession?: Partial<SessionBridge> }).ovisSession;
  return typeof bridge?.state === "function" && typeof bridge.share === "function" ? bridge as SessionBridge : null;
}

function parseState(value: unknown): SessionState | null {
  if (typeof value !== "object" || value === null) return null;
  const { session, offered, failed } = value as Record<string, unknown>;
  return typeof session === "string" && typeof offered === "boolean" ? { session, offered, failed: failed === true } : null;
}

/**
 * Settings → Runtime in the desktop app, for an install on the app's own hc session: the one-way switch to herdr-core's
 * shared session, after a confirm that says what happens to the terminals in the app's own session: hc cannot move a
 * terminal between sessions, so they are closed. The app restarts on the new session and reloads this page.
 */
export function SharedSessionRow() {
  const t = useT();
  const [bridge] = useState(sessionBridge);
  const [state, setState] = useState<SessionState | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    let current = true;
    void bridge?.state().then((read) => { if (current) setState(parseState(read)); }).catch(() => {});
    return () => { current = false; };
  }, [bridge]);
  if (bridge === null || state === null || !state.offered) return null;
  const failed = refused || state.failed;
  const condition = switching ? <span className="settings-condition" role="status">{t("Restarting Ovis on the shared session…")}</span>
    : failed ? <span className="settings-condition" role="status" data-shared-session-failed>{t("Ovis couldn't close the terminals in its own session, so it stayed there. Ovis's log says why.")}</span>
    : undefined;
  return (
    <>
      <SettingsRow icon={Share2} label={t("Shared terminals")}
        description={t("Ovis keeps its terminals in a session of its own. On herdr-core's shared session it also shows the terminals the hc command and the Herdr app open.")}
        condition={condition}>
        <button type="button" className="btn" data-shared-session disabled={switching} onClick={() => setConfirming(true)}>{t("Switch")}</button>
      </SettingsRow>
      {confirming && (
        <ConfirmDialog
          title={t("Switch to the shared session?")}
          body={t("Ovis restarts on herdr-core's shared session. A terminal can't move from one session to another, so Ovis closes the terminals in its own session: programs running in them stop, what they showed is lost, and agents in them are not reopened. Terminals already in the shared session keep running. Ovis stays on the shared session from then on.")}
          confirmLabel={t("Close them and switch")}
          onConfirm={async () => {
            const answer = await bridge.share();
            const switched = typeof answer === "object" && answer !== null && (answer as { switched?: unknown }).switched === true;
            setRefused(!switched);
            setSwitching(switched);
            setConfirming(false);
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </>
  );
}
