import { createContext, useContext } from "react";

import type { MachineSettings } from "../../../../packages/protocol/machines.ts";
import { useAlertFilters, type AlertFilters } from "../lib/alertFilters.ts";
import { DOC_PANEL_QUERY } from "../lib/panelWidth.ts";
import { useSettings } from "../lib/settings.ts";
import type { Settings } from "../lib/settings-model.ts";
import type { SettingsPageId } from "../lib/settingsPages.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { useTouchPhone } from "./SettingsControls.tsx";
import type { SettingsDialogProps } from "./SettingsDialog.tsx";

/** What the app tells Settings, for the rows that ask: a row of SettingsTable.tsx is drawn with no props of its own. */
export interface SettingsFacts extends Omit<SettingsDialogProps, "open" | "section" | "linkPage" | "linkSection" | "onPage" | "overPreview" | "machines"> {
  machines: NonNullable<SettingsDialogProps["machines"]>;
  /** this device may only watch: it is offered no change to a PC */
  watching: boolean;
  /** the PC's own saved settings of its list of PCs, read while a page that shows them is open */
  pcSettings: MachineSettings | null;
  narrow: boolean;
  /** `from`: the page its link stands on, which Back returns to */
  openPage: (page: SettingsPageId, from: SettingsPageId) => void;
}

/** the page a row stands on: on a computer's General each of its four, in a search the page that was searched */
export const SettingsAt = createContext<SettingsPageId>("appearance");

export const SettingsFactsContext = createContext<SettingsFacts | null>(null);

export function useSettingsFacts(): SettingsFacts {
  const facts = useContext(SettingsFactsContext);
  if (facts === null) throw new Error("Settings' rows are drawn inside Settings");
  return facts;
}

/** Where a row would be shown: what its `when` in SettingsTable.tsx decides by. */
export interface SettingsHere {
  settings: Settings;
  filters: AlertFilters;
  /** any touch screen, and one the size of a phone */
  touch: boolean;
  phone: boolean;
  /** room for a panel beside a pane */
  filePanel: boolean;
  watching: boolean;
  pcs: number;
  /** A PC Ovis reaches runs herdr-core, the one runtime that passes a pane's pictures and history on (herdr's TUI redraws a pane from its own grid, which keeps none). */
  core: boolean;
  /** herdr's own window is herdr TUI's: herdr-core runs with none */
  herdrWindow: boolean;
}

export function useSettingsHere(): SettingsHere {
  const { machines, watching, picturesByDefault = false, herdrRuntime = null } = useSettingsFacts();
  const { settings } = useSettings();
  return {
    settings,
    filters: useAlertFilters(),
    touch: useMediaQuery("(pointer: coarse)"),
    phone: useTouchPhone(),
    filePanel: useMediaQuery(DOC_PANEL_QUERY),
    watching,
    pcs: machines.length,
    core: picturesByDefault || herdrRuntime === "herdr-core" || machines.some((machine) => machine.runtime === "herdr-core"),
    herdrWindow: herdrRuntime !== "herdr-core",
  };
}
