/** A small thing this device remembers, by its name. A browser that lets a page store nothing has none, and that breaks nothing. */
export function recall(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
/** null forgets it. */
export function remember(key: string, value: string | null): void {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* until the page is closed */ }
}

/** The last screen beside the list, on this device: what a phone shows behind its list. */
export const LAST = "ovis:next-last";

/** What the old client calls the PC at `address`, on the page of any other: one of the account by a longer name than its id. */
export function oldName(address: string): string {
  const id = decodeURIComponent(/^(?:\/pc\/([^/]+))+/.exec(address)?.[1] ?? "local");
  return /^[\da-f]{32}$/.test(id) ? `shell-pc-${id}` : id;
}
