import { expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Receipts, type Result } from "./receipts.ts";

it("acts once for a request, also after a restart, and not at all for one a crash cut off", async () => {
  const folder = mkdtempSync(join(tmpdir(), "receipts-"));
  try {
    const file = join(folder, "requests.jsonl");
    let acts = 0;
    const act = async (): Promise<Result> => { acts++; await Bun.sleep(1); return { result: "gone", now: null }; };
    const first = new Receipts(file);
    const gone = { request: "a", result: "gone", now: null } as const;
    expect(await Promise.all([first.once("a", act), first.once("a", act)])).toEqual([gone, gone]);
    // Ovis ends while it types
    void first.once("b", () => new Promise(() => {}));
    appendFileSync(file, '{"request":"c');
    const second = new Receipts(file);
    expect([await second.once("a", act), await second.once("b", act)]).toEqual([gone, { request: "b", result: "unclear" }]);
    expect(acts).toBe(1);
    // cut off before it was written down whole, so before anything was typed for it
    const cut = { ...gone, request: "c" };
    expect([await second.once("c", act), await new Receipts(file).once("c", act), acts]).toEqual([cut, cut, 2]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("types nothing while it cannot read what was kept, or write it down", async () => {
  let acts = 0;
  for (const file of ["/dev/null/requests.jsonl", "/nowhere/requests.jsonl"]) {
    expect(await new Receipts(file).once("a", async () => { acts++; return { result: "delivered" }; })).toEqual({ request: "a", result: "refused", why: "failed" });
  }
  expect(acts).toBe(0);
});
