import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { AppActions } from "./actions.ts";
import { setSplitRatio, splitPane, zoomPane } from "./api.ts";
import { evenRatios } from "./evenOut.ts";
import { zoomMode, type ZoomMode } from "./layoutMap.ts";
import { optimisticRoster } from "./optimisticRoster.ts";
import { layoutTopology } from "./paneCanvas.ts";
import type { LayoutOffer } from "./machineContext.tsx";
import { selectionStill, type SelectionMark } from "./selectionMark.ts";
import { paneSplitDirection } from "./splitDirection.ts";

/**
 * herdr's layout calls on the selected pane, for the palette and the split shortcuts
 * (components/TabStrip.tsx has the same for the tab's own menu): the new layout reaches every
 * client as session-changed, so only a refusal is left to report.
 * Both are null without a pane, and each on a PC whose herdr does not
 * answer it (lib/machineContext.tsx AppLayoutContext: herdr-core never zooms, and splits only where
 * Ovis keeps its layout), so the palette does not list it and the shortcut does nothing there.
 */
export function layoutActions({ selectedPaneId, offer, paneSplits, selection, roster, load, selectPane, layoutRefused }: {
  selectedPaneId: string | null;
  offer: Pick<LayoutOffer, "split" | "arrange">;
  /** false for a pane in a tab of its own terminal, which herdr-core does not split (HerdrPane `own_tab`) */
  paneSplits: boolean;
  selection: { readonly current: SelectionMark };
  roster: { readonly current: Pick<SessionSnapshot, "panes" | "layouts" | "herdr_lifetime"> | null };
  load: () => unknown;
  selectPane: (paneId: string) => void;
  layoutRefused: (what: string, err: unknown) => void;
}): Pick<AppActions, "splitPane" | "zoomPane" | "toggleZoom" | "evenOutPanes"> {
  if (selectedPaneId === null) return { splitPane: null, zoomPane: null, toggleZoom: null, evenOutPanes: null };
  let asked: { paneId: string; mode: ZoomMode } | null = null;
  const zoom = (mode: ZoomMode): void => {
    const { machineId, paneId } = selection.current;
    if (paneId === null) return;
    const request = { paneId, mode };
    asked = request;
    void zoomPane(paneId, mode, machineId).then(() => load()).catch((err) => layoutRefused("pane zoom failed", err))
      .finally(() => { if (asked === request) asked = null; });
  };
  return {
    splitPane: !offer.split || !paneSplits ? null : (direction, focus = false) => {
      const asked = selection.current;
      const from = asked.paneId;
      if (from === null) return;
      // the half the selection is in (AppPaneSlots `pane-slot`): another PC's half can show a pane with the same id
      const half = document.querySelector(".pane-slot:not(.is-inactive)") ?? document;
      const side = direction === "auto" ? paneSplitDirection(from, half) : direction;
      const lifetime = roster.current?.herdr_lifetime;
      void splitPane(from, side, focus, asked.machineId)
        .then((pane) => {
          const current = selection.current.machineId === asked.machineId && roster.current?.herdr_lifetime === lifetime;
          if (current && !roster.current?.panes.some((item) => item.pane_id === pane.pane_id)) {
            optimisticRoster.injectSplit(asked.machineId, from, side, pane, lifetime);
          }
          void load();
          // herdr focused the new pane: the app follows, unless another pane or PC was opened
          // while herdr answered (over a slow link, say): what the user went to is theirs to keep
          if (current && focus && selectionStill(asked, selection.current)) selectPane(pane.pane_id);
        })
        .catch((err) => layoutRefused("pane split failed", err));
    },
    zoomPane: !offer.arrange ? null : zoom,
    // the mode the palette's row would name (lib/layoutMap.ts zoomMode), never herdr's toggle
    toggleZoom: !offer.arrange ? null : () => {
      const { paneId } = selection.current;
      const tabId = roster.current?.panes.find((pane) => pane.pane_id === paneId)?.tab_id;
      const layout = roster.current?.layouts.find((entry) => entry.tab_id === tabId);
      const panes = roster.current?.panes.filter((pane) => pane.tab_id === tabId).length ?? 0;
      if (paneId === null || !layout || panes < 2) return;
      zoom(asked?.paneId === paneId ? (asked.mode === "on" ? "off" : "on") : zoomMode(layout, paneId));
    },
    evenOutPanes: !offer.arrange ? null : () => {
      const { machineId, paneId } = selection.current;
      const tabId = roster.current?.panes.find((pane) => pane.pane_id === paneId)?.tab_id;
      const layout = roster.current?.layouts.find((entry) => entry.tab_id === tabId);
      if (!layout) return;
      const changes = evenRatios(layout);
      if (changes.length === 0) return;
      // a ratio is set by its split's path, which names another split once a pane closes or splits in the tab:
      // the writes left stop there rather than resize a split that was not measured
      const shape = layoutTopology(layout);
      void changes.reduce<Promise<boolean>>((going, { path, ratio }) => going.then((still) => {
        const now = roster.current?.layouts.find((entry) => entry.tab_id === layout.tab_id);
        if (!still || !now || layoutTopology(now) !== shape) return false;
        return setSplitRatio(layout.tab_id, path, ratio, machineId).then(() => true);
      }), Promise.resolve(true))
        .then(() => load()).catch((err) => layoutRefused("even out failed", err));
    },
  };
}
