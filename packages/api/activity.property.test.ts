import { Database } from "bun:sqlite";
import { afterAll, afterEach, expect, it, setSystemTime } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Pane } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";

const agy = agentOf("agy")!, root = mkdtempSync(join(tmpdir(), "activity-")), START = Date.parse("2026-12-27T16:17:48Z");
afterEach(() => { setSystemTime(); });
afterAll(() => rmSync(root, { recursive: true }));

/** How a turn of Antigravity's comes to its end, and where that is told: in a line of its record, as the last step in its database alone, or on its screen alone. */
const ENDS = {
  "answers": { line: { type: "PLANNER_RESPONSE", content: "Done." } },
  "is not let": { line: { type: "GENERIC", status: "ERROR", error: "permission check failed: user denied permission to run command" } },
  "is stopped in a command": { line: { type: "GENERIC", status: "CANCELED", content: "Step was canceled" }, stopped: true },
  "meets an error": { line: { type: "ERROR_MESSAGE", error: "Quota exceeded" }, failed: true },
  "is stopped in its answer": { step: [6, 15], stopped: true },
  "fails": { step: [3, 17], failed: true },
  "is stopped before a word": { stopped: true },
} as const satisfies Record<string, { line?: object; step?: readonly [status: number, type: number]; stopped?: true; failed?: true }>;
type End = { line?: object; step?: readonly [status: number, type: number]; stopped?: true; failed?: true };

const RULE = "─".repeat(60), STOP = "  ⎿  Interrupted · What should Antigravity CLI do instead?";
/** What stands under its line: a row of its own, which says whether it works but behind a draft, or one of the person's own in its place. */
const row = (works: boolean, own: boolean, drafts: boolean): string => own ? "READY | ~/shop | main · clean" : `${works ? "esc to cancel  " : drafts ? " ".repeat(15) : "? for shortcuts"}               auto · Gemini 4 Neon · high`;

const turn = fc.record({
  /** So many tools it uses on the way, each some time after what stands before it. */
  tools: fc.array(fc.integer({ min: 100, max: 90_000 }), { maxLength: 2 }),
  end: fc.constantFrom(...Object.keys(ENDS) as (keyof typeof ENDS)[]),
  /** How long that took, and how long nobody says anything then. */
  took: fc.integer({ min: 100, max: 90_000 }), rests: fc.integer({ min: 5_000, max: 90_000 }),
});
const story = fc.record({
  kind: fc.constantFrom("herdr" as const, "herdr-core" as const), turns: fc.array(turn, { minLength: 1, maxLength: 3 }),
  /** Whether one more turn goes on, and whether the runtime knows that: a command from before that is over may wake the agent under the same word of it. */
  goesOn: fc.constantFrom(null, "told" as const, "untold" as const),
  /** Whether a command from the last turn runs on behind it, and the runtime calls the agent working for that. */
  leaves: fc.constantFrom(false, true, "counts" as const),
  /** A menu lies over its line for some of the looks after that. */
  menu: fc.boolean(),
  /** The row is one of the person's own; somebody has begun to write by the time that the agent rests; the pane is narrow. */
  own: fc.boolean(), drafts: fc.boolean(), narrow: fc.boolean(),
  /** So long after it is so the runtime says it. */
  late: fc.integer({ min: 0, max: 900 }),
});
type Story = typeof story extends fc.Arbitrary<infer Of> ? Of : never;

let made = 0;
/** What the list tells at last of an agent to which this happened, to somebody who looks from the look `from` on: `again`, that it works, though nothing came after its rest. `looks`: how many there are. */
async function watched({ kind, turns, goesOn, own, drafts, narrow, late, leaves, menu }: Story, from: number): Promise<{ works: boolean; failed: boolean; again: boolean; looks: number }> {
  const id = `00000000-0000-4000-8000-${String(++made).padStart(12, "0")}`, home = join(root, String(made)), record = join(home, "brain", id, ".system_generated/logs/transcript_full.jsonl");
  mkdirSync(dirname(record), { recursive: true });
  mkdirSync(join(home, "conversations"));
  using store = new Database(join(home, "conversations", `${id}.db`));
  store.run("PRAGMA synchronous = OFF");
  store.run("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 15, status INTEGER NOT NULL DEFAULT 3, step_payload BLOB)");
  let time = START, index = 0, looks = 0, works = false, stopped = false, covered = false, again = false, told: { status: "working" | "idle"; since: number; mark: number } = { status: "idle", since: START, mark: 0 }, next: typeof told | undefined, left = Infinity, rests: Rests | undefined, seen: Pane | undefined;
  const screen = (): string => ["● Ran 1 command", ...stopped ? ["", narrow ? STOP.replace(" CLI", "\n     CLI") : STOP] : [], ...covered ? ["Switch model", RULE, "> 1. Gemini 4 Neon", "  2. Gemini 4 Carbon", "", "Keyboard: ↑/↓ Navigate · enter Select · esc Back"] : [RULE, drafts && !works ? "> half a thought" : ">", RULE, row(works, own, drafts)], ""].join("\n");
  const runtime = { kind, running: async () => ({ folder: home, processes: [], session: null }), screen: async () => screen(), seen: async () => kind === "herdr-core" } as unknown as Runtime, chats = new Chats(runtime);
  chats.find = async () => ({ terminal: screen(), folder: home, processes: [], agent: agy, program: undefined, chat: { record, conversation: "one", records: agy.records!, agrees: true, sure: true } });
  const asked: Promise<unknown>[] = [], activity = chats.activity.bind(chats);
  chats.activity = (...of) => {
    const told = activity(...of).then((told) => { const { words } = told; if (words) told.words = () => { const page = words(); asked.push(page); return page; }; return told; });
    asked.push(told);
    return told;
  };
  const pass = (ms: number): void => { time += ms; setSystemTime(time); if (next && time >= next.since) { told = next; next = undefined; } };
  const says = (now: "working" | "idle"): void => { const status = leaves === "counts" && index > left ? "working" : now; if (status !== (next ?? told).status) next = { status, since: time + late, mark: (next ?? told).mark + 1 }; };
  const list = async (): Promise<Pane> => (await rests!.of([{ kind: "pane", id: "p", title: "Shop", folder: home, agent: { id: "agy", name: agy.name }, status: told.status, ...kind === "herdr-core" && { since: told.since } }], new Map([["p", String(told.mark)]])))[0]!;
  const look = async (): Promise<void> => {
    if (looks++ < from) return;
    rests ??= new Rests(runtime, chats);
    await list();
    while (asked.length > 0) {
      await Promise.allSettled(asked.splice(0));
      // what follows in the look itself waits for nothing outside
      await new Promise((done) => { setImmediate(done); });
    }
    seen = await list();
  };
  const add = (line: object): void => {
    store.run("INSERT INTO steps (idx) VALUES (?)", [index]);
    appendFileSync(record, `${JSON.stringify({ step_index: index++, status: "DONE", created_at: new Date(time).toISOString(), ...line })}\n`);
  };
  const calls = (): void => add({ type: "PLANNER_RESPONSE", tool_calls: [{ name: "run_command", args: { CommandLine: "make" } }] });
  for (const [nth, { tools, end, took, rests }] of turns.entries()) {
    add({ type: "USER_INPUT", content: "<USER_REQUEST>\nGo\n</USER_REQUEST>" });
    works = true;
    stopped = false;
    says("working");
    await look();
    if ((leaves || goesOn === "untold") && nth === turns.length - 1) { calls(); left = index; add({ type: "GENERIC", status: "RUNNING", content: "Tool is running as a background task with task id: a/task-1" }); }
    for (const ms of tools) { pass(ms); calls(); await look(); pass(ms); add({ type: "GENERIC", content: "ran" }); await look(); }
    const how: End = ENDS[end];
    if (how.line && "type" in how.line && how.line.type === "GENERIC") { pass(took); calls(); }
    pass(took);
    if (how.line) add(how.line);
    if (how.step) store.run("INSERT INTO steps (idx, status, step_type) VALUES (?, ?, ?)", [index++, ...how.step]);
    works = false;
    stopped = how.stopped === true;
    says("idle");
    await look();
    pass(rests);
    await look();
  }
  if (goesOn) {
    add(goesOn === "told" ? { type: "USER_INPUT", content: "And on" } : { type: "SYSTEM_MESSAGE", source: "SYSTEM", content: '[Message] sender=a/task-1 content=Task id "a/task-1" finished with result:\nCommand exited with code 0.' });
    works = true;
    stopped = false;
    if (goesOn === "told") says("working");
    await look();
    pass(1_500);
    calls();
  }
  for (const [nth, ms] of [1_000, 2_000, 2_000, 60_000, 3_600_000, 2_000].entries()) {
    const rested = seen !== undefined && seen.status !== "working";
    covered = menu && (nth === 1 || nth === 2);
    pass(ms);
    await look();
    again ||= !goesOn && rested && seen?.status === "working";
  }
  return { works: seen!.status === "working", failed: seen!.failed === true, again, looks };
}

it("tells whether Antigravity works by what has become of its turn, and not by when somebody began to look (#6739, #5009, #6713, #6828)", async () => {
  await fc.assert(fc.asyncProperty(story, fc.array(fc.nat(), { minLength: 1, maxLength: 2 }), async (story, later) => {
    const { looks, ...first } = await watched(story, 0), end: End = ENDS[story.turns.at(-1)!.end], now = { works: story.goesOn !== null, failed: !story.goesOn && end.failed === true, again: false };
    expect(first).toEqual(now);
    // whoever opens Ovis only after the end sees the same as one who was there
    for (const from of [looks - 6, ...later.map((from) => from % (looks - 5))]) {
      const { looks: _looks, ...told } = await watched(story, from);
      expect({ from, ...told }).toEqual({ from, ...now });
    }
  }), { numRuns: 60, examples: [
    [{ kind: "herdr", turns: [{ tools: [], end: "is stopped before a word", took: 2_000, rests: 5_000 }], goesOn: null, leaves: false, menu: false, own: false, drafts: false, narrow: false, late: 0 }, [0]],
    [{ kind: "herdr", turns: [{ tools: [2_000], end: "fails", took: 2_000, rests: 5_000 }], goesOn: null, leaves: false, menu: false, own: false, drafts: false, narrow: false, late: 0 }, [0]],
    [{ kind: "herdr-core", turns: [{ tools: [2_000], end: "is stopped before a word", took: 2_000, rests: 5_000 }], goesOn: null, leaves: "counts", menu: false, own: false, drafts: false, narrow: false, late: 0 }, [0]],
  ] });
});
