import { beforeEach, expect, it } from "bun:test";

/**
 * As much of an IndexedDB as next/client/kept.ts asks for: one that writes has the store alone, in the order of their
 * beginning, and what is asked in one is answered a task later. `full`: a key for which there is no room. What a real
 * browser does with a page that stands still is in next/ways/ways.ts.
 */
const kept = new Map<string, unknown>(), log: string[] = [];
let full: string | undefined, held: string | undefined, open: Transaction[] = [];
class Transaction {
  oncomplete?: () => void;
  onabort?: () => void;
  readonly error = null;
  #asked: (() => void)[] = [];
  #changes = new Map<string, unknown>();
  #over = false;
  constructor(readonly mode: string) { open.push(this); setTimeout(this.goOn); }
  objectStore = () => ({ transaction: this, get: (key: string) => this.#ask(key, () => this.#changes.has(key) ? this.#changes.get(key) : kept.get(key)), put: (value: unknown, key: string) => this.#ask(key, () => { if (key === full) this.#end(false); else this.#changes.set(key, value); }), delete: (key: string) => this.#ask(key, () => { this.#changes.set(key, undefined); }) });
  commit = (): void => {};
  abort = (): void => { if (this.#over) throw new Error("InvalidStateError"); this.#end(false); };
  #ask(key: string, does: () => unknown): { result?: unknown; onsuccess?: () => void; onerror?: () => void } {
    const request: { result?: unknown; onsuccess?: () => void } = {};
    this.#asked.push(() => { log.push(key); request.result = does(); if (!this.#over) request.onsuccess?.(); });
    return request;
  }
  goOn = (): void => {
    if (this.#over || (open[0] !== this && (this.mode === "readwrite" || open.slice(0, open.indexOf(this)).some(({ mode }) => mode === "readwrite")))) return;
    if (held !== undefined && this.mode === "readwrite") { log.push("held"); return; }
    const next = this.#asked.shift();
    if (next) next(); else this.#end(true);
    if (!this.#over) setTimeout(this.goOn);
  };
  #end(isDone: boolean): void {
    this.#over = true;
    if (isDone) for (const [key, value] of this.#changes) if (value === undefined) kept.delete(key); else kept.set(key, value);
    open = open.filter((one) => one !== this);
    setTimeout(() => { (isDone ? this.oncomplete : this.onabort)?.(); for (const one of open) one.goOn(); });
  }
}
const page = new EventTarget();
Object.assign(globalThis, {
  addEventListener: page.addEventListener.bind(page), BroadcastChannel: undefined,
  indexedDB: { open: () => { const asked: { result: object; onsuccess?: () => void } = { result: { transaction: (_: string, mode: string) => new Transaction(mode) } }; setTimeout(() => asked.onsuccess?.()); return asked; } },
});
const { write, writeAll } = await import("./kept.ts");
const leaves = (): void => { page.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true })); }, comesBack = (): void => { page.dispatchEvent(new Event("pageshow")); };
/** The first that writes stands still in the store from here on, until it is let go. */
const holds = (): void => { held = "yes"; }, letsGo = (): void => { held = undefined; for (const one of open) one.goOn(); };
const tasks = async (many = 5): Promise<void> => { for (let i = 0; i < many; i++) await new Promise((done) => setTimeout(done)); };
const newer = (seen: Record<string, number>) => (key: string, now: unknown): boolean => ((now as { seen?: number } | undefined)?.seen ?? 0) <= seen[key]!;

beforeEach(() => { kept.clear(); log.length = 0; full = held = undefined; });

it("asks again in its old place for what a page that was left had to give up, and nothing older goes over what is newer", async () => {
  holds();
  const older = write("chat", "older", () => true);
  await tasks();
  const later = write("chat", "newer", () => true);
  await tasks();
  leaves();
  await tasks();
  letsGo();
  comesBack();
  expect([await older, await later, kept.get("chat")]).toEqual([true, true, "newer"]);
});

it("writes nothing of the PCs behind another thing as the page is left, and once somebody is back only what no other page knows better by then", async () => {
  kept.set("pc:gone", { seen: 5 });
  holds();
  const chat = write("chat", "read", () => true);
  await tasks();
  const pcs = writeAll(new Map([["pc:", { seen: 7 }], ["pc:mini", { seen: 7 }], ["pc:gone", undefined]]), newer({ "pc:": 7, "pc:mini": 7, "pc:gone": 5 }));
  await tasks();
  leaves();
  letsGo();
  await tasks(20);
  expect(kept.has("pc:")).toBe(false);
  // another page has heard from one of them, and has the other in its list again
  kept.set("pc:mini", { seen: 9 }).set("pc:gone", { seen: 8 });
  comesBack();
  expect([await chat, await pcs]).toEqual([true, true]);
  expect(Object.fromEntries(kept)).toEqual({ "chat": "read", "pc:": { seen: 7 }, "pc:mini": { seen: 9 }, "pc:gone": { seen: 8 } });
});

it("forgets a PC that was removed and keeps the others though there is no room for one of them", async () => {
  kept.set("pc:gone", { seen: 5 });
  full = "pc:large";
  expect(await writeAll(new Map<string, unknown>([["pc:large", { seen: 7 }], ["pc:", { seen: 7 }], ["pc:gone", undefined]]), newer({ "pc:large": 7, "pc:": 7, "pc:gone": 5 }))).toBe(false);
  expect(Object.fromEntries(kept)).toEqual({ "pc:": { seen: 7 } });
});
