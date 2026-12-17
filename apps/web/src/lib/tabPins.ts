/**
 * Pinned tabs: the shared `pinnedTabs` setting (packages/protocol/preferences.ts), so every browser and phone of the
 * server draws the same tabs pinned. A pin is this app's alone: herdr's own tab row and order know nothing of it.
 *
 * A key names the PC, the tab and one terminal the tab held when it was pinned (`tabPinKey`), one key per pane. herdr
 * gives a new tab the id of a closed one, but never reuses a terminal id, so a tab is pinned only while it still holds
 * a terminal it was pinned with: a new tab under an old id shows no pin. Keys of closed tabs leave with a change of the
 * user's (`toggleTabPin`), never by themselves: the list is shared, and reading a page writes nothing.
 */
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";

export const MAX_TAB_PINS = 100;

type TabPane = Pick<HerdrPane, "tab_id" | "terminal_id">;

const SEPARATOR = "|";

/** `terminalId` empty: the tab alone, for a pane that names no terminal */
export function tabPinKey(machineId: string, tabId: string, terminalId: string): string {
  return [machineId, tabId, terminalId].map(encodeURIComponent).join(SEPARATOR);
}

const tabPrefix = (machineId: string, tabId: string): string => tabPinKey(machineId, tabId, "");
const machinePrefix = (machineId: string): string => `${encodeURIComponent(machineId)}${SEPARATOR}`;

export function sanitizeTabPins(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys = value.filter((key): key is string => {
    if (typeof key !== "string") return false;
    const parts = key.split(SEPARATOR);
    return parts.length === 3 && parts[0] !== "" && parts[1] !== "";
  });
  return [...new Set(keys)].slice(-MAX_TAB_PINS);
}

export function pinnedTabIds(keys: readonly string[], machineId: string, panes: readonly TabPane[]): ReadonlySet<string> {
  const pinned = new Set<string>();
  if (keys.length === 0) return pinned;
  const held = new Set(keys);
  for (const pane of panes) {
    if (pinned.has(pane.tab_id)) continue;
    if (held.has(tabPinKey(machineId, pane.tab_id, pane.terminal_id)) || held.has(tabPrefix(machineId, pane.tab_id))) pinned.add(pane.tab_id);
  }
  return pinned;
}

/**
 * The keys after the user pins or unpins `tabId`: a pin is one key per pane of the tab, an unpin takes every key of
 * the tab. Either way the keys of this PC that pin no tab of `panes` any more leave too; another PC's stay.
 */
export function toggleTabPin(keys: readonly string[], machineId: string, tabId: string, panes: readonly TabPane[]): string[] {
  const live = new Set(panes.flatMap((pane) => [tabPinKey(machineId, pane.tab_id, pane.terminal_id), tabPrefix(machineId, pane.tab_id)]));
  const kept = keys.filter((key) => !key.startsWith(machinePrefix(machineId)) || live.has(key));
  const others = withoutTabPins(kept, machineId, tabId);
  if (pinnedTabIds(kept, machineId, panes).has(tabId)) return others;
  const own = panes.filter((pane) => pane.tab_id === tabId).map((pane) => tabPinKey(machineId, tabId, pane.terminal_id));
  return [...new Set([...others, ...own])].slice(-MAX_TAB_PINS);
}

export function hasTabPins(keys: readonly string[], machineId: string, tabId: string): boolean {
  const prefix = tabPrefix(machineId, tabId);
  return keys.some((key) => key.startsWith(prefix));
}

export function withoutTabPins(keys: readonly string[], machineId: string, tabId: string): string[] {
  const prefix = tabPrefix(machineId, tabId);
  return keys.filter((key) => !key.startsWith(prefix));
}

export function movedTabPins(keys: readonly string[], machineId: string, from: string, to: string): string[] {
  const before = tabPrefix(machineId, from);
  const after = tabPrefix(machineId, to);
  return [...new Set(keys.map((key) => key.startsWith(before) ? after + key.slice(before.length) : key))];
}

export function pinnedFirst<T extends { tab_id: string }>(tabs: readonly T[], pinned: ReadonlySet<string>): T[] {
  if (pinned.size === 0) return [...tabs];
  return [...tabs.filter((tab) => pinned.has(tab.tab_id)), ...tabs.filter((tab) => !pinned.has(tab.tab_id))];
}
