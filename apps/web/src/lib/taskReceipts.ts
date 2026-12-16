import { RECEIPT_RESUME_ID } from "../../../../packages/protocol/receipt-resume.ts";
import type { TaskReceipt } from "../../../../packages/protocol/session-turn.ts";

const KEPT = 64;

/**
 * The sends whose end this PC has not told this browser yet: each one's command key and pane, never its text. They
 * are kept across a reload and a closed tab, so the page asks what became of them (task-lookup) instead of sending
 * them again. The PC answers only the browser that sent them (receiptResume.ts), so every tab of it may ask. Each send
 * is a storage entry of its own: two tabs that save at once lose neither's.
 */
export class TaskReceipts {
  private readonly prefix: string;
  /** this page's own, also where storage is refused (private browsing) */
  private readonly asked = new Map<string, string>();
  private readonly last = new Map<string, TaskReceipt>();
  private readonly waiting = new Map<string, Set<(receipt: TaskReceipt | null) => void>>();

  constructor(url: string) {
    const endpoint = new URL(url, "http://localhost");
    this.prefix = `ovis:task:v1:${endpoint.origin}:${endpoint.pathname}:${endpoint.searchParams.get("machine_id") ?? "local"}:`;
  }

  private entry(name: string): { pane: string; at: number } | null {
    const value: unknown = JSON.parse(localStorage.getItem(name) ?? "null");
    return Array.isArray(value) && typeof value[0] === "string" && typeof value[1] === "number" ? { pane: value[0], at: value[1] } : null;
  }

  /** Every send saved for this PC, oldest first. */
  private saved(): Map<string, string> {
    const rows: Array<{ id: string; pane: string; at: number }> = [];
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const name = localStorage.key(index);
        if (!name?.startsWith(this.prefix)) continue;
        const id = name.slice(this.prefix.length), entry = this.entry(name);
        if (entry && RECEIPT_RESUME_ID.test(id)) rows.push({ id, ...entry });
      }
    } catch { /* this page's own are still asked */ }
    return new Map(rows.sort((a, b) => a.at - b.at).map(({ id, pane }) => [id, pane]));
  }

  sent(id: string, pane: string): void {
    this.last.delete(id);
    this.asked.set(id, pane);
    if (this.asked.size > KEPT) this.asked.delete(this.asked.keys().next().value!);
    try {
      localStorage.setItem(this.prefix + id, JSON.stringify([pane, Date.now()]));
      const saved = [...this.saved().keys()];
      for (const old of saved.slice(0, Math.max(0, saved.length - KEPT))) localStorage.removeItem(this.prefix + old);
    } catch { /* kept in this page alone */ }
  }

  /** Asks about each send still open: this page's, and those another tab or an earlier page of this browser left. */
  restore(lookup: (id: string, pane: string) => void): void {
    for (const [id, pane] of new Map([...this.saved(), ...this.asked])) lookup(id, pane);
  }

  private paneOf(id: string): string | undefined {
    const own = this.asked.get(id);
    if (own !== undefined) return own;
    try { return this.entry(this.prefix + id)?.pane; } catch { return undefined; }
  }

  receive(frame: TaskReceipt): void {
    if (this.paneOf(frame.request_id) !== frame.pane_id) return;
    this.last.delete(frame.request_id);
    this.last.set(frame.request_id, frame);
    if (this.last.size > KEPT) this.last.delete(this.last.keys().next().value!);
    if (frame.state === "sent") return;
    for (const settle of [...this.waiting.get(frame.request_id) ?? []]) settle(frame);
    if (frame.state === "accepted" || frame.state === "started") return;
    this.asked.delete(frame.request_id);
    try { localStorage.removeItem(this.prefix + frame.request_id); } catch { /* it was kept in this page alone */ }
  }

  /**
   * What the PC said of the send `id`, once it says more than that it has the request: at once where it already did,
   * else within `ms` (0: not waited for). null: it said nothing in that time, or the send is not one it is asked about.
   */
  answer(id: string, ms: number): Promise<TaskReceipt | null> {
    const known = this.last.get(id);
    if (known !== undefined && known.state !== "sent") return Promise.resolve(known);
    if (ms <= 0 || !this.asked.has(id)) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiters = this.waiting.get(id) ?? new Set();
      this.waiting.set(id, waiters);
      const settle = (receipt: TaskReceipt | null): void => {
        clearTimeout(timer);
        waiters.delete(settle);
        if (waiters.size === 0) this.waiting.delete(id);
        resolve(receipt);
      };
      const timer = setTimeout(() => settle(null), ms);
      waiters.add(settle);
    });
  }

  close(): void {
    for (const waiters of [...this.waiting.values()]) for (const settle of [...waiters]) settle(null);
  }
}
