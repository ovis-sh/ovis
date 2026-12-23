import { useContext, useEffect, useRef, useState } from "react";
import { CornerDownLeft, Keyboard, Plus } from "lucide-react";

import { DEFAULT_KEY_BAR_LAYOUT, KEY_BAR_LAYOUT_ITEMS, keyBarFloats, keyBarItemId, keyBarItemLabel, keyBarLayoutOf, type KeyBarItem, type KeyBarLayout } from "../lib/keyBar.ts";
import { editKeyBar, keyBarEditRefusal, type KeyBarEdit } from "../lib/keyBarEdit.ts";
import { storedSettings, useSettings } from "../lib/settings.ts";
import type { Settings } from "../lib/settings-model.ts";
import { useT } from "../lib/i18n.ts";
import { CONTROL_ICON, PANEL_ICON } from "./KeyBarPalette.tsx";
import { onlyWalking, SettingsRow } from "./SettingsControls.tsx";
import { SettingsAt, useSettingsFacts } from "./SettingsFacts.tsx";
import { PictureChoice } from "./SettingsPictures.tsx";

/** The keys a layout has now: Attach files only while its setting is on and typing goes straight in, Send not while the input line has its own (PaneTerminal.tsx). */
function shownKeys(items: readonly KeyBarItem[], settings: Settings): readonly KeyBarItem[] {
  const direct = settings.terminalInputMode !== "line";
  return items.filter((item) => item.type !== "control" || (item.control === "attach" ? settings.terminalAttachButton && direct : item.control !== "send" || direct));
}

/** a layout as the phone draws it, by its real keys: Lean one rounded row, the others flat and running off the edge */
function KeyBarStrip({ items, floating }: { items: readonly KeyBarItem[]; floating: boolean }) {
  const last = items.at(-1);
  const trailingSend = last?.type === "control" && last.control === "send";
  const cap = `inline-flex flex-none items-center justify-center h-[2.2em] border text-text font-mono text-xs leading-none [&_svg]:w-[1.1em] [&_svg]:h-[1.1em] ${floating ? "border-transparent rounded-pill bg-hover" : "border-border rounded-xs"}`;
  const send = <span key="send" className="inline-flex flex-none items-center justify-center w-[1.8em] h-[1.8em] rounded-pill bg-primary text-primary-text text-xs [&_svg]:w-[0.95em] [&_svg]:h-[0.95em]"><CornerDownLeft /></span>;
  return (
    <span className="key-bar-strip flex h-11 items-center px-1" data-floating={floating ? "" : undefined}>
      <span className={`flex flex-auto min-w-0 items-center gap-[var(--space-half)] bg-panel ${floating ? "p-[var(--space-half)] border border-border rounded-pill" : "py-1"}`}>
        <span className={`${cap} w-[2.2em]`}><Keyboard /></span>
        <span className="flex flex-auto gap-[var(--space-half)] min-w-0 overflow-hidden [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)]">
          {(trailingSend ? items.slice(0, -1) : items).map((item) => {
            if (item.type === "control" && item.control === "send") return send;
            const Icon = item.type === "panel" ? PANEL_ICON[item.panel] : item.type === "control" ? CONTROL_ICON[item.control] : null;
            return <span className={`${cap} min-w-[2.4em] px-1`} key={keyBarItemId(item)}>{Icon === null ? keyBarItemLabel(item) : <Icon />}</span>;
          })}
        </span>
        {trailingSend && send}
      </span>
    </span>
  );
}

/**
 * Chooses a key bar layout against what storage holds now, preserving own keys from both the active
 * bar and any displaced custom bar into My keys, or refusing with a status line when My keys is full.
 */
export function useKeyBarLayoutChooser(onEdit: () => void): { choose: (layout: KeyBarLayout) => void; note: string | null } {
  const t = useT();
  const { settings, own, update } = useSettings();
  const [note, setNote] = useState<string | null>(null);
  const refused = useRef<{ edit: KeyBarEdit; note: string } | null>(null);

  useEffect(() => {
    const asked = refused.current;
    if (asked === null || keyBarEditRefusal(settings, asked.edit) !== null) return;
    refused.current = null;
    setNote((currentNote) => currentNote === asked.note ? null : currentNote);
  }, [settings.keyBarItems, settings.keyBarCustomItems, settings.keyBarOwnKeys, settings.keyBarRevision]);

  const choose = (layout: KeyBarLayout): void => {
    // from what is stored now: another tab may have saved a custom bar or filled My keys since this one rendered
    const before = storedSettings(own());
    if (layout === "custom" && keyBarLayoutOf(before.keyBarItems) !== "custom" && before.keyBarCustomItems === null) {
      refused.current = null;
      setNote(null);
      onEdit();
      return;
    }
    const edit: KeyBarEdit = { type: "layout", layout };
    const after = editKeyBar(before, edit);
    const refusal = keyBarEditRefusal(before, edit);
    const said = refusal === "my-keys" ? t("My keys is full. Delete one first.") : null;
    refused.current = said === null ? null : { edit, note: said };
    setNote(said);
    if (after === before) return;
    update(() => ({ keyBarItems: after.keyBarItems, keyBarCustomItems: after.keyBarCustomItems, keyBarOwnKeys: after.keyBarOwnKeys }));
  };

  return { choose, note };
}

/** Lean, Basic, or the person's own keys: each by the keys it has. Choosing Custom with no keys of one's own yet opens the editor, but for an arrow that comes past it. */
export function KeyBarRow() {
  const t = useT();
  const { settings } = useSettings();
  const { openPage } = useSettingsFacts();
  const from = useContext(SettingsAt);
  const { choose, note } = useKeyBarLayoutChooser(() => { if (!onlyWalking()) openPage("key-bar", from); });
  const current = keyBarLayoutOf(settings.keyBarItems);
  const own = current === "custom" ? settings.keyBarItems : settings.keyBarCustomItems;
  return (
    <SettingsRow label={t("Key bar")} wide keywords={`${t("Key bar layout")} ${t("The row of terminal keys (Esc, Tab, Ctrl, arrows) shown with a terminal pane on a touch screen or a narrow window. Edit key bar chooses its keys and their order, for this device.")}`}
      description={t("Choose a key bar layout for this device. Lean floats above the keyboard with Quick replies and Paste. Tap Input line next to Esc to edit before sending. Basic fills the screen width. Choose Custom to return to a layout you edited.")}
      condition={note === null ? undefined : <span className="settings-condition" role="status">{note}</span>}
      resetAlso={{ changed: current !== DEFAULT_KEY_BAR_LAYOUT, restore: () => choose(DEFAULT_KEY_BAR_LAYOUT) }}>
      <PictureChoice label={t("Key bar")} value={current} onChange={choose} stacked pictures={[
        { value: "lean", name: t("Lean|key bar layout"), picture: <KeyBarStrip items={shownKeys(KEY_BAR_LAYOUT_ITEMS.lean, settings)} floating /> },
        { value: "full", name: t("Basic|key bar layout"), picture: <KeyBarStrip items={shownKeys(KEY_BAR_LAYOUT_ITEMS.full, settings)} floating={false} /> },
        { value: "custom", name: t("Custom|key bar layout"), picture: own === null
          ? <span className="flex h-11 items-center justify-center text-text-dim [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)]"><Plus /></span>
          : <KeyBarStrip items={shownKeys(own, settings)} floating={keyBarFloats(own, settings.keyBarCustomStyle)} /> },
      ]} />
    </SettingsRow>
  );
}
