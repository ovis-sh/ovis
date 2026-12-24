import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Later as Wish, Receipt } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";
import type { Receipts, Result } from "./receipts.ts";
import type { Talk } from "./talk.ts";

/** So long after a limit is over an agent is told: Codex knows the time to the minute only, and a Claude Code that goes on by itself does so after 90 s. */
const AFTER_MS = 120_000;
/** So often the clock is looked at: a timer stands still while the PC sleeps. */
const LOOK_MS = 15_000;
/** So long it then waits for a runtime that does not answer, as after a start of the PC, before it lets that be. */
const AWAY_MS = 10 * 60_000;

/** `owner`: whose device asked for it. */
interface Kept { conversation: string; entry: string; text: string; at: number; owner: string | null }

/**
 * What an agent is told once the limit that ended its turn is over, because somebody pressed for it: once, and only
 * where nobody has said anything there since. `file` keeps it, as days may lie between. It is taken out of there before it
 * is typed: if Ovis ends in that moment the agent is told nothing, and not twice.
 */
export class Later {
  #kept = new Map<string, Kept>();
  #timer: Timer | undefined;

  /** `may`: whether a device of that owner may type now. */
  constructor(private readonly chats: Pick<Chats, "limit" | "later">, private readonly talk: Pick<Talk, "message" | "staysPut">, private readonly receipts: Receipts, private readonly file: string | null = null, private readonly may: (owner: string | null) => boolean = () => true) {
    if (file) try { this.#kept = new Map(Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, Kept>)); } catch { /* none yet */ }
    this.#tell();
  }

  /** Keeps that wish, or takes it back; with none kept, the program is kept from going on by itself. */
  wish(pane: string, wish: Wish, owner: string | null, access?: AbortSignal): Promise<Receipt> {
    if ("off" in wish && !this.#kept.has(pane)) return this.talk.staysPut(pane, wish.request, access);
    return this.receipts.once(wish.request, async () => "off" in wish ? this.#put(pane, null) : await this.#keep(pane, wish, owner));
  }

  async #keep(pane: string, { conversation, entry, text }: Exclude<Wish, { off: true }>, owner: string | null): Promise<Result> {
    const limit = await this.chats.limit(pane).catch(() => undefined);
    if (!limit || limit.conversation !== conversation || limit.entry !== entry || limit.opens === null || limit.itself) return { result: "refused", why: limit === undefined ? "failed" : "conversation" };
    return this.#put(pane, { conversation, entry, text, at: limit.opens + AFTER_MS, owner });
  }

  /** As it was where it cannot be written down. */
  #put(pane: string, kept: Kept | null): Result {
    const all = new Map(this.#kept);
    if (kept) all.set(pane, kept); else all.delete(pane);
    if (this.file) try {
      writeFileSync(`${this.file}.new`, JSON.stringify(Object.fromEntries(all)), { mode: 0o600 });
      renameSync(`${this.file}.new`, this.file);
    } catch { return { result: "refused", why: "failed" }; }
    this.#kept = all;
    this.#tell();
    return { result: "delivered" };
  }

  /** The chats say of which it is so, and the clock is looked at while there is one. */
  #tell(): void {
    this.chats.later = this.#kept;
    clearInterval(this.#timer);
    if (this.#kept.size > 0) this.#timer = setInterval(() => void this.look(), LOOK_MS);
  }

  /** Tells those whose time has come. */
  async look(now = Date.now()): Promise<void> {
    await Promise.all([...this.#kept].filter(([, { at }]) => at <= now).map(async ([pane, kept]) => {
      const { conversation, entry, text, at, owner } = kept, limit = await this.chats.limit(pane, entry).catch(() => undefined);
      if (this.#kept.get(pane) !== kept || (limit === undefined && now < at + AWAY_MS) || this.#put(pane, null).result !== "delivered") return;
      // one that it met since then may last longer. A question, or words in its line, keep this from being typed as they do with every message
      if (limit?.conversation === conversation && !limit.itself && (limit.opens ?? Infinity) < now && this.may(owner)) await this.talk.message(pane, { request: crypto.randomUUID(), conversation, text, files: [] });
    }));
  }

  stop(): void { clearInterval(this.#timer); }
}
