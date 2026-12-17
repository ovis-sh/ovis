/**
 * Pinned tabs: the shared `pinnedTabs` setting (packages/protocol/preferences.ts), so every browser and phone of the
 * server draws the same tabs pinned. A pin is this app's alone: herdr's own tab row and order know nothing of it.
 *
 * A key names the PC and a terminal the tab held when it was pinned (`tabPinKey`), one key per pane, and a tab is
 * pinned while it holds such a terminal. A terminal keeps its id for as long as it runs and herdr gives that id to no
 * other, so the pin stays with the tab wherever it goes, whoever moves it (another workspace gives the tab and its pane
 * new ids), and a new tab that takes a closed tab's id shows no pin. A pane that names no terminal is keyed by its tab
 * instead. Keys of closed tabs leave with a change of the user's (`toggleTabPin`), never by themselves: the list is
 * shared, and reading a page writes nothing.
 */
export const MAX_TAB_PINS = 100;

/** a pane as a pin reads it: an older bridge names no terminal */
interface TabPane { tab_id: string; terminal_id?: string | undefined }

const SEPARATOR = "|";

/** the key of one pane of a pinned tab: its PC and its terminal, or its PC and its tab where it names no terminal */
export function tabPinKey(machineId: string, pane: TabPane): string {
  const terminal = pane.terminal_id ?? "";
  return [machineId, terminal === "" ? pane.tab_id : "", terminal].map(encodeURIComponent).join(SEPARATOR);
}

const machinePrefix = (machineId: string): string => `${encodeURIComponent(machineId)}${SEPARATOR}`;
const keysOf = (machineId: string, panes: readonly TabPane[]): Set<string> => new Set(panes.map((pane) => tabPinKey(machineId, pane)));

export function sanitizeTabPins(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys = value.filter((key): key is string => {
    if (typeof key !== "string") return false;
    const parts = key.split(SEPARATOR);
    // a PC, and a tab or a terminal: never both, never neither
    return parts.length === 3 && parts[0] !== "" && (parts[1] === "") !== (parts[2] === "");
  });
  return [...new Set(keys)].slice(-MAX_TAB_PINS);
}

export function pinnedTabIds(keys: readonly string[], machineId: string, panes: readonly TabPane[]): ReadonlySet<string> {
  const pinned = new Set<string>();
  if (keys.length === 0) return pinned;
  const held = new Set(keys);
  for (const pane of panes) if (held.has(tabPinKey(machineId, pane))) pinned.add(pane.tab_id);
  return pinned;
}

/**
 * The keys after the user pins or unpins `tabId`: a pin is one key per pane of the tab, an unpin takes the keys of
 * every pane it holds. Either way the keys of this PC that no pane of `panes` answers to any more leave too; another
 * PC's stay.
 */
export function toggleTabPin(keys: readonly string[], machineId: string, tabId: string, panes: readonly TabPane[]): string[] {
  const live = keysOf(machineId, panes);
  const kept = keys.filter((key) => !key.startsWith(machinePrefix(machineId)) || live.has(key));
  const own = keysOf(machineId, panes.filter((pane) => pane.tab_id === tabId));
  const others = kept.filter((key) => !own.has(key));
  const pinned = others.length < kept.length;
  return pinned ? others : [...others, ...own].slice(-MAX_TAB_PINS);
}

export function withoutTabPins(keys: readonly string[], machineId: string, panes: readonly TabPane[]): string[] {
  const gone = keysOf(machineId, panes);
  return keys.filter((key) => !gone.has(key));
}

export function pinnedFirst<T extends { tab_id: string }>(tabs: readonly T[], pinned: ReadonlySet<string>): T[] {
  if (pinned.size === 0) return [...tabs];
  return [...tabs.filter((tab) => pinned.has(tab.tab_id)), ...tabs.filter((tab) => !pinned.has(tab.tab_id))];
}
