import { useEffect, useRef, useState } from "react";

import { SHORTCUTS, bindingDisplayKeys, fixedShortcut, formatKeys, isMacPlatform, setShortcutRecording, shortcutDisplayKeys, shortcutKeys, shortcutConflict, type ShortcutId } from "../lib/shortcuts.ts";
import { MENU_SHORTCUT_KEYS, recordShortcut } from "../lib/shortcutRecorder.ts";
import { exactChordRisk, isReservedShortcutKey, parseExactChord } from "../lib/shortcutBindings.ts";
import { compileHerdrKeys } from "../lib/herdrKeys.ts";
import { herdrKeys, loadHerdrUi } from "../lib/herdrUi.ts";
import { HERDR_PREFIX_ACTIONS, type HerdrKeys, type HerdrPrefixAction } from "../../../../packages/protocol/herdr-keys.ts";
import { useSettings } from "../lib/settings.ts";
import { useT } from "../lib/i18n.ts";
import { SettingsGroup, SettingsRow, SettingsRowName, SettingsSelect, Toggle } from "./SettingsControls.tsx";
import { UiKbd } from "./ui/Kbd.tsx";

const ARROWS: Readonly<Record<string, string>> = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→" };

function keysText(keys: readonly string[]): string {
  const mac = isMacPlatform();
  return formatKeys(keys).map((key) => mac && key === "Shift" ? "⇧" : ARROWS[key] ?? (key.length === 1 ? key.toUpperCase() : key)).join(mac ? "" : "+");
}

/** the line of a shortcut's list that takes the keys pressed next */
const RECORD = "record";

/** An arrow with nothing held is no shortcut: it walks the list on, past the line that takes keys as past any other. */
const walksTheList = (event: KeyboardEvent): boolean =>
  (event.key === "ArrowDown" || event.key === "ArrowUp") && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;

export function ShortcutsPage() {
  const { settings, update } = useSettings();
  const t = useT();
  const platformIsMac = isMacPlatform();
  const [recording, setRecording] = useState<{ id: ShortcutId; problem: string | null } | null>(null);
  const [pending, setPending] = useState<{ id: ShortcutId; value: string; risk: "terminal" | "browser" } | null>(null);
  const lists = useRef(new Map<ShortcutId, HTMLSelectElement>());
  const settlePending = (id: ShortcutId): void => {
    setPending(null);
    lists.current.get(id)?.focus();
  };
  const recordingId = recording?.id ?? null;
  const riskText = (risk: "terminal" | "browser", keys: string): string => risk === "terminal"
    ? t("{keys} is a terminal key: shells, editors and agents use it. Once saved, it no longer reaches the pane.", { keys })
    : t("Your browser or operating system may intercept {keys}.", { keys });
  useEffect(() => {
    if (recordingId === null) return;
    setShortcutRecording(true);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (walksTheList(event)) return;
      const result = recordShortcut(event, platformIsMac);
      if (result.kind === "ignore") return;
      event.preventDefault();
      event.stopPropagation();
      if (result.kind === "cancel") return setRecording(null);
      if (result.kind === "invalid") {
        const problem = result.reason === "chord"
          ? (platformIsMac ? t("Hold ⌘, Ctrl or ⌥, with or without Shift, and press a key.") : t("Hold Ctrl or Alt, with or without Shift, and press a key."))
          : result.reason === "key" ? t("That key cannot be a shortcut.") : t("Your browser or operating system keeps that shortcut.");
        return setRecording({ id: recordingId, problem });
      }
      const value = result.kind === "key" ? result.key : result.value;
      if (shortcutConflict(recordingId, [value], settings.shortcutOverrides, platformIsMac)) return setRecording({ id: recordingId, problem: t("Already assigned") });
      setRecording(null);
      if (result.kind === "exact" && result.risk !== null && (result.risk !== "terminal" || recordingId !== "quote-chat")) return setPending({ id: recordingId, value, risk: result.risk });
      update({ shortcutOverrides: { ...settings.shortcutOverrides, [recordingId]: value } });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      setShortcutRecording(false);
    };
  }, [recordingId, platformIsMac, settings.shortcutOverrides, update, t]);
  const choose = (id: ShortcutId, value: string): void => {
    setPending(null);
    setRecording(value === RECORD ? { id, problem: null } : null);
    if (value === RECORD) return;
    const next = { ...settings.shortcutOverrides };
    if (value === "default") delete next[id];
    else next[id] = value === "off" ? null : value;
    update({ shortcutOverrides: next });
  };
  // Settings' own search finds a shortcut by its name, so the page keeps no search of its own
  return (
    <>
      <SettingsGroup section="shortcuts">
        {SHORTCUTS.map((shortcut) => {
          const changed = Object.hasOwn(settings.shortcutOverrides, shortcut.id);
          const override = changed ? settings.shortcutOverrides[shortcut.id] : null;
          const displayedKeys = shortcutDisplayKeys(shortcut.id, settings.shortcutOverrides);
          const selectedKey = displayedKeys[displayedKeys.length - 1];
          const exact = override ? parseExactChord(override) : null;
          // a warning only for a key someone chose: an untouched default says nothing
          const risk = override === null ? null : exact ? exactChordRisk(exact, platformIsMac) : selectedKey !== undefined && isReservedShortcutKey(selectedKey, platformIsMac) ? "browser" : null;
          const selectedRisk = risk === "terminal" && shortcut.id === "quote-chat" ? null : risk;
          const listening = recording?.id === shortcut.id ? recording : null;
          const confirming = pending?.id === shortcut.id ? pending : null;
          const defaultKeys = shortcutDisplayKeys(shortcut.id, {});
          const defaultTaken = shortcutConflict(shortcut.id, shortcutKeys(shortcut.id, {}), settings.shortcutOverrides);
          const unbound = defaultKeys.length === 0;
          const fixed = fixedShortcut(shortcut.id);
          const says = listening ? listening.problem ?? t("Press the new shortcut, or Escape to cancel.")
            : confirming ? riskText(confirming.risk, keysText(bindingDisplayKeys(confirming.value)))
              : selectedRisk ? riskText(selectedRisk, keysText(displayedKeys)) : null;
          return (
            <SettingsRowName.Provider key={shortcut.id} value={shortcut.id}><SettingsRow label={t(shortcut.label)} keywords={t("hotkeys key bindings")} held={listening !== null || confirming !== null} onReset={changed && !defaultTaken ? () => choose(shortcut.id, "default") : undefined}
              condition={says !== null && <>
                <span className="settings-condition" role="status">{says}</span>
                {confirming && <span className="settings-actions pt-1">
                  <button type="button" className="btn settings-shortcut-confirm" onClick={() => {
                    settlePending(confirming.id);
                    update({ shortcutOverrides: { ...settings.shortcutOverrides, [confirming.id]: confirming.value } });
                  }}>{t("Save anyway")}</button>
                  <button type="button" className="btn" onClick={() => settlePending(confirming.id)}>{t("Cancel")}</button>
                </span>}
              </>}>
              <SettingsSelect className="settings-shortcut-select" aria-label={t(shortcut.label)} ref={(list) => { if (list) lists.current.set(shortcut.id, list); else lists.current.delete(shortcut.id); }}
                value={listening ? RECORD : confirming?.value ?? override ?? (unbound || displayedKeys.length > 0 ? "default" : "off")} onChange={(event) => choose(shortcut.id, event.target.value)}
                onBlur={() => { if (listening) setRecording(null); }}>
                <option value="default" disabled={defaultTaken}>{unbound ? t("Off") : keysText(defaultKeys)}</option>
                {!unbound && <option value="off">{t("Off")}</option>}
                {/* a chord pressed here that the list below does not offer (exact modifiers, Home, End, punctuation) is listed as itself */}
                {confirming ? <option value={confirming.value}>{keysText(bindingDisplayKeys(confirming.value))}</option>
                  : override && (exact || !MENU_SHORTCUT_KEYS.includes(override)) && <option value={override}>{keysText(displayedKeys)}</option>}
                {!fixed && <option value={RECORD}>{listening ? t("Press keys…") : t("Press your own keys…")}</option>}
                {!fixed && MENU_SHORTCUT_KEYS.map((key) => {
                  const taken = shortcutConflict(shortcut.id, [key], settings.shortcutOverrides);
                  return <option key={key} value={key} disabled={taken}>{keysText(["Mod", "Shift", key])}{taken ? " — " + t("Already assigned") : ""}</option>;
                })}
              </SettingsSelect>
            </SettingsRow></SettingsRowName.Provider>
          );
        })}
      </SettingsGroup>
      <div className="settings-actions">
        <button type="button" className="btn" onClick={() => {
          setPending(null);
          setRecording(null);
          update({ shortcutOverrides: {} });
        }}>{t("Reset shortcuts")}</button>
      </div>
      <HerdrPrefixKeys />
    </>
  );
}

const HERDR_ACTION_LABELS: Readonly<Record<HerdrPrefixAction, string>> = {
  help: "Command palette",
  settings: "Settings",
  workspace_picker: "Command palette",
  goto: "Command palette",
  new_workspace: "New workspace",
  previous_workspace: "Previous workspace",
  next_workspace: "Next workspace",
  new_tab: "New terminal",
  rename_tab: "Rename tab",
  previous_tab: "Previous tab",
  next_tab: "Next tab",
  switch_tab: "Go to tab 1-9",
  split_vertical: "Split pane right",
  split_horizontal: "Split pane down",
  zoom: "Zoom or unzoom pane",
  toggle_sidebar: "Toggle sidebar",
};

function HerdrPrefixKeys() {
  const { settings, update } = useSettings();
  const t = useT();
  const on = settings.herdrPrefixKeys;
  const [keys, setKeys] = useState<{ read: HerdrKeys | null } | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void loadHerdrUi().then(() => { if (live) setKeys({ read: herdrKeys() }); });
    return () => { live = false; };
  }, [on]);
  const read = keys?.read ?? null;
  const map = read ? compileHerdrKeys(read) : null;
  const bound = read === null || map === null ? [] : HERDR_PREFIX_ACTIONS.filter((action) => read.bindings[action].length > 0);
  const rows = [...new Set(bound.map((action) => HERDR_ACTION_LABELS[action]))]
    .map((label) => ({ label, keys: bound.filter((action) => HERDR_ACTION_LABELS[action] === label).flatMap((action) => read?.bindings[action] ?? []) }));
  const status = !on || keys === null ? null
    : read === null ? t("This PC's server does not report herdr's keys yet.")
    : map === null ? t("herdr's prefix in its config.toml cannot be used here, so no key is taken.")
    : null;
  return (
    <SettingsGroup title={t("herdr prefix keys")} section="herdr-keys">
      <SettingsRow label={t("Use herdr's prefix keys")} description={t("herdr's prefix, then a key that herdr's config.toml on this PC binds, runs that action here; the actions are listed below. The prefix then no longer reaches the pane (press it twice to send it), while fields, dialogs and IME input keep their keys.")}>
        <Toggle label={t("Use herdr's prefix keys")} checked={on} onChange={(herdrPrefixKeys) => update({ herdrPrefixKeys })} />
      </SettingsRow>
      {status !== null && <p className="settings-item settings-description" role="status">{status}</p>}
      {on && read !== null && map !== null && <>
        <SettingsRow label={t("Prefix")}>
          <span className="settings-keys inline-flex gap-1">{read.prefixes.map((prefix) => <UiKbd className="kbd" key={prefix}>{prefix}</UiKbd>)}</span>
        </SettingsRow>
        {rows.map((row) => (
          <SettingsRow key={row.label} label={t(row.label)}>
            <span className="settings-keys inline-flex gap-1">{row.keys.map((key) => <UiKbd className="kbd" key={key}>{key}</UiKbd>)}</span>
          </SettingsRow>
        ))}
      </>}
    </SettingsGroup>
  );
}