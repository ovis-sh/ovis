import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

import { useT, type Translate } from "../lib/i18n.ts";
import { useSettings } from "../lib/settings.ts";
import type { Settings } from "../lib/settings-model.ts";
import { settingsPage, type SettingsPageId } from "../lib/settingsPages.ts";
import { matchesSettingsQuery } from "../lib/settingsSearch.ts";
import { Segmented, SettingsQuery, SettingsRow, SettingsRowName, Toggle, type SegmentedOption } from "./SettingsControls.tsx";
import { SettingsAt, useSettingsFacts, useSettingsHere, type SettingsHere } from "./SettingsFacts.tsx";

/** One line of SettingsTable.tsx: a setting, or the few that make one choice. */
export interface SettingsEntry {
  /** its name in a link: `?settings=<page>&section=<id>` */
  id: string;
  name: (t: Translate) => string;
  /** the settings it keeps, for "3 changed" on More settings */
  keys: readonly (keyof Settings)[];
  /** what it keeps outside them is not as it came */
  changed?: (here: SettingsHere) => boolean;
  /** where it can do something; everywhere without it */
  when?: ((here: SettingsHere) => boolean) | undefined;
  /** drawn only on the few PCs that still have it, which its row alone knows: nothing promises it ahead */
  rare?: boolean;
  Row: ComponentType;
}

/** a setting's name, what it does (read out, found by search, and shown when its name is tapped or rested on), and other words it is looked for by */
type Words = (t: Translate) => readonly [name: string, help?: string, others?: string];
type When = (here: SettingsHere) => boolean;
type KeysOf<T> = { [K in keyof Settings]: Settings[K] extends T ? K : never }[keyof Settings];

/** a setting that is on or off */
export function toggle(key: KeysOf<boolean>, words: Words, when?: When): SettingsEntry {
  return {
    id: key, keys: [key], name: (t) => words(t)[0], when,
    Row: function ToggleRow() {
      const { settings, update } = useSettings();
      const [label, help, others] = words(useT());
      return (
        <SettingsRow label={label} description={help} keywords={others} reset={[key]}>
          <Toggle label={label} checked={settings[key]} onChange={(on) => update({ [key]: on } as Partial<Settings>)} />
        </SettingsRow>
      );
    },
  };
}

/** a setting that is one of a few words */
export function choice<K extends KeysOf<string>>(key: K, words: Words, options: (t: Translate) => readonly SegmentedOption<Settings[K]>[], when?: When): SettingsEntry {
  return {
    id: key, keys: [key], name: (t) => words(t)[0], when,
    Row: function ChoiceRow() {
      const { settings, update } = useSettings();
      const t = useT();
      const [label, help, others] = words(t);
      return (
        <SettingsRow label={label} description={help} keywords={others} wide reset={[key]}>
          <Segmented label={label} value={settings[key]} onChange={(value) => update({ [key]: value } as Partial<Settings>)} options={options(t)} />
        </SettingsRow>
      );
    },
  };
}

/** The pages a search does not draw, since each is one long list: their link is found instead, by the words given to it. */
export const LIST_PAGES: ReadonlySet<SettingsPageId> = new Set(["colors", "font-interface", "font-terminal", "font-chat", "key-bar"]);

/** a line that opens another page, with what is chosen there */
export function opens(page: SettingsPageId, { name = settingsPage(page)!.label, state, others, when }: { name?: (t: Translate) => string; state?: (here: SettingsHere, t: Translate) => string; others?: (t: Translate) => string; when?: When } = {}): SettingsEntry {
  return {
    id: page, keys: [], name, when,
    Row: function OpensRow() {
      const t = useT();
      const here = useSettingsHere();
      const searching = useContext(SettingsQuery).length > 0;
      if (searching && !LIST_PAGES.has(page)) return null;
      return <SettingsLink page={page} label={name(t)} value={state?.(here, t)} keywords={others?.(t)} />;
    },
  };
}

/** Icons stand before a row where rows are looked through by their look: the first screen and the list of More settings. */
export const SettingsIcons = createContext(false);

/** the look of a row that is one button */
export const ROW_BUTTON = "settings-row settings-opens w-full bg-transparent text-start text-text cursor-pointer [font:inherit] first:rounded-t-lg last:rounded-b-lg hover-fine:hover:bg-hover active:bg-hover focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] [&>svg]:w-[var(--icon-size-md)] [&>svg]:h-[var(--icon-size-md)] [&>svg]:text-text-dim";

/** a whole row as one button: its name, what is chosen behind it, and the arrow that says there is more */
export function SettingsLink({ page, label, value, keywords, note }: { page: SettingsPageId; label: string; value?: ReactNode; keywords?: string | undefined; note?: ReactNode }) {
  const { openPage } = useSettingsFacts();
  const from = useContext(SettingsAt);
  const words = useContext(SettingsQuery);
  const name = useContext(SettingsRowName);
  const Icon = useContext(SettingsIcons) ? settingsPage(page)!.icon : null;
  if (words.length > 0 && !matchesSettingsQuery(words, label, keywords)) return null;
  return (
    <button
      type="button"
      className={ROW_BUTTON}
      data-setting={name}
      data-opens={page}
      onClick={() => openPage(page, from)}
    >
      {Icon !== null && <Icon className="settings-opens-icon" aria-hidden="true" />}
      <span className="settings-row-text">
        <span className="settings-label">{label}</span>
        {note !== undefined && <span className="settings-opens-note block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-text-dim text-xs">{note}</span>}
      </span>
      {value !== undefined && value !== "" && <span className="settings-value min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-text-dim text-sm">{value}</span>}
      <ChevronRight className="settings-opens-chevron" aria-hidden="true" />
    </button>
  );
}
