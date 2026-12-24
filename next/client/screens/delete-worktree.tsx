import { useState } from "react";
import type { Workspace } from "../../protocol/v1.ts";
import { go } from "../go.ts";
import { change } from "../layout.ts";
import type { PcView } from "../pc.ts";
import { Sure } from "../sure.tsx";
import { HOME } from "../way.ts";
import { words } from "./menu-words.ts";

/** Asks, and deletes the checkout a workspace is on. One with changes in it is refused, and only then can be deleted all the same. Nobody stays at `shown`, a pane that is gone then. */
export function DeleteWorktree({ pc, workspace, shown, onClose }: { pc: PcView; workspace: Workspace; shown: string | undefined; onClose: () => void }) {
  // what somebody was asked about is what goes, whatever becomes of the workspace meanwhile
  const [{ id, name, checkout: folder = "", panes }] = useState(workspace), [sent, setSent] = useState(false), [dirty, setDirty] = useState(false), [failed, setFailed] = useState<string | null>(null), [waits, setWaits] = useState(false);
  const remove = async (): Promise<void> => {
    if (sent) return;
    const at = location.href;
    setSent(true);
    setFailed(null);
    const outcome = await change(pc.address, { do: "delete_worktree", workspace: id, folder, ...dirty && { force: true } });
    if ("pane" in outcome) {
      onClose();
      if (location.href === at && shown !== undefined && panes.includes(shown)) go(`${HOME}/`, true);
      return;
    }
    if ("code" in outcome && outcome.code === "dirty") {
      setDirty(true);
      // the second click of a double one is no answer to what the button says now
      setWaits(true);
      setTimeout(() => setWaits(false), 1_000);
    }
    setFailed("unsure" in outcome ? words.maybeDeleted : outcome.code === "dirty" ? words.hasChanges : outcome.failed);
    setSent(false);
  };
  return <Sure title={words.deleteWhat(name)} text={words.deletes(folder)} said={failed} yes={sent ? words.deleting : dirty ? words.deleteAnyway : words.delete} busy={sent || waits} act={() => void remove()} onClose={onClose} />;
}
