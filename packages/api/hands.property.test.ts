import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Status } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";
import { type Handed, Hands } from "./hands.ts";
import type { Runtime } from "./runtime.ts";

const all = realpathSync(mkdtempSync(join(tmpdir(), "hands-"))), home = join(all, "collie"), shop = join(all, "shop");
for (const folder of [home, shop]) mkdirSync(folder);
afterAll(() => rmSync(all, { recursive: true }));

/** One turn, counted in looks: what the runtime says of the agent while it works, once it was seen to, and at rest; and so much later its record says that it is over. */
const turn = fc.record({ works: fc.array(fc.constantFrom<Status>("working", "unknown", "blocked"), { maxLength: 4 }), rests: fc.constantFrom<Status>("done", "idle", "unknown"), noted: fc.nat({ max: 2 }) });

let made = 0;
it("tells once of each turn of work that was handed on that it is done, by its record where the runtime knows nothing of it, and never while it goes on (#5444)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(turn, { minLength: 1, maxLength: 3 }), async (turns) => {
    const now: { status: Status; over: boolean } = { status: "working", over: false }, said: string[] = [], record = join(all, `${++made}.jsonl`);
    let handed: readonly Handed[] = [], number = 0;
    const hands = new Hands({ read: async () => ({ panes: [{ id: "w", term: "t", status: now.status, agent: { id: "codex" } }] }) } as unknown as Runtime, { last: async (_: string, work: boolean) => ({ entries: [{ type: "text", text: "There." }], ...work && now.over && { over: true } }) } as unknown as Pick<Chats, "last">, {
      home, beside: all, closed: [], atWork: () => handed.filter(({ works, gone }) => works && !gone).length, session: () => "one", record: async () => record, isFree: () => true, handed: () => handed, keep: (next) => { handed = next; return true; }, note: (next) => { handed = next; },
      number: () => `${++number}`.padStart(16, "0"), say: async (text) => { said.push(text); appendFileSync(record, `${JSON.stringify({ content: text })}\n`); return true; },
    });
    hands.starts = async () => ({ pane: "w", term: "t", told: true });
    await hands.take({ name: "Homepage", agent: "codex", folder: shop, work: "Make two drafts" });
    const looks = async (status: Status, over: boolean): Promise<number> => { Object.assign(now, { status, over }); await hands.look(); return said.length; };
    for (const [before, { works, rests, noted }] of turns.entries()) {
      for (const status of ["working", ...works] as const) expect(await looks(status, false)).toBe(before);
      // the runtime's own word is enough
      for (let look = 0; look < 4; look++) expect(await looks(rests, look >= noted)).toBe(rests === "unknown" && look < noted ? before : before + 1);
    }
    expect(said.filter((text) => text.includes("is done, in"))).toHaveLength(turns.length);
  }), { numRuns: 100, examples: [[[{ works: [], rests: "unknown", noted: 0 }]], [[{ works: ["unknown"], rests: "unknown", noted: 1 }, { works: ["unknown"], rests: "unknown", noted: 2 }]]] });
});
