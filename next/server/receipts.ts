import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Receipt } from "../protocol/v1.ts";

type Without<Kind, Key extends string> = Kind extends unknown ? Omit<Kind, Key> : never;
/** What became of a request. */
export type Result = Without<Receipt, "request">;

/** About a month of a busy PC: a phone may ask again after days in a drawer. */
const KEPT = 10_000;

/**
 * What became of each answer and message, by its request, so that one tap types once however often it is sent. A request
 * is written down before anything is typed for it, and again with its result. One without a result was cut off when Ovis
 * ended: nobody knows whether it was typed, and it is not typed again.
 */
export class Receipts {
  #known = new Map<string, Promise<Receipt>>();
  #lines = 0;
  /** What ends a line that a crash cut, before the next is written. */
  #end = "";

  /** `file` null keeps them only while this runs. */
  constructor(private readonly file: string | null) {
    let text = "";
    if (file) try { text = readFileSync(file, "utf8"); } catch { /* the first start */ }
    if (text && !text.endsWith("\n")) this.#end = "\n";
    const lines = text.split("\n").filter(Boolean);
    for (const line of lines) {
      try {
        const receipt = JSON.parse(line) as Receipt | { request: string };
        this.#keep(receipt.request, Promise.resolve("result" in receipt ? receipt : { ...receipt, result: "unclear" }));
      } catch { /* that line */ }
    }
    this.#lines = lines.length;
  }

  /** What became of `request` when it came first, or what `act` makes of it now. */
  once(request: string, act: () => Promise<Result>): Promise<Receipt> {
    const known = this.#known.get(request);
    if (known) return known;
    const receipt = this.#act(request, act);
    this.#keep(request, receipt);
    return receipt;
  }

  async #act(request: string, act: () => Promise<Result>): Promise<Receipt> {
    // what cannot be written down is not typed: it could be typed again after a restart
    try { this.#write({ request }); } catch { return { request, result: "refused", why: "failed" }; }
    const receipt = { request, ...await act() } as Receipt;
    try { this.#write(receipt); } catch { /* it stands there as begun, and that is `unclear` */ }
    return receipt;
  }

  #keep(request: string, receipt: Promise<Receipt>): void {
    this.#known.delete(request);
    this.#known.set(request, receipt);
    if (this.#known.size > KEPT) this.#known.delete(this.#known.keys().next().value!);
  }

  #write(line: Receipt | { request: string }): void {
    if (!this.file) return;
    appendFileSync(this.file, `${this.#end}${JSON.stringify(line)}\n`, { mode: 0o600 });
    this.#end = "";
    if (++this.#lines <= 4 * KEPT) return;
    const kept = readFileSync(this.file, "utf8").split("\n").slice(-2 * KEPT);
    writeFileSync(`${this.file}.new`, kept.join("\n"), { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file);
    this.#lines = kept.length;
  }
}
