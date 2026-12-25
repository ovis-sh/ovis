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

const SHARED = new Set<string>(NEXT_SHARED_KEYS), MAP_KEYS = new Set(["agentPermissions", "agentModels"]);
const ALERT_KEYS = new Set(["alertInput", "alertDone", "alertFilters"]), FONT_KEYS = new Set(["uiFontFamily", "chatFontFamily", "terminalFontFamily"]);
const USAGE_SEPARATE: Readonly<Record<string, string>> = { usageSort: "ovis:usage-sort", usageSource: "ovis:usage-source" };
const USAGE_CHOICE_FIELD: Readonly<Record<string, "count" | "sort" | "source">> = { usageCount: "count", usageSort: "sort", usageSource: "source" };
const SEPARATE: Readonly<Record<string, string>> = {
  uiFontFamily: "ovis:ui-font", fileFontSize: "ovis:file-font-size", pcLoad: "ovis:pc-load", enterSends: "ovis:enter-sends", expandThinking: "ovis:expand-thinking", composerArtifacts: "ovis:composer-artifacts",
  composerAttachLongPaste: "ovis:composer-attach-long-paste", terminalDisplayMode: "ovis:terminal-display-mode", terminalSecretField: "ovis:terminal-password-field", terminalScrollbackMb: "ovis:terminal-scrollback-mb",
  terminalRenderer: RENDERER_KEY, terminalImages: "ovis:terminal-pictures", terminalKeyboardOnRequest: "ovis:terminal-keyboard-on-request", terminalFoldKeyBar: "ovis:terminal-fold-key-bar",
  terminalDoubleTapPaste: "ovis:terminal-double-tap-paste", keyBarHaptics: "ovis:key-bar-haptics", terminalAttachButton: "ovis:terminal-attach-button", keyBarCustomStyle: "ovis:key-bar-custom-style",
};
const SEND_AFTER_MS = 600, REQ_MS = 10_000, MAX_CONFLICTS = 3;

export interface SaveState { failed: string | null; retrying: boolean; blocked: boolean; saving: boolean; loaded: boolean }
interface Undo { had: boolean; value: unknown; hadPc: boolean; pcValue: unknown; themes?: string | null; custom?: string | null; extra?: string | null; nextUsage?: string | null }
let state: SaveState = { failed: null, retrying: false, blocked: false, saving: false, loaded: false }, revision: number | undefined, serverCustom: Record<string, unknown> | null | undefined;
let pcPrefs: Record<string, unknown> = {}, listBase: readonly string[] | undefined, mapBases = new Map<string, Record<string, unknown>>();
let unsent: Record<string, unknown> = {}, retryable: Record<string, unknown> = {}, clearedCustom = new Set<"dark" | "light">(), failedCustom = new Set<"dark" | "light">();
let rollback = new Map<string, Undo>(), timer: ReturnType<typeof setTimeout> | undefined, flushing = false, alertsDirty = false, alertSeq = 0, loadSeq = 0;
let lastPc: { address: string; watch: boolean } | undefined, wasWatch: boolean | undefined, wasConn: string | undefined;
const watchers = new Set<() => void>(), update = (patch: Partial<SaveState>): void => { state = { ...state, ...patch }; for (const fn of watchers) fn(); };
export const useSaveState = (): SaveState => useSyncExternalStore((fn) => { watchers.add(fn); return () => { watchers.delete(fn); }; }, () => state);
export const saveStateNow = (): SaveState => state;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v), stringList = (v: unknown): string[] | null => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
const needsRevision = (batch: Record<string, unknown>): boolean => "customThemes" in batch || Object.values(batch).some(Array.isArray) || Object.keys(batch).some((k) => MAP_KEYS.has(k));

/** Authoritative value of a shared setting: pending local edit, else PC's saved value, else device fallback. Never coerces unknown values. */
export function sharedValue(key: string): unknown {
  if (pending.has(key)) return all[key];
  if (key in pcPrefs) return pcPrefs[key];
  if (key in said.byPc) return said.byPc[key];
  if (key in all) return all[key];
  if (key in USAGE_SEPARATE) return saved(USAGE_SEPARATE[key]!) ?? undefined;
  return undefined;
}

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

/** Per-agent map merge matching today's preferencesSync.ts: two devices editing different agents keep both and preserve unknown keys. */
export function rebaseMap(base: Record<string, unknown>, mine: Record<string, unknown>, theirs: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (JSON.stringify(base[key]) === JSON.stringify(mine[key])) continue;
    if (Object.hasOwn(mine, key)) merged[key] = mine[key]; else delete merged[key];
  }
  return merged;
}

function mirrorUsage(name: string, value: unknown): void {
  if (name in USAGE_SEPARATE) remember(USAGE_SEPARATE[name]!, value === undefined ? null : JSON.stringify(value));
  const field = USAGE_CHOICE_FIELD[name];
  if (!field) return;
  const raw = recall("ovis:next-usage");
  if (!raw) return;
  try {
    const cur = JSON.parse(raw) as Record<string, unknown>;
    if (field in cur) { delete cur[field]; remember("ovis:next-usage", Object.keys(cur).length > 0 ? JSON.stringify(cur) : null); }
  } catch { /* ignore */ }
}

function undoShared(keys: Iterable<string>): void {
  const kept = fields(saved("ovis:settings")); let themes: string | null | undefined, custom: string | null | undefined, nextUsage: string | null | undefined;
  for (const key of keys) {
    const prev = rollback.get(key);
    if (!prev) continue;
    if (prev.had) kept[key] = prev.value; else delete kept[key];
    if (prev.hadPc) pcPrefs[key] = prev.pcValue; else delete pcPrefs[key];
    if ("themes" in prev) themes = prev.themes; if ("custom" in prev) custom = prev.custom;
    if ("extra" in prev && key in USAGE_SEPARATE) remember(USAGE_SEPARATE[key]!, prev.extra ?? null);
    if ("nextUsage" in prev) nextUsage = prev.nextUsage;
  }
  remember("ovis:settings", JSON.stringify(kept));
  if (themes !== undefined) remember("ovis:themes", themes); if (custom !== undefined) remember("ovis:custom-themes", custom);
  if (nextUsage !== undefined) remember("ovis:next-usage", nextUsage);
  refresh(false); apply(); void paint(); notifySettings(); dispatchEvent(new Event(TOOK));
}

function commitShared(batch: Record<string, unknown>, docSettings: Record<string, unknown>): void {
  const toKeep: Record<string, unknown> = {};
  for (const [key, sent] of Object.entries(batch)) {
    if (key === "customThemes") continue;
    const val = key in docSettings ? docSettings[key] : sent;
    toKeep[key] = val;
    if (key === "darkTheme" || key === "lightTheme") remember("ovis:themes", JSON.stringify({ ...fields(saved("ovis:themes")), [key]: val }));
    mirrorUsage(key, val);
  }
  if (Object.keys(toKeep).length > 0) change(toKeep);
  if ("customThemes" in batch && isRecord(docSettings["customThemes"])) {
    const cur = fields(saved("ovis:custom-themes")), srv = docSettings["customThemes"];
    for (const side of ["dark", "light"] as const) if (side in cur && srv[side] === null) cur[side] = null;
    if (Object.keys(cur).length > 0) remember("ovis:custom-themes", JSON.stringify(cur));
  }
  apply();
  if ("theme" in toKeep || "darkTheme" in toKeep || "lightTheme" in toKeep) void paint();
  notifySettings(); dispatchEvent(new Event(TOOK));
}

export function loadPreferences(pc: { address: string; watch: boolean }, force = false): void {
  lastPc = pc;
  if (!force && revision !== undefined) return;
  const mine = ++loadSeq, addr = pc.address;
  void fetch(`${addr}/api/preferences`, { signal: within(REQ_MS) }).then(async (res) => {
    if (!res.ok || mine !== loadSeq || lastPc?.address !== addr) return;
    const doc = await res.json() as SharedPreferencesDoc;
    revision = doc.revision;
    if (isRecord(doc.settings.customThemes)) serverCustom = doc.settings.customThemes; else if (serverCustom === undefined) serverCustom = null;
    const next: Record<string, unknown> = { ...doc.settings };
    for (const key of pending) if (key in pcPrefs) next[key] = pcPrefs[key];
    pcPrefs = next;
    update({ loaded: true });
    notifySettings();
  }, () => {});
}
export function syncPc(pc: { address: string; watch: boolean; connection: string }): void {
  const switched = lastPc !== undefined && pc.address !== lastPc.address, reconnected = wasConn !== undefined && wasConn !== "live" && pc.connection === "live", watchChanged = wasWatch !== undefined && pc.watch !== wasWatch;
  lastPc = pc; wasWatch = pc.watch; wasConn = pc.connection;
  if (switched) { revision = undefined; serverCustom = undefined; pcPrefs = {}; update({ loaded: false }); }
  if (!pc.watch && state.blocked && (watchChanged || reconnected || switched)) update({ blocked: false });
  if (reconnected && state.failed && !state.retrying) void retrySave(pc);
  if (pc.connection === "live" && (revision === undefined || reconnected || switched)) loadPreferences(pc, reconnected || switched);
}

/** Keeps one setting where both clients read it, applies it at once, and schedules a debounced PC save where shared. */
export function write(name: string, value: unknown, pc?: { address: string; watch: boolean }): void {
  if (pc) lastPc = pc;
  const target = pc ?? lastPc;
  if (SHARED.has(name) && (target?.watch || state.blocked)) return update({ blocked: true });
  if (SHARED.has(name)) {
    delete retryable[name];
    if (!rollback.has(name)) rollback.set(name, {
      had: name in all, value: all[name], hadPc: name in pcPrefs, pcValue: pcPrefs[name],
      ...(name === "darkTheme" || name === "lightTheme" ? { themes: recall("ovis:themes"), custom: recall("ovis:custom-themes") } : {}),
      ...(name in USAGE_SEPARATE ? { extra: recall(USAGE_SEPARATE[name]!) } : {}),
      ...(name in USAGE_CHOICE_FIELD ? { nextUsage: recall("ovis:next-usage") } : {}),
    });
    if (name === "quickReplies" && !pending.has("quickReplies")) listBase = stringList(sharedValue("quickReplies")) ?? [...DEFAULT_REPLIES];
    if (MAP_KEYS.has(name) && !pending.has(name)) mapBases.set(name, isRecord(sharedValue(name)) ? { ...sharedValue(name) as Record<string, unknown> } : {});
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
    mirrorUsage(name, value);
    if (name === "darkTheme" || name === "lightTheme") {
      const side = name === "darkTheme" ? "dark" : "light", custom = fields(saved("ovis:custom-themes"));
      remember("ovis:themes", JSON.stringify({ ...fields(saved("ovis:themes")), [name]: value }));
      if (custom[side] || fields(said.byPc["customThemes"])[side] || serverCustom?.[side]) {
        if (side in custom) remember("ovis:custom-themes", JSON.stringify({ ...custom, [side]: null }));
        clearedCustom.add(side); failedCustom.delete(side); pending.add("customThemes");
      }
    }
    if (name === "defaultView") try { for (const key of Object.keys(localStorage)) if (key.startsWith("ovis:view:")) localStorage.removeItem(key); } catch { /* denied */ }
  }
  apply(); if (name === "theme" || name === "darkTheme" || name === "lightTheme") void paint();
  if (FONT_KEYS.has(name) && typeof value === "string" && value.trim()) void import("./pc-fonts.ts").then(({ fontsOfPc }) => fontsOfPc(value)).catch(() => {});
  if (name === "alertSound" && value === true) previewSound();
  if (SHARED.has(name)) {
    unsent = { ...unsent, [name]: value }; pending.add(name);
    update({ saving: true });
    clearTimeout(timer); timer = setTimeout(() => void drain(target?.address ?? ""), SEND_AFTER_MS);
  }
  notifySettings(); dispatchEvent(new Event(TOOK)); if (ALERT_KEYS.has(name)) { alertsDirty = true; void syncAlerts(); }
}
onSet(write, syncPc);
addEventListener("storage", (ev) => {
  const key = (ev as StorageEvent).key;
  if (key !== null && key !== "ovis:settings" && key !== "ovis:usage-sort" && key !== "ovis:usage-source") return;
  for (const name of SHARED) if (!pending.has(name) && name in all) pcPrefs[name] = all[name];
  if (lastPc) loadPreferences(lastPc, true);
});
addEventListener(TOOK, () => {
  for (const [k, v] of Object.entries(said.byPc)) if (!pending.has(k)) pcPrefs[k] = v;
});
addEventListener("pagehide", () => {
  if (Object.keys(unsent).length === 0 && clearedCustom.size === 0) return;
  clearTimeout(timer);
  const batch: Record<string, unknown> = { ...unsent }, sides = [...clearedCustom];
  if (sides.length > 0 && serverCustom) batch["customThemes"] = { ...serverCustom, ...Object.fromEntries(sides.map((s) => [s, null])) };
  if (Object.keys(batch).length > 0) void fetch(`${lastPc?.address ?? ""}/api/preferences`, { method: "PUT", headers: { "content-type": "application/json" }, keepalive: true, body: JSON.stringify({ settings: batch, ...(needsRevision(batch) && revision !== undefined ? { expected_revision: revision } : {}) }) }).catch(() => {});
});
async function syncAlerts(): Promise<void> {
  const mine = ++alertSeq;
  try { await stayOn(); if (mine === alertSeq) { alertsDirty = false; if (Object.keys(unsent).length === 0 && Object.keys(retryable).length === 0 && clearedCustom.size === 0 && failedCustom.size === 0) update({ failed: null, retrying: false }); } }
  catch (error) { alertsDirty = true; update({ failed: error instanceof Error ? error.message : "alerts", retrying: false }); }
}
export function discardFailed(): void {
  retryable = {}; failedCustom.clear(); alertsDirty = false;
  for (const key of [...rollback.keys()]) if (!(key in unsent)) rollback.delete(key);
  update({ failed: null, retrying: false });
}
export async function retrySave(pc?: { address: string; watch: boolean }): Promise<void> {
  if (pc) lastPc = pc;
  const target = pc ?? lastPc; clearTimeout(timer);
  const hasFailed = Object.keys(retryable).length > 0 || failedCustom.size > 0;
  if (!alertsDirty && (target?.watch || state.blocked || (!hasFailed && Object.keys(unsent).length === 0 && clearedCustom.size === 0))) return;
  if (hasFailed) {
    for (const [k, v] of Object.entries(retryable)) if (!(k in unsent)) unsent[k] = v;
    for (const s of failedCustom) clearedCustom.add(s);
    retryable = {}; failedCustom.clear();
  }
  update({ retrying: true }); if (alertsDirty) await syncAlerts();
  if (!target?.watch && !state.blocked && (Object.keys(unsent).length > 0 || clearedCustom.size > 0)) await drain(target?.address ?? "");
}

function failBatch(batch: Record<string, unknown>, sides: readonly ("dark" | "light")[], message: string): void {
  const toUndo: string[] = [];
  for (const [k, v] of Object.entries(batch)) {
    if (k === "customThemes") { for (const s of sides) { failedCustom.add(s); clearedCustom.delete(s); } if (clearedCustom.size === 0) pending.delete("customThemes"); continue; }
    if (!(k in unsent) || JSON.stringify(unsent[k]) === JSON.stringify(v)) {
      retryable[k] = v; delete unsent[k]; pending.delete(k); toUndo.push(k);
    }
  }
  if (toUndo.length > 0) undoShared(toUndo);
  update({ failed: message, retrying: false, saving: Object.keys(unsent).length > 0 || clearedCustom.size > 0 });
}

async function drain(base: string): Promise<void> {
  if (flushing) return;
  flushing = true;
  let activeBatch: Record<string, unknown> = {}, activeSides: ("dark" | "light")[] = [];
  try {
    const url = `${base}/api/preferences`;
    while (Object.keys(unsent).length > 0 || clearedCustom.size > 0) {
      activeBatch = { ...unsent }; activeSides = [...clearedCustom];
      if (revision === undefined || (clearedCustom.size > 0 && serverCustom === undefined)) {
        const got = await fetch(url, { signal: within(REQ_MS) });
        if (got.ok) {
          const doc = await got.json() as SharedPreferencesDoc;
          revision = doc.revision; serverCustom = isRecord(doc.settings.customThemes) ? doc.settings.customThemes : null;
          for (const [k, v] of Object.entries(doc.settings)) if (!pending.has(k)) pcPrefs[k] = v;
        }
      }
      const batch: Record<string, unknown> = { ...unsent }, sides = [...clearedCustom];
      if (sides.length > 0 && serverCustom) batch["customThemes"] = { ...serverCustom, ...Object.fromEntries(sides.map((s) => [s, null])) };
      activeBatch = batch; activeSides = sides;
      if (Object.keys(batch).length === 0) { clearedCustom.clear(); pending.delete("customThemes"); break; }
      let savedDoc = false;
      for (let attempt = 0; attempt < MAX_CONFLICTS; attempt++) {
        const res = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, signal: within(REQ_MS), body: JSON.stringify({ settings: batch, ...(needsRevision(batch) && revision !== undefined ? { expected_revision: revision } : {}) }) });
        if (res.ok) {
          const doc = await res.json() as SharedPreferencesDoc;
          revision = doc.revision; if (isRecord(doc.settings.customThemes)) serverCustom = doc.settings.customThemes;
          pcPrefs = { ...pcPrefs, ...doc.settings };
          said.byPc = { ...said.byPc, ...doc.settings };
          for (const key of Object.keys(batch)) {
            if (key === "customThemes") { for (const s of sides) clearedCustom.delete(s); if (clearedCustom.size === 0) pending.delete("customThemes"); }
            else if (JSON.stringify(unsent[key]) === JSON.stringify(batch[key])) { delete unsent[key]; pending.delete(key); rollback.delete(key); }
          }
          if (!("quickReplies" in unsent)) listBase = undefined; else if ("quickReplies" in batch) listBase = stringList(doc.settings.quickReplies) ?? listBase;
          for (const key of MAP_KEYS) {
            if (!(key in unsent)) mapBases.delete(key);
            else if (key in batch && isRecord(doc.settings[key as keyof typeof doc.settings])) mapBases.set(key, { ...doc.settings[key as keyof typeof doc.settings] as Record<string, unknown> });
          }
          commitShared(batch, doc.settings as Record<string, unknown>);
          const more = Object.keys(unsent).length > 0 || clearedCustom.size > 0;
          if (!more && Object.keys(retryable).length === 0 && failedCustom.size === 0 && !alertsDirty) update({ failed: null, retrying: false, blocked: false, saving: false });
          else update({ saving: more, retrying: false });
          savedDoc = true; break;
        }
        if (res.status === 409 && attempt + 1 < MAX_CONFLICTS) {
          const body = await res.json().catch(() => null) as Partial<PreferencesConflictBody> | null;
          if (body?.error?.code === "revision_conflict" && typeof body.current?.revision === "number") {
            revision = body.current.revision; if (isRecord(body.current.settings?.customThemes)) serverCustom = body.current.settings.customThemes;
            if (isRecord(body.current.settings)) for (const [k, v] of Object.entries(body.current.settings)) if (!pending.has(k)) pcPrefs[k] = v;
            const remote = stringList(body.current.settings?.quickReplies);
            if (Array.isArray(batch["quickReplies"]) && remote) {
              const merged = rebaseList(listBase ?? remote, stringList(unsent["quickReplies"]) ?? (batch["quickReplies"] as string[]), remote);
              listBase = remote; unsent["quickReplies"] = batch["quickReplies"] = merged; change({ quickReplies: merged }); notifySettings(); dispatchEvent(new Event(TOOK));
            }
            for (const key of MAP_KEYS) {
              if (!isRecord(batch[key])) continue;
              const remoteMap = isRecord(body.current.settings?.[key as keyof typeof body.current.settings]) ? body.current.settings![key as keyof typeof body.current.settings] as Record<string, unknown> : {};
              const localMap = isRecord(unsent[key]) ? unsent[key] : batch[key];
              const merged = rebaseMap(mapBases.get(key) ?? remoteMap, localMap, remoteMap);
              mapBases.set(key, remoteMap); unsent[key] = batch[key] = merged; change({ [key]: merged }); notifySettings(); dispatchEvent(new Event(TOOK));
            }
            if (sides.length > 0 && serverCustom) batch["customThemes"] = { ...serverCustom, ...Object.fromEntries(sides.map((s) => [s, null])) };
            continue;
          }
        }
        if (res.status === 403) {
          undoShared(new Set([...Object.keys(batch), ...Object.keys(unsent)]));
          unsent = {}; retryable = {}; clearedCustom.clear(); failedCustom.clear(); pending.clear(); rollback.clear(); listBase = undefined; mapBases.clear();
          update({ blocked: true, failed: null, retrying: false, saving: false }); return;
        }
        const err = await res.json().catch(() => null) as { error?: { message?: string } } | null;
        failBatch(batch, sides, err?.error?.message ?? `HTTP ${res.status}`); return;
      }
      if (!savedDoc) { failBatch(batch, sides, "revision_conflict"); return; }
    }
  } catch (error) { failBatch(activeBatch, activeSides, error instanceof Error ? error.message : "network"); }
  finally { flushing = false; }
}

/** Resets module sync state between isolated unit tests. */
export function resetSyncForTest(): void {
  clearTimeout(timer); timer = undefined; flushing = false; alertsDirty = false; alertSeq = 0; loadSeq = 0; revision = undefined; serverCustom = undefined; pcPrefs = {}; listBase = undefined; mapBases.clear();
  lastPc = undefined; wasWatch = undefined; wasConn = undefined; unsent = {}; retryable = {}; clearedCustom.clear(); failedCustom.clear(); pending.clear(); rollback.clear();
  state = { failed: null, retrying: false, blocked: false, saving: false, loaded: false };
}
