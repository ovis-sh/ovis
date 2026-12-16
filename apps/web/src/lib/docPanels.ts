/**
 * The documents a pane shows beside it, inside its tab's layout: files and repository diffs, as the tabs of one
 * panel that stands right of the pane (Settings > Chat > Open files > In a split). The panel is this browser's
 * own, as the pane's lens is: it is kept under the pane's ID behind the herdr fence (lib/paneLifetime.ts), so it
 * comes back after a reload or a reconnect and goes with the herdr that gave the ID out. It holds no terminal
 * and starts none: closing it, or its pane closing, ends nothing in the other.
 *
 * The record is versioned. One a newer Ovis wrote is neither drawn nor written over, and what this release does
 * not read in a record it does read (a tab of another kind, a field it does not name) is written back as it came.
 */
import { paneStorageId, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, RepoBranchComparison, RepoDiffScope } from "../../../../packages/protocol/protocol.ts";
import { fileLineTarget } from "./filePaths.ts";
import { PANE_DOCS_PREFIX, paneLifetimes, paneStateKey } from "./paneLifetime.ts";
import { REPO_DIFF_SCOPES } from "./repoDiff.ts";

export const DOC_PANEL_VERSION = 1;
export const MAX_DOC_TABS = 8;
export const MIN_DOC_RATIO = 0.2;
export const MAX_DOC_RATIO = 0.8;
export const DOC_RATIO_STEP = 0.05;
const DEFAULT_RATIO = 0.5;

/** `from`: the spelling it was first asked for by, once the PC named the file by its full path. */
export interface FileDocument { kind: "file"; path: string; from?: string }
/** `terminal`: the terminal of the pane it was opened from, the only one that takes its line notes. */
export interface DiffDocument {
  kind: "diff";
  directory: string | null;
  scope: RepoDiffScope;
  base: string | null;
  head: string | null;
  comparison: RepoBranchComparison | null;
  path: string;
  oldPath: string | null;
  terminal?: string;
}
export type PanelDocument = FileDocument | DiffDocument;

/** `reused`: the tab the next file opened from the pane takes over, as an editor's preview tab is. */
export interface DocTab { id: string; doc: PanelDocument; reused: boolean; kept: Readonly<Record<string, unknown>> }

export interface DocPanel {
  tabs: readonly DocTab[];
  active: string;
  /** the pane's share of the cell the two stand in */
  ratio: number;
  /** the tab and terminal of the pane it stands beside, as last seen in a roster */
  tabId: string | null;
  terminalId: string | null;
  /** what this release does not read, written back as it came */
  kept: { tabs: readonly unknown[]; fields: Readonly<Record<string, unknown>> };
}

export type ParsedDocPanel = { state: "none" } | { state: "newer" } | { state: "ok"; panel: DocPanel };

type Anchor = Pick<HerdrPane, "pane_id" | "tab_id" | "terminal_id">;

const NONE: ParsedDocPanel = Object.freeze({ state: "none" });
const NEWER: ParsedDocPanel = Object.freeze({ state: "newer" });
const PANEL_FIELDS = new Set(["v", "ratio", "active", "tab_id", "terminal_id", "tabs"]);
const FILE_FIELDS = new Set(["id", "kind", "reused", "path", "from"]);
const DIFF_FIELDS = new Set(["id", "kind", "reused", "directory", "scope", "base", "head", "comparison", "path", "old_path", "terminal"]);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const textOrNull = (value: unknown): string | null | undefined => value === null ? null : typeof value === "string" ? value : undefined;
const without = (record: Record<string, unknown>, known: ReadonlySet<string>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(record).filter(([name]) => !known.has(name)));

export const clampDocRatio = (ratio: number): number => Math.round(Math.min(MAX_DOC_RATIO, Math.max(MIN_DOC_RATIO, ratio)) * 1000) / 1000;

function comparisonOf(value: unknown): RepoBranchComparison | null | undefined {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return undefined;
  const { repository_root: root, head_oid: head, base_oid: base, merge_base_oid: merge } = value;
  if (typeof root !== "string" || typeof head !== "string" || typeof base !== "string" || typeof merge !== "string") return undefined;
  return { repository_root: root, head_oid: head, base_oid: base, merge_base_oid: merge };
}

function documentOf(record: Record<string, unknown>): PanelDocument | null {
  if (record["kind"] === "file") {
    const path = record["path"];
    if (typeof path !== "string" || path === "") return null;
    return { kind: "file", path, ...(typeof record["from"] === "string" && record["from"] !== "" ? { from: record["from"] } : {}) };
  }
  const scope = REPO_DIFF_SCOPES.find((known) => known === record["scope"]);
  const path = record["path"];
  const directory = textOrNull(record["directory"]), base = textOrNull(record["base"]), head = textOrNull(record["head"]), oldPath = textOrNull(record["old_path"]);
  const comparison = comparisonOf(record["comparison"]);
  if (scope === undefined || typeof path !== "string" || path === "" || directory === undefined || base === undefined || head === undefined || oldPath === undefined || comparison === undefined) return null;
  return { kind: "diff", directory, scope, base, head, comparison, path, oldPath, ...(typeof record["terminal"] === "string" && record["terminal"] !== "" ? { terminal: record["terminal"] } : {}) };
}

export function parseDocPanel(raw: string | null): ParsedDocPanel {
  if (raw === null) return NONE;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return NONE; }
  if (!isRecord(value) || typeof value["v"] !== "number" || value["v"] < 1) return NONE;
  if (value["v"] > DOC_PANEL_VERSION) return NEWER;
  const tabs: DocTab[] = [];
  const keptTabs: unknown[] = [];
  const ids = new Set<string>();
  for (const entry of Array.isArray(value["tabs"]) ? value["tabs"] : []) {
    if (!isRecord(entry) || typeof entry["id"] !== "string" || entry["id"] === "" || ids.has(entry["id"]) || typeof entry["kind"] !== "string") continue;
    ids.add(entry["id"]);
    if (entry["kind"] !== "file" && entry["kind"] !== "diff") { keptTabs.push(entry); continue; }
    const doc = documentOf(entry);
    if (doc !== null) tabs.push({ id: entry["id"], doc, reused: entry["reused"] === true, kept: without(entry, doc.kind === "file" ? FILE_FIELDS : DIFF_FIELDS) });
  }
  if (tabs.length === 0 && keptTabs.length === 0) return NONE;
  const active = tabs.find((tab) => tab.id === value["active"])?.id ?? tabs[0]?.id ?? "";
  const ratio = typeof value["ratio"] === "number" && Number.isFinite(value["ratio"]) ? clampDocRatio(value["ratio"]) : DEFAULT_RATIO;
  return { state: "ok", panel: {
    tabs, active, ratio,
    tabId: typeof value["tab_id"] === "string" ? value["tab_id"] : null,
    terminalId: typeof value["terminal_id"] === "string" && value["terminal_id"] !== "" ? value["terminal_id"] : null,
    kept: { tabs: keptTabs, fields: without(value, PANEL_FIELDS) },
  } };
}

function tabRecord(tab: DocTab): Record<string, unknown> {
  const { doc } = tab;
  const own = doc.kind === "file"
    ? { kind: doc.kind, path: doc.path, ...(doc.from === undefined ? {} : { from: doc.from }) }
    : { kind: doc.kind, directory: doc.directory, scope: doc.scope, base: doc.base, head: doc.head, comparison: doc.comparison, path: doc.path, old_path: doc.oldPath, ...(doc.terminal === undefined ? {} : { terminal: doc.terminal }) };
  return { ...tab.kept, id: tab.id, ...own, ...(tab.reused ? { reused: true } : {}) };
}

export function serializeDocPanel(panel: DocPanel): string {
  return JSON.stringify({
    ...panel.kept.fields, v: DOC_PANEL_VERSION, ratio: panel.ratio, active: panel.active, tab_id: panel.tabId, terminal_id: panel.terminalId,
    tabs: [...panel.tabs.map(tabRecord), ...panel.kept.tabs],
  });
}

const stem = (path: string): string => fileLineTarget(path).path;
const lineOf = (path: string): string => path.slice(stem(path).length);

/** Whether two tabs would show the same document: one file whatever line it is asked at, one comparison of one path. */
export function sameDocument(open: PanelDocument, asked: PanelDocument): boolean {
  if (open.kind === "file") return asked.kind === "file" && (stem(open.path) === stem(asked.path) || (open.from !== undefined && stem(open.from) === stem(asked.path)));
  return asked.kind === "diff" && open.scope === asked.scope && open.base === asked.base && open.head === asked.head && open.directory === asked.directory && open.path === asked.path;
}

/**
 * The panel with `doc` open and in front. A document it already holds comes to the front, at the line now asked for.
 * Else one opened from the pane (`reuse`) takes the place of the last one opened that way, and one opened from the
 * app's own lists takes a tab of its own. Past MAX_DOC_TABS the oldest tab not in front goes.
 *
 * A file found only by the spelling its tab was first asked for by keeps that tab but is asked for again: the pane's
 * folder may have changed since, and the same spelling may name another file there.
 */
export function withDocument(panel: DocPanel | null, doc: PanelDocument, reuse: boolean, anchor: Anchor, newId: () => string): DocPanel {
  const current: DocPanel = panel ?? { tabs: [], active: "", ratio: DEFAULT_RATIO, tabId: anchor.tab_id, terminalId: anchor.terminal_id || null, kept: { tabs: [], fields: {} } };
  const open = current.tabs.find((tab) => sameDocument(tab.doc, doc));
  if (open) {
    const shown: PanelDocument = open.doc.kind === "file" && doc.kind === "file" && stem(open.doc.path) === stem(doc.path) ? { ...open.doc, path: `${stem(open.doc.path)}${lineOf(doc.path)}` } : doc;
    return { ...current, active: open.id, tabs: current.tabs.map((tab) => tab === open ? { ...tab, doc: shown, reused: tab.reused && reuse } : tab) };
  }
  const taken = reuse ? current.tabs.find((tab) => tab.reused) : undefined;
  if (taken) return { ...current, active: taken.id, tabs: current.tabs.map((tab) => tab === taken ? { ...tab, doc, kept: {} } : tab) };
  const made: DocTab = { id: newId(), doc, reused: reuse, kept: {} };
  const tabs = [...current.tabs, made];
  while (tabs.length > MAX_DOC_TABS) tabs.splice(tabs.findIndex((tab) => tab.id !== made.id), 1);
  return { ...current, active: made.id, tabs };
}

/** The panel without the tab, its neighbour in front when the closed one was; null once nothing is left to keep. */
export function withoutTab(panel: DocPanel, tabId: string): DocPanel | null {
  const at = panel.tabs.findIndex((tab) => tab.id === tabId);
  if (at < 0) return panel;
  const tabs = panel.tabs.filter((tab) => tab.id !== tabId);
  if (tabs.length === 0 && panel.kept.tabs.length === 0) return null;
  const active = panel.active === tabId ? (tabs[at] ?? tabs[at - 1])?.id ?? "" : panel.active;
  return { ...panel, tabs, active };
}

/** The tab's file under the full path the PC named it by, at the line it was asked at; `from` keeps the first spelling. */
export function withLocated(panel: DocPanel, tabId: string, located: string): DocPanel {
  const tab = panel.tabs.find((candidate) => candidate.id === tabId);
  if (!tab || tab.doc.kind !== "file" || located === "" || stem(tab.doc.path) === located) return panel;
  const doc: FileDocument = { kind: "file", path: `${located}${lineOf(tab.doc.path)}`, from: tab.doc.from ?? tab.doc.path };
  return { ...panel, tabs: panel.tabs.map((candidate) => candidate === tab ? { ...tab, doc } : candidate) };
}

/** `from` joined to the panel its heir has already: run again for the same two, it adds nothing twice. */
function merged(into: DocPanel | null, from: DocPanel, anchor: Anchor): DocPanel {
  if (into === null) return { ...from, tabId: anchor.tab_id, terminalId: anchor.terminal_id || null };
  const idOf = (tab: unknown): unknown => isRecord(tab) ? tab["id"] : undefined;
  const keptIds = new Set(into.kept.tabs.map(idOf));
  const added = from.tabs.filter((tab) => !into.tabs.some((held) => sameDocument(held.doc, tab.doc))).map((tab) => ({ ...tab, reused: false }));
  const tabs = [...into.tabs, ...added];
  while (tabs.length > MAX_DOC_TABS) tabs.splice(tabs.findIndex((tab) => tab.id !== into.active), 1);
  return { ...into, tabs, active: into.active || tabs[0]?.id || "", kept: { tabs: [...into.kept.tabs, ...from.kept.tabs.filter((tab) => !keptIds.has(idOf(tab)))], fields: { ...from.kept.fields, ...into.kept.fields } } };
}

type KeyStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface DocPanelsOptions {
  storage?: KeyStorage;
  generation?: (machineId: string) => string | null | undefined;
  storedKeys?: () => string[];
  newId?: () => string;
}

function localKeys(): string[] {
  const keys: string[] = [];
  try {
    const storage = window.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key !== null) keys.push(key);
    }
  } catch {}
  return keys;
}

export class DocPanels {
  private readonly storage: KeyStorage;
  private readonly generation: (machineId: string) => string | null | undefined;
  private readonly storedKeys: () => string[];
  private readonly newId: () => string;
  private readonly cache = new Map<string, { raw: string | null; parsed: ParsedDocPanel }>();
  private readonly held = new Map<string, Set<string>>();
  private readonly scanned = new Map<string, string | null>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor({ storage = paneLifetimes.paneStorage, generation = (machineId) => paneLifetimes.generation(machineId), storedKeys = localKeys, newId = () => crypto.randomUUID() }: DocPanelsOptions = {}) {
    this.storage = storage;
    this.generation = generation;
    this.storedKeys = storedKeys;
    this.newId = newId;
  }

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): number => this.version;

  /**
   * What is kept may read differently now: a PC's herdr was replaced or proven (lib/paneLifetime.ts), or another window
   * wrote. Subscribers hear of it only where a panel was read, so a page that draws none is not drawn again.
   */
  invalidate = (machineId?: string): void => {
    const read = this.cache.size;
    if (machineId === undefined) this.cache.clear();
    else for (const key of [...this.cache.keys()]) if (paneStateKey(key)?.machineId === machineId) this.cache.delete(key);
    if (this.cache.size !== read) this.changed();
  };

  private changed(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }

  private key(machineId: string, paneId: string): string {
    return `${PANE_DOCS_PREFIX}${paneStorageId(machineId, paneId)}`;
  }

  private load(machineId: string, paneId: string): ParsedDocPanel {
    const key = this.key(machineId, paneId);
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit.parsed;
    let raw: string | null = null;
    try { raw = this.storage.getItem(key); } catch {}
    const parsed = parseDocPanel(raw);
    this.cache.set(key, { raw, parsed });
    if (parsed.state !== "none") this.hold(machineId, paneId);
    return parsed;
  }

  private hold(machineId: string, paneId: string): void {
    const panes = this.held.get(machineId) ?? new Set<string>();
    panes.add(paneId);
    this.held.set(machineId, panes);
  }

  /** false where storage refused the write: the page then shows the panel for as long as it lives, and a reload does not. */
  private store(machineId: string, paneId: string, panel: DocPanel | null): boolean {
    const key = this.key(machineId, paneId);
    const raw = panel === null ? null : serializeDocPanel(panel);
    let written = true;
    try {
      if (raw === null) this.storage.removeItem(key);
      else this.storage.setItem(key, raw);
    } catch { written = false; }
    this.cache.set(key, { raw, parsed: panel === null ? NONE : { state: "ok", panel } });
    if (panel === null) this.held.get(machineId)?.delete(paneId);
    else this.hold(machineId, paneId);
    this.changed();
    return written;
  }

  /** The panel drawn beside the pane, or null: none kept, none this release reads, or one kept for another terminal that had this ID. */
  of(machineId: string, pane: Pick<HerdrPane, "pane_id" | "terminal_id">): DocPanel | null {
    const parsed = this.load(machineId, pane.pane_id);
    if (parsed.state !== "ok" || parsed.panel.tabs.length === 0) return null;
    const { terminalId } = parsed.panel;
    return terminalId !== null && pane.terminal_id !== "" && terminalId !== pane.terminal_id ? null : parsed.panel;
  }

  private edit(machineId: string, pane: Anchor, change: (panel: DocPanel | null) => DocPanel | null): boolean {
    const parsed = this.load(machineId, pane.pane_id);
    if (parsed.state === "newer") return false;
    const before = parsed.state === "ok" && (parsed.panel.terminalId === null || pane.terminal_id === "" || parsed.panel.terminalId === pane.terminal_id) ? parsed.panel : null;
    const after = change(before);
    if (after !== before) this.store(machineId, pane.pane_id, after);
    return true;
  }

  /** false where the pane's record is a newer Ovis's: nothing is written, and the caller opens the document elsewhere. */
  open(machineId: string, pane: Anchor, doc: PanelDocument, reuse: boolean): boolean {
    const asked: PanelDocument = doc.kind === "diff" && pane.terminal_id !== "" ? { ...doc, terminal: pane.terminal_id } : doc;
    return this.edit(machineId, pane, (panel) => withDocument(panel, asked, reuse, pane, this.newId));
  }

  closeTab(machineId: string, pane: Anchor, tabId: string): void {
    this.edit(machineId, pane, (panel) => panel && withoutTab(panel, tabId));
  }

  /** Every tab this release drew goes; one it only keeps for a newer Ovis stays. */
  close(machineId: string, pane: Anchor): void {
    this.edit(machineId, pane, (panel) => panel === null ? null : panel.kept.tabs.length === 0 ? null : { ...panel, tabs: [], active: "" });
  }

  activate(machineId: string, pane: Anchor, tabId: string): void {
    this.edit(machineId, pane, (panel) => panel === null || panel.active === tabId || !panel.tabs.some((tab) => tab.id === tabId) ? panel : { ...panel, active: tabId });
  }

  resize(machineId: string, pane: Anchor, ratio: number): void {
    const next = clampDocRatio(ratio);
    this.edit(machineId, pane, (panel) => panel === null || panel.ratio === next ? panel : { ...panel, ratio: next });
  }

  located(machineId: string, pane: Anchor, tabId: string, path: string): void {
    this.edit(machineId, pane, (panel) => panel && withLocated(panel, tabId, path));
  }

  /**
   * herdr moved the pane under a new ID (lib/paneMove.ts): its panel goes with it. A panel the new ID holds already is
   * that pane's own and stays; the old one then joins it at the next roster (observe). The record under the old ID goes
   * only once the one under the new ID is written, so a write storage refuses loses nothing a reload would find.
   */
  moved(machineId: string, from: string, to: string): void {
    const kept = this.load(machineId, from);
    if (kept.state !== "ok" || this.load(machineId, to).state !== "none") return;
    if (this.store(machineId, to, kept.panel)) this.store(machineId, from, null);
  }

  /** The panels a reload left in storage for this PC, found once per herdr it is drawn under. */
  private scan(machineId: string): void {
    const generation = this.generation(machineId) ?? null;
    if (this.scanned.has(machineId) && this.scanned.get(machineId) === generation) return;
    this.scanned.set(machineId, generation);
    for (const key of this.storedKeys()) {
      if (!key.startsWith(PANE_DOCS_PREFIX)) continue;
      const owner = paneStateKey(key);
      if (owner?.machineId === machineId) this.hold(machineId, owner.paneId);
    }
  }

  /**
   * Each PC's panels checked against its roster, as it is read: a panel whose pane closed, or whose ID another
   * terminal took, goes to the pane its terminal moved to, else beside another pane of the tab it stood in, else away
   * with the tab. A roster that proves nothing (a PC not connected, or drawn under another herdr) moves none.
   */
  observe(machines: readonly Pick<Machine, "id" | "state" | "snapshot">[]): void {
    for (const machine of machines) {
      const snapshot = machine.snapshot;
      if (machine.state !== "connected" || snapshot === null) continue;
      if (snapshot.herdr_lifetime !== undefined && snapshot.herdr_lifetime !== this.generation(machine.id)) continue;
      this.scan(machine.id);
      const live = new Map(snapshot.panes.map((pane) => [pane.pane_id, pane]));
      for (const paneId of [...this.held.get(machine.id) ?? []]) {
        const parsed = this.load(machine.id, paneId);
        if (parsed.state !== "ok") { if (parsed.state === "none") this.held.get(machine.id)?.delete(paneId); continue; }
        const { panel } = parsed;
        const pane = live.get(paneId);
        if (pane && (panel.terminalId === null || pane.terminal_id === "" || panel.terminalId === pane.terminal_id)) {
          const terminalId = pane.terminal_id || panel.terminalId;
          if (panel.tabId !== pane.tab_id || panel.terminalId !== terminalId) this.store(machine.id, paneId, { ...panel, tabId: pane.tab_id, terminalId });
          continue;
        }
        const focused = snapshot.layouts.find((layout) => layout.tab_id === panel.tabId)?.focused_pane_id;
        const heir = (panel.terminalId === null ? undefined : snapshot.panes.find((candidate) => candidate.terminal_id === panel.terminalId))
          ?? snapshot.panes.find((candidate) => candidate.tab_id === panel.tabId && candidate.pane_id === focused && candidate.pane_id !== paneId)
          ?? snapshot.panes.find((candidate) => candidate.tab_id === panel.tabId && candidate.pane_id !== paneId);
        const there = heir === undefined ? undefined : this.load(machine.id, heir.pane_id);
        if (heir === undefined || there === undefined || there.state === "newer" || (panel.tabs.length === 0 && panel.kept.tabs.length === 0)) {
          this.store(machine.id, paneId, null);
          continue;
        }
        const own = there.state === "ok" && (there.panel.terminalId === null || heir.terminal_id === "" || there.panel.terminalId === heir.terminal_id) ? there.panel : null;
        // storage refused the heir's record: this page shows the documents beside the heir, the record stays under the old
        // ID for a reload to find, and the move is not tried again on every roster
        if (this.store(machine.id, heir.pane_id, merged(own, panel, heir))) this.store(machine.id, paneId, null);
        else this.held.get(machine.id)?.delete(paneId);
      }
    }
  }
}

export const docPanels = new DocPanels();
paneLifetimes.onRetire(docPanels.invalidate);
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key.startsWith(PANE_DOCS_PREFIX) || event.key.startsWith("ovis:pane-lifetime:")) docPanels.invalidate();
  });
}
