import { RECEIPT_RESUME_ID } from "../../../../packages/protocol/receipt-resume.ts";
import type { TaskReceipt } from "../../../../packages/protocol/session-turn.ts";

const KEPT = 64;

/**
 * The sends whose end this PC has not told this browser yet: each one's command key and pane, never its text. They
 * are kept across a reload and a closed tab, so the page asks what became of them (task-lookup) instead of sending
 * them again. The PC answers only the browser that sent them (receiptResume.ts), so every tab of it may ask.
 */
export class TaskReceipts {
  private readonly key: string;
  /** this page's own, also where storage is refused (private browsing) */
  private readonly asked = new Map<string, string>();
  private readonly last = new Map<string, TaskReceipt>();
  private readonly waiting = new Map<string, Set<(receipt: TaskReceipt | null) => void>>();

  constructor(url: string) {
    const endpoint = new URL(url, "http://localhost");
    this.key = `ovis:tasks:v1:${endpoint.origin}:${endpoint.pathname}:${endpoint.searchParams.get("machine_id") ?? "local"}`;
  }

  private saved(): Map<string, string> {
    const rows = new Map<string, string>();
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(this.key) ?? "[]");
      if (Array.isArray(stored)) for (const row of stored.slice(-KEPT)) {
        if (Array.isArray(row) && typeof row[0] === "string" && RECEIPT_RESUME_ID.test(row[0]) && typeof row[1] === "string") rows.set(row[0], row[1]);
      }
    } catch { /* this page's own are still asked */ }
    return rows;
  }

  /** Written from what storage holds now: another tab's sends stay. */
  private save(change: (rows: Map<string, string>) => void): void {
    const rows = this.saved();
    change(rows);
    while (rows.size > KEPT) rows.delete(rows.keys().next().value!);
    try {
      if (rows.size > 0) localStorage.setItem(this.key, JSON.stringify([...rows]));
      else localStorage.removeItem(this.key);
    } catch { /* kept in this page alone */ }
  }

  sent(id: string, pane: string): void {
    this.last.delete(id);
    this.asked.set(id, pane);
    if (this.asked.size > KEPT) this.asked.delete(this.asked.keys().next().value!);
    this.save((rows) => rows.set(id, pane));
  }

  /** Asks about each send still open: this page's, and those another tab or an earlier page of this browser left. */
  restore(lookup: (id: string, pane: string) => void): void {
    for (const [id, pane] of new Map([...this.saved(), ...this.asked])) lookup(id, pane);
  }

  receive(frame: TaskReceipt): void {
    if ((this.asked.get(frame.request_id) ?? this.saved().get(frame.request_id)) !== frame.pane_id) return;
    this.last.delete(frame.request_id);
    this.last.set(frame.request_id, frame);
    if (this.last.size > KEPT) this.last.delete(this.last.keys().next().value!);
    if (frame.state === "sent") return;
    for (const settle of [...this.waiting.get(frame.request_id) ?? []]) settle(frame);
    if (frame.state === "accepted" || frame.state === "started") return;
    this.asked.delete(frame.request_id);
    this.save((rows) => rows.delete(frame.request_id));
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

  /** The socket closed for good: who waits hears nothing more. */
  close(): void {
    for (const waiters of [...this.waiting.values()]) for (const settle of [...waiters]) settle(null);
  }
}
