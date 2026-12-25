import { useSyncExternalStore } from "react";
import { NEXT_SHARED_KEYS, type PreferencesConflictBody, type SharedPreferencesDoc } from "../protocol/preferences.ts";
import { stayOn } from "./alerts.ts";
import { DEFAULT_REPLIES } from "./chat/settings.ts";
import { within } from "./outbox.ts";
import { recall, remember } from "./remember.ts";
import { all, apply, change, fields, heard, notifySettings, onSet, paint, pending, refresh, said, saved, TOOK } from "./settings.ts";
import { previewSound } from "./sound.ts";
import { smallScreen } from "./terminal/settings.ts";
import { fetch } from "./way.ts";

export const RENDERER_CHOICES = ["auto", "webgl2", "dom"] as const, RENDERER_KEY = "ovis:renderer";
export const storedRenderer = (raw: string | null): (typeof RENDERER_CHOICES)[number] => {
  let value: unknown = raw;
  try { value = JSON.parse(raw ?? "null"); } catch { /* bare word */ }
  return RENDERER_CHOICES.find((c) => c === value) ?? "auto";
};

const SHARED = new Set<string>(NEXT_SHARED_KEYS), ALERT_KEYS = new Set(["alertInput", "alertDone", "alertFilters"]), FONT_KEYS = new Set(["uiFontFamily", "chatFontFamily", "terminalFontFamily"]);
const SEPARATE: Readonly<Record<string, string>> = {
  uiFontFamily: "ovis:ui-font", fileFontSize: "ovis:file-font-size", pcLoad: "ovis:pc-load", enterSends: "ovis:enter-sends", expandThinking: "ovis:expand-thinking", composerArtifacts: "ovis:composer-artifacts",
  composerAttachLongPaste: "ovis:composer-attach-long-paste", terminalDisplayMode: "ovis:terminal-display-mode", terminalSecretField: "ovis:terminal-password-field", terminalScrollbackMb: "ovis:terminal-scrollback-mb",
  terminalRenderer: RENDERER_KEY, terminalImages: "ovis:terminal-pictures", terminalKeyboardOnRequest: "ovis:terminal-keyboard-on-request", terminalFoldKeyBar: "ovis:terminal-fold-key-bar",
  terminalDoubleTapPaste: "ovis:terminal-double-tap-paste", keyBarHaptics: "ovis:key-bar-haptics", terminalAttachButton: "ovis:terminal-attach-button", keyBarCustomStyle: "ovis:key-bar-custom-style",
};
const SEND_AFTER_MS = 600, REQ_MS = 10_000, MAX_CONFLICTS = 3;

interface SaveState { failed: string | null; retrying: boolean; blocked: boolean }
interface Undo { had: boolean; value: unknown; themes?: string | null; custom?: string | null }
let state: SaveState = { failed: null, retrying: false, blocked: false }, revision: number | undefined, serverCustom: Record<string, unknown> | null | undefined;
let listBase: readonly string[] | undefined, unsent: Record<string, unknown> = {}, clearedCustom = new Set<"dark" | "light">();
let rollback = new Map<string, Undo>(), timer: ReturnType<typeof setTimeout> | undefined, flushing = false, alertsDirty = false, alertSeq = 0;
let lastPc: { address: string; watch: boolean } | undefined, wasWatch: boolean | undefined, wasConn: string | undefined;
const watchers = new Set<() => void>(), update = (patch: Partial<SaveState>): void => { state = { ...state, ...patch }; for (const fn of watchers) fn(); };
export const useSaveState = (): SaveState => useSyncExternalStore((fn) => { watchers.add(fn); return () => { watchers.delete(fn); }; }, () => state);
export const saveStateNow = (): SaveState => state;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v), stringList = (v: unknown): string[] | null => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
const needsRevision = (batch: Record<string, unknown>): boolean => "customThemes" in batch || Object.values(batch).some(Array.isArray);

/** 3-way list merge matching today's preferencesList.ts so a 409 retry keeps both devices' quick-reply edits. */
function rebaseList(base: readonly string[], local: readonly string[], remote: readonly string[]): string[] {
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (same(base, remote)) return [...local];
  const tag = (list: readonly string[]) => { const c = new Map<string, number>(); return new Map(list.map((v) => { const n = c.get(v) ?? 0; c.set(v, n + 1); return [JSON.stringify([v, n]), v] as const; })); };
  const before = tag(base), mine = tag(local), theirs = tag(remote);
  const kept = [...theirs].filter(([k]) => mine.has(k) || !before.has(k)), added = [...mine].filter(([k]) => !before.has(k) && !theirs.has(k));
  const orig = [...before.keys()].filter((k) => mine.has(k) && theirs.has(k)), loc = [...mine.keys()].filter((k) => before.has(k) && theirs.has(k));
  return (same(orig, loc) ? [...kept, ...added] : [...mine].filter(([k]) => theirs.has(k) || !before.has(k)).concat(kept.filter(([k]) => !mine.has(k)))).map(([, v]) => v);
}

function undoShared(keys: Iterable<string>): void {
  const kept = fields(saved("ovis:settings")); let themes: string | null | undefined, custom: string | null | undefined;
  for (const key of keys) {
    const prev = rollback.get(key);
    if (!prev) continue;
    if (prev.had) kept[key] = prev.value; else delete kept[key];
    if ("themes" in prev) themes = prev.themes; if ("custom" in prev) custom = prev.custom;
  }
  remember("ovis:settings", JSON.stringify(kept)); if (themes !== undefined) remember("ovis:themes", themes); if (custom !== undefined) remember("ovis:custom-themes", custom);
  refresh(false); apply(); void paint(); notifySettings(); dispatchEvent(new Event(TOOK));
}
export function loadPreferences(pc: { address: string; watch: boolean }): void {
  lastPc = pc;
  if (revision === undefined) void fetch(`${pc.address}/api/preferences`, { signal: within(REQ_MS) }).then(async (res) => {
    if (!res.ok) return;
    const doc = await res.json() as SharedPreferencesDoc;
    revision ??= doc.revision; if (serverCustom === undefined) serverCustom = isRecord(doc.settings.customThemes) ? doc.settings.customThemes : null;
  }, () => {});
}
export function syncPc(pc: { address: string; watch: boolean; connection: string }): void {
  const switched = lastPc !== undefined && pc.address !== lastPc.address, reconnected = wasConn !== undefined && wasConn !== "live" && pc.connection === "live", watchChanged = wasWatch !== undefined && pc.watch !== wasWatch;
  lastPc = pc; wasWatch = pc.watch; wasConn = pc.connection;
  if (!pc.watch && state.blocked && (watchChanged || reconnected || switched)) update({ blocked: false });
  if (reconnected && state.failed && !state.retrying) void retrySave(pc);
  if (pc.connection === "live" && revision === undefined) loadPreferences(pc);
}

/** Keeps one setting where both clients read it, applies it at once, and schedules a debounced PC save where shared. */
export function write(name: string, value: unknown, pc?: { address: string; watch: boolean }): void {
  if (pc) lastPc = pc;
  const target = pc ?? lastPc;
  if (SHARED.has(name) && (target?.watch || state.blocked)) return update({ blocked: true });
  if (SHARED.has(name)) {
    if (!rollback.has(name)) rollback.set(name, { had: name in all, value: all[name], ...(name === "darkTheme" || name === "lightTheme" ? { themes: recall("ovis:themes"), custom: recall("ovis:custom-themes") } : {}) });
    if (name === "quickReplies" && !pending.has("quickReplies")) listBase = stringList(all["quickReplies"]) ?? stringList(said.byPc["quickReplies"]) ?? [...DEFAULT_REPLIES];
  }
  if (name === "alertFilters") {
    refresh();
    for (const [k, v] of Object.entries(fields(value))) if (v === undefined) delete heard[k]; else heard[k] = v;
    remember("ovis:alert-filters", JSON.stringify(heard));
  } else if (name === "terminalFontSize") {
    const num = typeof value === "number" ? value : null;
    remember("ovis:terminal-font-size", JSON.stringify({ value: num, mirrored: num ?? (smallScreen.matches ? 13 : 14) })); if (num !== null) change({ terminalFontSize: num });
  } else if (name === "terminalLineHeight") remember("ovis:terminal-line-height", JSON.stringify(value === 1.1 ? { value } : value));
  else if (name in SEPARATE) {
    remember(SEPARATE[name]!, value === null ? null : JSON.stringify(value));
    if (name === "enterSends") change({ enterSends: value ?? true }); if (name === "terminalImages") remember("ovis:terminal-images", null);
  } else {
    change(name === "releasePaneAway" && value === false ? { releasePaneAway: false, followHerdrFocus: false } : { [name]: value });
    if (name === "darkTheme" || name === "lightTheme") {
      const side = name === "darkTheme" ? "dark" : "light", custom = fields(saved("ovis:custom-themes"));
      remember("ovis:themes", JSON.stringify({ ...fields(saved("ovis:themes")), [name]: value }));
      if (custom[side] || fields(said.byPc["customThemes"])[side] || serverCustom?.[side]) {
        if (side in custom) remember("ovis:custom-themes", JSON.stringify({ ...custom, [side]: null }));
        clearedCustom.add(side); pending.add("customThemes");
      }
    }
    if (name === "defaultView") try { for (const key of Object.keys(localStorage)) if (key.startsWith("ovis:view:")) localStorage.removeItem(key); } catch { /* denied */ }
  }
  apply(); if (name === "theme" || name === "darkTheme" || name === "lightTheme") void paint();
  if (FONT_KEYS.has(name) && typeof value === "string" && value.trim()) void import("./pc-fonts.ts").then(({ fontsOfPc }) => fontsOfPc(value)).catch(() => {});
  if (name === "alertSound" && value === true) previewSound();
  if (SHARED.has(name)) { unsent = { ...unsent, [name]: value }; pending.add(name); clearTimeout(timer); timer = setTimeout(() => void drain(target?.address ?? ""), SEND_AFTER_MS); }
  notifySettings(); dispatchEvent(new Event(TOOK)); if (ALERT_KEYS.has(name)) { alertsDirty = true; void syncAlerts(); }
}
onSet(write, syncPc);
addEventListener("pagehide", () => {
  if (Object.keys(unsent).length === 0 && clearedCustom.size === 0) return;
  clearTimeout(timer);
  const batch: Record<string, unknown> = { ...unsent }, sides = [...clearedCustom];
  if (sides.length > 0 && serverCustom) batch["customThemes"] = { ...serverCustom, ...Object.fromEntries(sides.map((s) => [s, null])) };
  if (Object.keys(batch).length > 0) void fetch(`${lastPc?.address ?? ""}/api/preferences`, { method: "PUT", headers: { "content-type": "application/json" }, keepalive: true, body: JSON.stringify({ settings: batch, ...(needsRevision(batch) && revision !== undefined ? { expected_revision: revision } : {}) }) }).catch(() => {});
});
async function syncAlerts(): Promise<void> {
  const mine = ++alertSeq;
  try { await stayOn(); if (mine === alertSeq) { alertsDirty = false; if (Object.keys(unsent).length === 0 && clearedCustom.size === 0) update({ failed: null, retrying: false }); } }
  catch (error) { alertsDirty = true; update({ failed: error instanceof Error ? error.message : "alerts", retrying: false }); }
}
export async function retrySave(pc?: { address: string; watch: boolean }): Promise<void> {
  if (pc) lastPc = pc;
  const target = pc ?? lastPc; clearTimeout(timer);
  if (!alertsDirty && (target?.watch || state.blocked || (Object.keys(unsent).length === 0 && clearedCustom.size === 0))) return;
  update({ retrying: true }); if (alertsDirty) await syncAlerts();
  if (!target?.watch && !state.blocked && (Object.keys(unsent).length > 0 || clearedCustom.size > 0)) await drain(target?.address ?? "");
}

async function drain(base: string): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    const url = `${base}/api/preferences`;
    while (Object.keys(unsent).length > 0 || clearedCustom.size > 0) {
      if (revision === undefined || (clearedCustom.size > 0 && serverCustom === undefined)) {
        const got = await fetch(url, { signal: within(REQ_MS) });
        if (got.ok) { const doc = await got.json() as SharedPreferencesDoc; revision = doc.revision; serverCustom = isRecord(doc.settings.customThemes) ? doc.settings.customThemes : null; }
      }
      const batch: Record<string, unknown> = { ...unsent }, sides = [...clearedCustom];
      if (sides.length > 0 && serverCustom) batch["customThemes"] = { ...serverCustom, ...Object.fromEntries(sides.map((s) => [s, null])) };
      if (Object.keys(batch).length === 0) { clearedCustom.clear(); pending.delete("customThemes"); break; }
      let savedDoc = false;
      for (let attempt = 0; attempt < MAX_CONFLICTS; attempt++) {
        const res = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, signal: within(REQ_MS), body: JSON.stringify({ settings: batch, ...(needsRevision(batch) && revision !== undefined ? { expected_revision: revision } : {}) }) });
        if (res.ok) {
          const doc = await res.json() as SharedPreferencesDoc;
          revision = doc.revision; if (isRecord(doc.settings.customThemes)) serverCustom = doc.settings.customThemes;
          said.byPc = { ...said.byPc, ...doc.settings };
          for (const key of Object.keys(batch)) {
            if (key === "customThemes") { for (const s of sides) clearedCustom.delete(s); if (clearedCustom.size === 0) pending.delete("customThemes"); }
            else if (JSON.stringify(unsent[key]) === JSON.stringify(batch[key])) { delete unsent[key]; pending.delete(key); rollback.delete(key); }
          }
          // what was typed while this was on its way starts from what the PC has now
          if (!("quickReplies" in unsent)) listBase = undefined; else if ("quickReplies" in batch) listBase = stringList(doc.settings.quickReplies) ?? listBase;
          if (Object.keys(unsent).length === 0 && clearedCustom.size === 0 && !alertsDirty) update({ failed: null, retrying: false, blocked: false });
          savedDoc = true; break;
        }
        if (res.status === 409 && attempt + 1 < MAX_CONFLICTS) {
          const body = await res.json().catch(() => null) as Partial<PreferencesConflictBody> | null;
          if (body?.error?.code === "revision_conflict" && typeof body.current?.revision === "number") {
            revision = body.current.revision; if (isRecord(body.current.settings?.customThemes)) serverCustom = body.current.settings.customThemes;
            const remote = stringList(body.current.settings?.quickReplies);
            if (Array.isArray(batch["quickReplies"]) && remote) {
              const merged = rebaseList(listBase ?? remote, stringList(unsent["quickReplies"]) ?? (batch["quickReplies"] as string[]), remote);
              listBase = remote; unsent["quickReplies"] = batch["quickReplies"] = merged; change({ quickReplies: merged }); notifySettings(); dispatchEvent(new Event(TOOK));
            }
            if (sides.length > 0 && serverCustom) batch["customThemes"] = { ...serverCustom, ...Object.fromEntries(sides.map((s) => [s, null])) };
            continue;
          }
        }
        if (res.status === 403) { undoShared(new Set([...Object.keys(batch), ...Object.keys(unsent)])); unsent = {}; clearedCustom.clear(); pending.clear(); rollback.clear(); listBase = undefined; update({ blocked: true, failed: null, retrying: false }); return; }
        const err = await res.json().catch(() => null) as { error?: { message?: string } } | null;
        update({ failed: err?.error?.message ?? `HTTP ${res.status}`, retrying: false }); return;
      }
      if (!savedDoc) { update({ failed: "revision_conflict", retrying: false }); return; }
    }
  } catch (error) { update({ failed: error instanceof Error ? error.message : "network", retrying: false }); }
  finally { flushing = false; }
}

/** Resets module sync state between isolated unit tests. */
export function resetSyncForTest(): void {
  clearTimeout(timer); timer = undefined; flushing = false; alertsDirty = false; alertSeq = 0; revision = undefined; serverCustom = undefined; listBase = undefined;
  lastPc = undefined; wasWatch = undefined; wasConn = undefined; unsent = {}; clearedCustom.clear(); pending.clear(); rollback.clear(); state = { failed: null, retrying: false, blocked: false };
}
