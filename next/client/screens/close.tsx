import { useState } from "react";
import type { Workspace } from "../../protocol/v1.ts";
import { go } from "../go.ts";
import { change } from "../layout.ts";
import type { PcView } from "../pc.ts";
import { panesOf } from "../pcs.ts";
import { Sure } from "../sure.tsx";
import { HOME } from "../way.ts";
import { t } from "../words.ts";
import { words } from "./menu-words.ts";

/** Asks, and ends all that runs in a workspace, after that in those of its worktrees `under` it. Nobody stays at `shown`, a pane that is gone then. */
export function CloseWorkspace({ pc, workspace, under = [], shown, onClose }: { pc: PcView; workspace: Workspace; under?: readonly Workspace[]; shown: string | undefined; onClose: () => void }) {
  const [sent, setSent] = useState(false), [failed, setFailed] = useState<string | null>(null);
  const all = [...under, workspace], [panes] = useState(() => all.flatMap((one) => one.panes)), ends = all.flatMap((one) => panesOf(pc, one)).length;
  const close = async (): Promise<void> => {
    if (sent) return;
    const from = location.href;
    setSent(true);
    setFailed(null);
    // those of the worktrees first: the PC keeps one that would take others with it unasked
    for (const { id } of all) {
      const outcome = await change(pc.address, { do: "close_workspace", workspace: id });
      if ("pane" in outcome) continue;
      setFailed("failed" in outcome ? outcome.failed : t.maybeClosed);
      return setSent(false);
    }
    onClose();
    // whoever did not wait for it is elsewhere
    if (location.href === from && shown !== undefined && panes.includes(shown)) go(`${HOME}/`, true);
  };
  return <Sure title={t.closeWhat(workspace.name)} text={[failed, under.length > 0 && words.withWorktrees(under.length), t.closesAll(ends)].filter(Boolean).join(" ")} yes={sent ? t.closing : t.close} busy={sent} act={() => void close()} onClose={onClose} />;
}
