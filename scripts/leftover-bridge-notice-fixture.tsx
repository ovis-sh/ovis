/**
 * The quiet notice that an older Ovis helper is still running on an SSH PC (components/SecurityNotice.tsx), in the
 * notice slot of the pane column as App draws it (components/NoticeSlot.tsx), for
 * scripts/leftover-bridge-notice-regression.ts: with a Mac's stop command, far longer than the notice's one line.
 */
import React from "react";
import { createRoot } from "react-dom/client";
import "../apps/web/src/tailwind.css";
import "../apps/web/src/fonts/fonts.css";
import "../apps/web/src/styles.css";
import { NoticeSlot } from "../apps/web/src/components/NoticeSlot.tsx";
import { SecurityNotice } from "../apps/web/src/components/SecurityNotice.tsx";
import { SettingsProvider } from "../apps/web/src/lib/settings.ts";

declare global {
  interface Window {
    leftoverCommand: string;
  }
}

window.leftoverCommand = `[ "$(born_of=48213; LC_ALL=C TZ=UTC ps -o lstart= -p $born_of 2>/dev/null | sed 's/^ *//;s/ *$//;s/  */ /g')" = 'Mon Dec 15 09:41:07 2026' ] && case "$(ps -o args= -p 48213)" in *ovis-server*remote*) kill 48213;; esac`;

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <SettingsProvider>
      <main className="pane-column flex h-[100dvh] min-h-0 min-w-0 flex-col bg-bg">
        <div className="min-h-0 flex-auto" />
        <NoticeSlot>
          <SecurityNotice machineId="ssh-mac" pc="MacBook Pro" row={{ id: "ssh-mac", leftover_bridge: { command: window.leftoverCommand } }} />
        </NoticeSlot>
      </main>
    </SettingsProvider>
  </React.StrictMode>,
);
