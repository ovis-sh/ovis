/** A small thing this device remembers, by its name. A browser that lets a page store nothing has none, and that breaks nothing. */
export function recall(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
/** null forgets it. */
export function remember(key: string, value: string | null): void {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* until the page is closed */ }
}
