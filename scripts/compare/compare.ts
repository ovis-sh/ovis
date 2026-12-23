#!/usr/bin/env bun
/**
 * One input, what the old Ovis makes of it, what the new one makes of it, and the difference, both in the new one's words:
 *
 *   bun run check run -- bun scripts/compare/compare.ts                      on a made-up PC: the list, a question, a
 *                                                                            chat, and answers and messages with every
 *                                                                            byte that was typed for them
 *   bun scripts/compare/compare.ts http://127.0.0.1:7317 [pane]              on a running Ovis, with its OVIS_TOKEN if
 *                                                                            it has one: only what reads, so nothing
 *                                                                            is typed there
 *
 * Ends with 1 when something differs. What the new Ovis does not have yet is said, and is no difference.
 */
import { Missing, newOvis, oldOvis, type Ask, type Ovis } from "./ovis.ts";

/** Where two values differ, each as `where: old → new`. */
function differences(before: unknown, after: unknown, at = ""): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (typeof before === "object" && typeof after === "object" && before !== null && after !== null && Array.isArray(before) === Array.isArray(after)) {
    const [a, b] = [before as Record<string, unknown>, after as Record<string, unknown>];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((name) => differences(a[name], b[name], at ? `${at}.${name}` : name));
  }
  return [`${at || "all"}: ${JSON.stringify(before) ?? "nothing"} → ${JSON.stringify(after) ?? "nothing"}`];
}

interface Compared { what: string; before: unknown; after: unknown; differs: string[]; missing: boolean }

async function compare(what: string, before: () => Promise<unknown>, after: () => Promise<unknown>): Promise<Compared> {
  const old = await before();
  try {
    const now = await after();
    return { what, before: old, after: now, differs: differences(old, now), missing: false };
  } catch (error) {
    if (!(error instanceof Missing)) throw error;
    return { what, before: old, after: undefined, differs: [], missing: true };
  }
}

async function until(done: () => boolean | Promise<boolean>, patience: number): Promise<void> {
  const deadline = Date.now() + patience;
  while (!await done()) {
    if (Date.now() > deadline) throw new Error("The made-up PC never came to rest");
    await Bun.sleep(25);
  }
}

/** What reads and changes nothing. */
export async function compareReads(before: Ovis, after: Ovis, pane: string): Promise<Compared[]> {
  return [
    await compare("the list", () => before.list(), () => after.list()),
    await compare("the question", () => before.question(pane), () => after.question(pane)),
    await compare("the chat", () => before.chat(pane), () => after.chat(pane)),
  ];
}

/** Everything, on made-up PCs: for what types, each Ovis gets one of its own. */
async function compareAll(): Promise<Compared[]> {
  const { openPc } = await import("../old-clients/visit.ts");
  const on = async <T>(asks: boolean, run: (sides: { before: Ovis; after: Ovis; pane: string; typed: () => string[] }) => Promise<T>): Promise<T> => {
    const pc = await openPc();
    const ask: Ask = (path, init) => fetch(`${pc.origin}${path}`, init);
    const before = oldOvis(ask, pc.origin);
    try {
      // Claude takes a message once Ovis has seen it at rest
      const atRest = async (): Promise<boolean> => JSON.stringify(await before.list()).includes('"idle"');
      if (asks) await pc.need("prompt");
      else await until(atRest, 15_000);
      return await run({ before, after: newOvis(ask), pane: pc.world.names.claude, typed: () => pc.world.typed() });
    } finally { await pc.stop(); }
  };
  const act = (what: string, asks: boolean, act: (ovis: Ovis, pane: string) => Promise<string>): Promise<Compared> => {
    const side = (which: "before" | "after") => () => on(asks, async (sides) => {
      const result = await act(sides[which], sides.pane);
      // the program writes down what is typed a moment after the receipt: read once nothing more came for half a second
      let [pieces, since] = [-1, 0];
      await until(() => {
        const now = sides.typed().length;
        if (now !== pieces) [pieces, since] = [now, Date.now()];
        return Date.now() - since > 500;
      }, 10_000);
      return { result, typed: sides.typed().join("") };
    });
    return compare(what, side("before"), side("after"));
  };
  return [
    ...await on(true, async ({ before, after, pane }) => await compareReads(before, after, pane)),
    await act("the first option", true, (ovis, pane) => ovis.answer(pane, 0)),
    await act("the last option", true, (ovis, pane) => ovis.answer(pane, 2)),
    await act("an answer when nothing is asked", false, (ovis, pane) => ovis.answer(pane, 0)),
    await act("a message", false, (ovis, pane) => ovis.message(pane, "Try it twice")),
    await act("a message of two lines", false, (ovis, pane) => ovis.message(pane, "Try it twice\nthen tell me")),
    await act("a message while a question waits", true, (ovis, pane) => ovis.message(pane, "Try it twice")),
  ];
}

if (import.meta.main) {
  const [origin, pane = ""] = process.argv.slice(2);
  let results: Compared[];
  if (origin === undefined) {
    await import("../test-herdr.ts");
    results = await compareAll();
  } else {
    const token = process.env["OVIS_TOKEN"];
    const ask: Ask = (path, init) => fetch(`${origin}${path}`, { ...init, headers: { ...init?.headers as Record<string, string>, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    results = await compareReads(oldOvis(ask, origin), newOvis(ask), pane);
  }
  for (const { what, before, after, differs, missing } of results) {
    console.log(`\n── ${what}: ${missing ? "the new Ovis does not have it yet" : differs.length === 0 ? "the same" : `${differs.length} differences`}`);
    console.log(`old  ${JSON.stringify(before)}`);
    if (!missing) console.log(`new  ${JSON.stringify(after)}`);
    for (const line of differs) console.log(`  ${line}`);
  }
  process.exit(results.some(({ differs }) => differs.length > 0) ? 1 : 0);
}
