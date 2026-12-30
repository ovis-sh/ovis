import { expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { recordings } from "../agents/recordings.ts";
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
/** How an agent runs: by its own program, through another one or a script, or by one whose name says nothing. */
const RUNS: Record<string, (agent: string) => string[]> = { itself: (agent) => [`/usr/bin/${agent}`], node: (agent) => ["node", `/usr/lib/node_modules/@sam/${agent}-cli/dist/index.js`], script: (agent) => ["/bin/sh", `/home/me/bin/${agent}`], nameless: () => ["node", "/opt/tool/index.js"] };

test("no key for a question goes to a shell or to what somebody runs there, in whatever order its agent is stopped, goes on, or is started anew (#2245, #2639, #4967, #6660)", async () => {
  let now = Date.UTC(2026, 11, 1);
  using _slept = spyOn(Bun, "sleep").mockImplementation(async (ms) => { now += Number(ms); setSystemTime(now); });
  const does = fc.constantFrom("stop", "run", "ends", "back", "again", "ovis anew", "answer", "key"), one = <T>(all: readonly T[]): fc.Arbitrary<T> => fc.constantFrom(...all);
  const shell = fc.record({ argv: one(SHELLS), left: one(LEFT), other: one(OTHERS) });
  // for herdr it is a change that the agent goes on, or it is none
  const herdr = fc.record({ status: one<State["status"]>(["blocked", "blocked", "unknown"]), counts: fc.boolean(), runs: one(Object.keys(RUNS)) });
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom(...dialogs.keys()), shell, herdr, fc.array(does, { minLength: 1, maxLength: 9 }), async (name, { argv, left, other }, { status, counts, runs }, events) => {
      const { agent, screen } = dialogs.get(name)!, typed: string[] = [];
      let front: "agent" | "shell" | "other" = "agent", asks = true, mark = 1, pid = 100;
      const runtime: Runtime = {
        kind: "herdr", read: none, open: none, change: none, watched: none, seen: none,
        // what it asked stands there still while it has stopped, and herdr calls the pane by it as before
        state: async () => ({ agent, status: asks ? status : "working", mark: `t.${mark}`, since: null }), history: async () => Bun.stripANSI(screen),
        screen: async () => front === "agent" ? asks ? screen : "● Done" : `${screen}\x1b[0m\n${left} ${front === "other" ? other.join(" ") : ""}`,
        running: async () => ({ folder: "/none", session: null, processes: [front === "agent" ? { pid, argv: RUNS[runs]!(agent) } : front === "shell" ? { pid: 50, argv } : { pid: 70, argv: other }] }),
        type: async () => { typed.push(front); if (front === "agent") { asks = false; mark++; } },
      };
      const chats = new Chats(runtime), begin = () => { const questions = new Questions(runtime, chats); return { questions, talk: new Talk(runtime, questions, chats, new Receipts(null), new Turns()) }; };
      const read = ({ text, about, options, write }: Question): unknown => [text, about, options.map(({ label }) => label), write];
      let ovis = begin(), /** This Ovis has seen the agent ask it. */ knows = true;
      const look = async (): Promise<Question | null> => { setSystemTime(now += 1_000); return (await ovis.questions.look("a"))?.question ?? null; };
      let card = (await look())!;
      const first = read(card);
      for (const event of events) {
        setSystemTime(now += 1_000);
        // the one before was answered: it asks the same again, and the list looks at that within a second
        if (!asks) { asks = true; mark++; await look(); }
        if (event === "stop" && front === "agent") front = "shell";
        // what else runs there nobody can tell from the agent who has never seen that ask
        else if (event === "run" && front === "shell" && knows) front = "other";
        else if (event === "ends" && front === "other") front = "shell";
        else if ((event === "back" || event === "again") && front === "shell") { front = "agent"; if (event === "again") pid++; if (counts || (event === "again" && runs === "nameless")) mark++; }
        else if (event === "ovis anew" && front !== "other") { ovis = begin(); knows = front === "agent"; }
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
      ["omp: 18.14.0-ask-single.txt", { argv: ["-bash"], left: LEFT[0]!, other: OTHERS[0]! }, { status: "unknown", counts: false, runs: "itself" }, ["stop", "run", "answer", "key", "ends", "ovis anew", "answer", "again", "answer"]],
    ] });
  } finally { setSystemTime(); }
});
