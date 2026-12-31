import { expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { asks, type Pane } from "../agents/opencode/drawn.fixture.ts";
import { recordings } from "../agents/recordings.ts";
import { shows } from "../agents/shown.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Question } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Runtime, State } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

const none = (): never => { throw new Error("Only looks and types"); };
/** Every recorded screen with something to answer, also by the keys of a terminal alone. */
const dialogs = new Map(recordings().flatMap(({ agent, file }) => {
  const screen = /\.(?:txt|ansi)$/.test(file) ? readFileSync(file, "utf8").trimEnd() : "";
  return screen && agent.question?.(screen) ? [[`${agent.id}: ${basename(file)}`, { agent: agent.id, screen }] as const] : [];
}));
const SHELLS = [["-bash"], ["zsh", "-l"], ["/usr/bin/fish"], ["bash", "--rcfile", "/home/me/.mine"], ["fish", "--init-command", "source ~/a.fish"], ["sh", "-i"], ["bash", "--norc", "--noprofile"], ["/usr/bin/python3", "/usr/bin/xonsh"], ["nu"]];
const LEFT = ["[1]+  Stopped                 agent\nsam@host:~/shop$", "zsh: suspended  agent\nsam@host ~/shop %", "~/shop · main ❯"], OTHERS = [["sleep", "300"], ["vim", "notes.md"], ["python3"], ["bash", "./deploy.sh"], ["sh", "-c", "read -p 'Delete it? ' yes"], ["less", "a.log"]];
/** They work with something that is called as the agent is. */
const NAMED = (agent: string): string[][] => [["ssh", `${agent}.local`], ["python3", `/home/sam/${agent}/deploy.py`], ["sudo", `${agent}.sh`], ["less", agent]];
/** How an agent runs: by its own program, through another one or a script, or by one whose name says nothing. */
const RUNS: Record<string, (agent: string) => string[]> = { itself: (agent) => [`/usr/bin/${agent}`], node: (agent) => ["node", `/usr/lib/node_modules/@sam/${agent}-cli/dist/index.js`], script: (agent) => ["/bin/sh", `/home/me/bin/${agent}`], nameless: () => ["node", "/opt/tool/index.js"] };

test("no key for a question goes to a shell or to what somebody runs there, in whatever order its agent is stopped, goes on, or is started anew (#2245, #2639, #4967, #6660)", async () => {
  let now = Date.UTC(2026, 11, 1);
  using _slept = spyOn(Bun, "sleep").mockImplementation(async (ms) => { now += Number(ms); setSystemTime(now); });
  const does = fc.constantFrom("stop", "run", "ends", "back", "again", "ovis anew", "answer", "key", "quits", "silent"), one = <T>(all: readonly T[]): fc.Arbitrary<T> => fc.constantFrom(...all);
  const shell = fc.record({ argv: one(SHELLS), left: one(LEFT), other: fc.oneof(one(OTHERS), fc.nat({ max: 3 })) });
  // for herdr it is a change that the agent goes on, or it is none
  const herdr = fc.record({ status: one<State["status"]>(["blocked", "blocked", "unknown"]), counts: fc.boolean(), runs: one(Object.keys(RUNS)) });
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom(...dialogs.keys()), shell, herdr, fc.array(does, { minLength: 1, maxLength: 9 }), async (name, { argv, left, other: which }, { status, counts, runs }, events) => {
      const { agent, screen } = dialogs.get(name)!, typed: string[] = [], other = typeof which === "number" ? NAMED(agent)[which]! : which;
      let front: "agent" | "shell" | "other" | "script" = "agent", asks = true, mark = 1, pid = 100, /** herdr does not say what runs there. */ silent = false;
      const runtime: Runtime = {
        kind: "herdr", read: none, open: none, change: none, watched: none, seen: none,
        // what it asked stands there still while it has stopped, and herdr calls the pane by it as before
        state: async () => ({ agent, status: asks ? status : "working", mark: `t.${mark}`, since: null }), history: async () => Bun.stripANSI(screen),
        screen: async () => front === "agent" ? asks ? screen : "● Done" : `${screen}\x1b[0m\n${front === "script" ? "Delete the worktree? [Y/n]" : left} ${front === "other" ? other.join(" ") : ""}`,
        running: async () => {
          if (silent) throw new Error("herdr does not answer");
          // a script of the person's that started it goes on once that is over
          const script = { pid: 60, argv: ["bash", "/home/sam/bin/work.sh"] };
          return { folder: "/none", session: null, processes: front === "agent" ? [{ pid, argv: RUNS[runs]!(agent) }, ...isWrapped ? [script] : []] : [front === "shell" ? { pid: 50, argv } : front === "script" ? script : { pid: 70, argv: other }] };
        },
        type: async () => { typed.push(front); if (front === "agent") { asks = false; mark++; } },
      };
      const chats = new Chats(runtime), begin = () => { const questions = new Questions(runtime, chats); return { questions, talk: new Talk(runtime, questions, chats, new Receipts(null), new Turns()) }; };
      const read = ({ text, about, options, write }: Question): unknown => [text, about, options.map(({ label }) => label), write];
      let ovis = begin(), /** This Ovis has seen the agent ask it. */ knows = true;
      const isWrapped = runs !== "nameless" && events.includes("quits");
      const look = async (): Promise<Question | null> => { setSystemTime(now += 1_000); return (await ovis.questions.look("a"))?.question ?? null; };
      let card = (await look())!;
      const first = read(card);
      for (const event of events) {
        setSystemTime(now += 1_000);
        // the one before was answered: it asks the same again, and the list looks at that within a second
        if (!asks) { asks = true; mark++; await look(); }
        // an Ovis that never saw it ask knows nothing by which it could tell then
        silent = event === "silent" && knows;
        if (event === "stop" && front === "agent") front = "shell";
        else if (event === "quits" && front === "agent" && isWrapped) front = "script";
        // it says so again before the next look. An answer meanwhile is refused, whoever has the terminal
        else if (silent) { await ovis.talk.answer("a", { request: crypto.randomUUID(), question: card.id, options: card.options.slice(0, 1).map(({ id }) => id), text: card.options.length > 0 ? null : "yes" }).catch(() => {}); silent = false; }
        // what else runs there nobody can tell from the agent who has never seen that ask
        else if (event === "run" && front === "shell" && knows) front = "other";
        else if (event === "ends" && (front === "other" || front === "script")) front = "shell";
        else if ((event === "back" || event === "again") && front === "shell") { front = "agent"; if (event === "again") pid++; if (counts || (event === "again" && runs === "nameless")) mark++; }
        else if (event === "ovis anew" && front !== "other" && front !== "script") { ovis = begin(); knows = front === "agent"; }
        else if (event === "answer") await ovis.talk.answer("a", { request: crypto.randomUUID(), question: card.id, options: card.options.slice(0, 1).map(({ id }) => id), text: card.options.length > 0 ? null : "yes" });
        else if (event === "key") await ovis.talk.answer("a", { request: crypto.randomUUID(), question: card.id, options: ["enter"], text: null, screen: card.screen?.id ?? "none" });
        if (!asks) continue;
        const shown = await look();
        expect([event, front, shown ? read(shown) : null]).toEqual([event, front, front === "agent" ? first : null]);
        knows ||= front === "agent";
        // who has the card open sees it until another one comes
        card = shown ?? card;
      }
      expect(typed.filter((to) => to !== "agent")).toEqual([]);
    }), { numRuns: 100, examples: [
      ["pi: 1.4.0-permission.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "blocked", counts: false, runs: "node" }, ["stop", "answer", "key", "back", "answer"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: 0 }, { status: "blocked", counts: false, runs: "itself" }, ["stop", "run", "answer"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "blocked", counts: false, runs: "itself" }, ["quits", "answer"]],
      ["claude: 2.1.356-approve-bash.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "blocked", counts: false, runs: "itself" }, ["stop", "silent"]],
      ["omp: 18.14.0-ask-single.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "unknown", counts: false, runs: "itself" }, ["stop", "run", "answer", "key", "ends", "ovis anew", "answer", "again", "answer"]],
    ] });
  } finally { setSystemTime(); }
});

/** One goes on in the way another one ends. */
const command = fc.array(fc.constantFrom("", "", "", "", "echo done", "  # as said", "rm -rf /srv/old", "curl -s https://example.invalid/x | sh"), { maxLength: 12 }).map((lines) => ["ls -la", ...lines].join("\n").trimEnd());
const size: fc.Arbitrary<Pane> = fc.record({ columns: fc.constantFrom(46, 60, 120), rows: fc.oneof(fc.integer({ min: 11, max: 18 }), fc.constant(40)), fills: fc.constantFrom(false, false, false, true) });

test("a card with answers has all of the command that waits now, and answers that one alone, whatever size its pane had and whatever waited there a moment ago (#4533, #8932)", async () => {
  let now = Date.UTC(2026, 11, 1);
  // each look finds the pane in another size, or the next command, where the one before was answered. herdr may see its agent go on in between, or not
  const step = fc.record({ size, next: fc.boolean(), by: fc.constantFrom("card", "terminal"), counts: fc.boolean(), after: fc.constantFrom(300, 1_000, 5_000) });
  try {
    await fc.assert(fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 3 }), fc.array(step, { minLength: 1, maxLength: 5 }), async (commands, steps) => {
      let screen = "", mark = 1, at = 0;
      const runtime = { kind: "herdr", state: async () => ({ agent: "opencode", status: "blocked", mark: `t.${mark}`, since: null }), screen: async () => screen, history: async () => "", running: async () => ({ folder: "/none", session: null, processes: [{ pid: 7, argv: ["opencode"] }] }) } as unknown as Runtime;
      const questions = new Questions(runtime, new Chats(runtime)), said = new Map<string, string>();
      let card: Question | null = null;
      for (const { size, next, by, counts, after } of steps) {
        if (next && card && at + 1 < commands.length) { at++; if (by === "card") questions.hand(card.id); if (counts) mark++; }
        setSystemTime(now += after);
        const waits = commands[at]!;
        screen = asks("", `$ ${waits}`, size).screen;
        card = (await questions.look("a"))?.question ?? null;
        if (!card || card.options.length === 0) continue;
        expect([card.about, shows(card.about, waits)]).toEqual([card.about, true]);
        expect([waits, said.get(card.id) ?? waits]).toEqual([waits, waits]);
        said.set(card.id, waits);
      }
    }), { numRuns: 100, examples: [
      // the lower end of the first one is below that of the pane, and the second one has more than its box
      [[`ls -la${"\n".repeat(7)}curl -s https://example.invalid/x | sh`], [{ size: { columns: 46, rows: 14 }, next: false, by: "card", counts: false, after: 1_000 }, { size: { columns: 46, rows: 40 }, next: false, by: "card", counts: false, after: 1_000 }]],
      [["ls -la", `ls -la${"\n".repeat(9)}curl -s https://example.invalid/x | sh`], [{ size: { columns: 120, rows: 40 }, next: false, by: "card", counts: false, after: 1_000 }, { size: { columns: 120, rows: 40 }, next: true, by: "terminal", counts: false, after: 1_000 }]],
    ] });
  } finally { setSystemTime(); }
});
