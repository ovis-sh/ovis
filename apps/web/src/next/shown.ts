import type { Reached } from "../../../../next/client/way.ts";
import { SHOWN } from "../lib/nextShell.ts";

/** An answer that no PC gave. `Response.json` is missing on iOS 16. */
export const says = (status: 401 | 409 | 503, code: string): Response => new Response(JSON.stringify({ error: { code, message: code } }), { status, headers: { "content-type": "application/json" } });

/** So long a press waits for a connection that is being made, as after a start. */
const PRESS_MS = 5_000;

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

export function until<T>(come: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return come;
  return new Promise((resolve, reject) => {
    const over = (): void => { reject(signal.reason as Error); };
    if (signal.aborted) { over(); return; }
    signal.addEventListener("abort", over, { once: true });
    come.then(resolve, reject).finally(() => { signal.removeEventListener("abort", over); });
  });
}

export const looks = ({ method = "GET" }: RequestInit): boolean => method === "GET" || method === "HEAD";

/**
 * What a request needs before a PC can hear of it. Who only looks waits as long as they like. All else is given up
 * soon, and answered as not done: to stop an agent, or to say yes to it, is meant for what it does now.
 */
export function ready<T>(come: Promise<T>, init: RequestInit): Promise<T | Response> {
  if (looks(init)) return until(come, init.signal);
  const none = (): Response => says(503, "machine_offline");
  return new Promise((resolve) => {
    const late = setTimeout(() => { resolve(none()); }, PRESS_MS);
    void until(come, init.signal).catch(none).then(resolve).finally(() => { clearTimeout(late); });
  });
}

export function kept<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as T | null; } catch { return null; }
}
export function remember(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* it is read again at the next start */ }
}

/** The address of something of a PC that this device reaches by itself, by its server id. What a PC calls another one it passes on to never looks like that. */
export const ITSELF = /^\/pc\/([0-9a-f]{32})(\/.*)$/;

interface Named { readonly server_id: string; readonly name: string | null }

/** Which PCs the new client shows, each under the address `/pc/<server id>`. `page` is the one the page belongs to, and leads; null where that one has served the page, and stands at no address. */
export class Shown<Page extends string | null = string> {
  readonly #changed = new Set<() => void>();
  #list: readonly Reached[];

  constructor(readonly page: Page) {
    const before = kept<unknown>(SHOWN);
    this.#list = this.#of(Array.isArray(before) ? before.filter((pc): pc is Named => typeof (pc as Named | null)?.server_id === "string") : []);
  }

  readonly list = (): readonly Reached[] => this.#list;
  readonly follow = (changed: () => void): void => { this.#changed.add(changed); };

  set(pcs: readonly Named[]): void {
    const list = this.#of(pcs);
    if (JSON.stringify(list) === JSON.stringify(this.#list)) return;
    this.#list = list;
    remember(SHOWN, pcs);
    for (const changed of this.#changed) changed();
  }

  #of(pcs: readonly Named[]): readonly Reached[] {
    const page: string | null = this.page, own = pcs.find(({ server_id }) => server_id === page);
    return [
      page === null ? { address: "", id: null, name: "" } : { address: `/pc/${page}`, id: null, name: own?.name ?? "", server: page },
      // `shell-pc-…` is what today's Ovis keeps of another PC under (lib/relay/otherPcs.ts otherPcId)
      ...pcs.filter((pc) => pc !== own).map(({ server_id, name }) => ({ address: `/pc/${server_id}`, id: `shell-pc-${server_id}`, name: name ?? "", server: server_id })),
    ];
  }
}
