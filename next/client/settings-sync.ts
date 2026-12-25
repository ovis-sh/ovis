import { useSyncExternalStore } from "react";
import { stayOn } from "./alerts.ts";
import { chatSettings, DEFAULT_REPLIES } from "./chat/settings.ts";
import { recall, remember } from "./remember.ts";
import { alertsOff, all, apply, change, chatSize, chosen, fields, fileSize, heard, notifySettings, onSet, paint, said, saved, settings, TOOK, touch, uiSize } from "./settings.ts";
import { smallScreen, terminalSettings } from "./terminal/settings.ts";
import { fetch } from "./way.ts";

export const RENDERER_CHOICES = ["auto", "webgl2", "dom"] as const;
export const RENDERER_KEY = "ovis:renderer";
export const storedRenderer = (raw: string | null): (typeof RENDERER_CHOICES)[number] => {
  let value: unknown = raw;
  try { value = JSON.parse(raw ?? "null"); } catch { /* bare word */ }
  return RENDERER_CHOICES.find((c) => c === value) ?? "auto";
};

/** Settings shared across every browser via /api/preferences (same names as today's Ovis). */
const SHARED = new Set(["theme", "darkTheme", "lightTheme", "language", "showUsage", "showThinking", "showQuickReplies", "quickReplies", "alertInput", "alertDone"]);
const ALERT_KEYS = new Set(["alertInput", "alertDone", "alertFilters"]), FONT_KEYS = new Set(["uiFontFamily", "chatFontFamily", "terminalFontFamily"]);
const SEPARATE: Readonly<Record<string, string>> = {
  uiFontFamily: "ovis:ui-font", fileFontSize: "ovis:file-font-size", pcLoad: "ovis:pc-load", enterSends: "ovis:enter-sends", expandThinking: "ovis:expand-thinking",
  composerArtifacts: "ovis:composer-artifacts", composerAttachLongPaste: "ovis:composer-attach-long-paste", terminalDisplayMode: "ovis:terminal-display-mode",
  terminalSecretField: "ovis:terminal-password-field", terminalScrollbackMb: "ovis:terminal-scrollback-mb", terminalRenderer: RENDERER_KEY, terminalImages: "ovis:terminal-pictures",
  terminalKeyboardOnRequest: "ovis:terminal-keyboard-on-request", terminalFoldKeyBar: "ovis:terminal-fold-key-bar", terminalDoubleTapPaste: "ovis:terminal-double-tap-paste",
  keyBarHaptics: "ovis:key-bar-haptics", terminalAttachButton: "ovis:terminal-attach-button", keyBarCustomStyle: "ovis:key-bar-custom-style",
};
const SETTINGS_LIST = 2;

interface SharedDoc { revision: number; settings: Record<string, unknown> }
interface SaveState { failed: string | null; retrying: boolean; blocked: boolean }
let state: SaveState = { failed: null, retrying: false, blocked: false }, revision: number | undefined, unsent: Record<string, unknown> = {}, lastPc: { address: string; watch: boolean } | undefined;
const watchers = new Set<() => void>(), update = (patch: Partial<SaveState>): void => { state = { ...state, ...patch }; for (const fn of watchers) fn(); };
export const useSaveState = (): SaveState => useSyncExternalStore((fn) => { watchers.add(fn); return () => { watchers.delete(fn); }; }, () => state);

/** Keeps one setting where both clients read it, applies it at once, and tells the PC where it is shared. */
export function write(name: string, value: unknown, pc?: { address: string; watch: boolean }): void {
  if (SHARED.has(name) && (pc ?? lastPc)?.watch) return update({ blocked: true });
  if (name === "alertFilters") {
    for (const [k, v] of Object.entries(fields(value))) if (v === undefined) delete heard[k]; else heard[k] = v;
    remember("ovis:alert-filters", JSON.stringify(heard));
  } else if (name === "terminalFontSize") {
    const num = typeof value === "number" ? value : null;
    remember("ovis:terminal-font-size", JSON.stringify({ value: num, mirrored: num ?? (smallScreen.matches ? 13 : 14) }));
    if (num !== null) change({ terminalFontSize: num });
  } else if (name === "terminalLineHeight") remember("ovis:terminal-line-height", JSON.stringify(value === 1.1 ? { value } : value));
  else if (name in SEPARATE) {
    remember(SEPARATE[name]!, value === null ? null : JSON.stringify(value));
    if (name === "enterSends") change({ enterSends: value ?? true });
    if (name === "terminalImages") remember("ovis:terminal-images", null);
  } else {
    change({ [name]: value });
    if (name === "darkTheme" || name === "lightTheme") {
      const side = name === "darkTheme" ? "dark" : "light", custom = fields(saved("ovis:custom-themes"));
      remember("ovis:themes", JSON.stringify({ ...fields(saved("ovis:themes")), [name]: value }));
      if (side in custom) remember("ovis:custom-themes", JSON.stringify({ ...custom, [side]: null }));
    }
    if (name === "defaultView") try { for (const key of Object.keys(localStorage)) if (key.startsWith("ovis:view:")) localStorage.removeItem(key); } catch { /* denied */ }
  }
  apply();
  if (name === "theme" || name === "darkTheme" || name === "lightTheme") void paint();
  if (FONT_KEYS.has(name) && typeof value === "string" && value.trim()) void import("./pc-fonts.ts").then(({ fontsOfPc }) => fontsOfPc(value)).catch(() => {});
  if (name === "alertSound" && value === true) void import("./sound.ts").then(({ previewSound }) => previewSound()).catch(() => {});
  notifySettings();
  dispatchEvent(new Event(TOOK));
  void sync(name, value, pc);
}
onSet(write);

/** Tells the PC of this page about shared settings, push wishes, and anonymous settings counts. */
export async function sync(name: string, value: unknown, pc?: { address: string; watch: boolean }): Promise<void> {
  if (ALERT_KEYS.has(name)) void stayOn().catch(() => {});
  if (pc) lastPc = pc;
  const target = pc ?? lastPc;
  if (SHARED.has(name)) {
    if (target?.watch) return update({ blocked: true });
    update({ blocked: false });
    unsent = { ...unsent, [name]: value };
    await flush(target?.address ?? "");
  }
  if (!target?.watch) void countAll(target?.address ?? "");
}

export async function retrySave(pc?: { address: string; watch: boolean }): Promise<void> {
  const target = pc ?? lastPc;
  if (target?.watch || Object.keys(unsent).length === 0) return;
  update({ retrying: true });
  await flush(target?.address ?? "");
}

async function flush(base: string): Promise<void> {
  const batch = { ...unsent }, url = `${base}/api/preferences`;
  if (Object.keys(batch).length === 0) return update({ failed: null, retrying: false });
  try {
    if (revision === undefined) { const got = await fetch(url); if (got.ok) revision = (await got.json() as SharedDoc).revision; }
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings: batch, ...(revision === undefined ? {} : { expected_revision: revision }) }) });
      if (res.ok) {
        const doc = await res.json() as SharedDoc;
        revision = doc.revision; said.byPc = doc.settings;
        for (const key of Object.keys(batch)) if (JSON.stringify(unsent[key]) === JSON.stringify(batch[key])) delete unsent[key];
        return update({ failed: null, retrying: false });
      }
      if (res.status === 409 && attempt === 0) {
        const body = await res.json().catch(() => null) as { error?: { code?: string; current?: SharedDoc } } | null;
        if (body?.error?.code === "conflict" && typeof body.error.current?.revision === "number") { revision = body.error.current.revision; continue; }
      }
      if (res.status === 403) return update({ blocked: true, failed: null, retrying: false });
      const err = await res.json().catch(() => null) as { error?: { message?: string } } | null;
      return update({ failed: err?.error?.message ?? `HTTP ${res.status}`, retrying: false });
    }
  } catch (error) { update({ failed: error instanceof Error ? error.message : "network", retrying: false }); }
}

function deviceId(): string | null {
  try {
    const kept = localStorage.getItem("ovis:count-device");
    if (kept && /^[0-9a-f]{32}$/.test(kept)) return kept;
    const made = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("ovis:count-device", made);
    return made;
  } catch { return null; }
}

/** Snapshot of every counted setting managed here that differs from its default, with fixed words only (no personal text). */
export function changedReading(core = false): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  const size = (v: number | null, base: number) => v === null || v === base ? undefined : v < base ? "smaller" : "larger";
  const choice = (on: boolean, base: boolean) => on === base ? undefined : on ? "on" : "off", flag = (on: boolean) => on ? null : undefined;
  const body = all["density"] === "compact" ? 13 : 14, ws = terminalSettings.wheelSpeed, mb = terminalSettings.history / 1_000_000, r = storedRenderer(recall(RENDERER_KEY));
  const entries: readonly (readonly [string, string | null | undefined])[] = [
    ["theme", settings.theme ?? undefined], ["darkTheme", chosen("dark") !== "codex" ? chosen("dark") : undefined], ["lightTheme", chosen("light") !== "codex" ? chosen("light") : undefined],
    ["density", flag(all["density"] === "compact")], ["language", settings.language ?? undefined], ["uiFontSize", size(typeof all["uiFontSize"] === "number" ? uiSize() : null, body)],
    ["uiFontFamily", flag(!!settings.uiFont)], ["chatFontSize", size(chatSize(), uiSize())], ["chatFontFamily", flag(!!settings.chatFont)], ["chatWidth", settings.chatWidth ?? undefined],
    ["fileFontSize", size(fileSize(), chatSize() ?? uiSize())], ["pcLoad", flag(!settings.pcLoad)], ["showUsage", flag(settings.usage)], ["defaultView", settings.opensWith ?? undefined],
    ["showThinking", flag(chatSettings.thinking)], ["expandThinking", flag(chatSettings.thoughtsOpen)], ["keepScreenOn", flag(settings.staysLit)], ["enterSends", choice(chatSettings.enterSends, !touch)],
    ["composerArtifacts", flag(chatSettings.artifacts)], ["suggestionChip", flag(chatSettings.suggests)], ["composerAttachLongPaste", flag(!chatSettings.longPaste)],
    ["showQuickReplies", flag(chatSettings.showsReplies)], ["quickReplies", flag(Array.isArray(all["quickReplies"]) && JSON.stringify(all["quickReplies"]) !== JSON.stringify(DEFAULT_REPLIES))],
    ["wrapCode", flag(settings.wraps)], ["terminalInputMode", flag(terminalSettings.line)], ["terminalDisplayMode", terminalSettings.wide !== (touch ? "wrap" : "fit") ? terminalSettings.wide : undefined],
    ["terminalSecretField", choice(terminalSettings.hiddenField, touch)], ["terminalFontSize", size(terminalSettings.size, smallScreen.matches ? 13 : 14)],
    ["terminalLineHeight", size(terminalSettings.lineHeight, smallScreen.matches ? 1 : 1.1)], ["terminalFontFamily", flag(!!terminalSettings.ownFont)],
    ["terminalWheelSpeed", ws > 1 ? ws <= 3 ? "2_to_3" : ws <= 6 ? "4_to_6" : "7_to_10" : undefined], ["terminalScrollbackMb", mb !== 10 ? `${mb}_mb` : undefined],
    ["terminalRenderer", r !== "auto" ? r : undefined], ["keyBarCustomStyle", flag(saved("ovis:key-bar-custom-style") === "lean")], ["terminalKeyboardOnRequest", flag(terminalSettings.keyboardOnRequest)],
    ["terminalFoldKeyBar", flag(terminalSettings.foldBar)], ["terminalDoubleTapPaste", flag(terminalSettings.tapsPaste)], ["keyBarHaptics", flag(terminalSettings.haptics)],
    ["terminalAttachButton", flag(terminalSettings.attaches)], ["releasePaneAway", flag(terminalSettings.shares)], ["paneClipboard", flag(!terminalSettings.copies)],
    ["terminalImages", choice(terminalSettings.pictures ?? core, core)], ["codexDrag", flag(terminalSettings.codexDrag)], ["alertsOn", flag(alertsOff())], ["alertInput", flag(all["alertInput"] === false)],
    ["alertDone", all["alertDone"] === "off" || all["alertDone"] === "always" ? all["alertDone"] : undefined], ["alertSound", flag(settings.sound)],
  ];
  for (const [name, word] of entries) if (word !== undefined) out[name] = word;
  return out;
}

async function countAll(base: string): Promise<void> {
  try {
    const res = await fetch(`${base}/api/telemetry`);
    if (!res.ok) return;
    const s = await res.json() as { enabled?: boolean; notice_seen?: boolean; settings_list?: number; counts_generation?: number; active?: { runtime?: string } };
    const device = s.enabled && s.notice_seen && s.settings_list === SETTINGS_LIST ? deviceId() : null;
    if (!device) return;
    await fetch(`${base}/api/telemetry`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings_reading: { list: SETTINGS_LIST, device, kind: touch ? "phone" : "computer", opened: false, changed: changedReading(s.active?.runtime === "herdr-core"), generation: s.counts_generation ?? 0 } }),
    });
  } catch { /* telemetry is best-effort */ }
}
