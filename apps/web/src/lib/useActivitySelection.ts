import { useEffect, useState } from "react";
import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import type { ActivityPage } from "./activityPreview.ts";
import { docPanels } from "./docPanels.ts";

type Owner = Pick<HerdrPane, "pane_id" | "tab_id" | "terminal_id">;
interface PickedPage { scope: string; panelId: string; owner: Owner }

/** Several controlled pages may share one pane. Focus just the selected document after
 * BrowserPanelSlot places that tab's pages. Never create, close or take control of a page. */
export function useActivitySelection(documentScope: string | null, selected: Owner | null,
  select: (machine: string, pane: string, focusInput: boolean) => void) {
  const [picked, setPicked] = useState<PickedPage | null>(null);
  useEffect(() => {
    if (!picked) return;
    setPicked(null);
    const { owner, panelId } = picked;
    if (!selected || documentScope !== picked.scope || selected.pane_id !== owner.pane_id
      || selected.tab_id !== owner.tab_id || selected.terminal_id !== owner.terminal_id) return;
    const tab = docPanels.of(LOCAL_MACHINE, selected)?.tabs.find(t => t.doc.kind === "web" && t.doc.panelId === panelId);
    if (tab) docPanels.activate(LOCAL_MACHINE, selected, tab.id);
  }, [picked, documentScope, selected]);
  return (pane: string, page?: ActivityPage) => {
    // A dedicated tab always shows the page. On narrow windows a side panel
    // has no room, so follow the agent named by the card there.
    select(LOCAL_MACHINE, page && !documentScope && !page.dedicated ? page.source.pane.pane_id : pane, false);
    setPicked(page && documentScope ? { scope: documentScope, panelId: page.id, owner: page.owner.pane } : null);
  };
}
