/** Each agent carries out the command that was sent, or none, whatever its Enter makes of a name that it lacks (fast-check). */
import { expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DRAWINGS, drawn, isKnown } from "../agents/pastes.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { inNoTime, pane } from "./talk.fixture.ts";

/** `isAhead`: of one that is only begun it goes before the very name. `wantsWords`: alone it is only written down. */
interface Command { names: string[]; what: string; isAhead?: boolean; wantsWords?: boolean }
/** `name|other-name what it does`, by the public source of each: such as the search for another name finds. */
const all = (...rows: string[]): Command[] => rows.map((row) => { const [, names = "", what = ""] = /^(\S+) (.*)$/.exec(row)!; return { names: names.split("|"), what }; });
/** What a plugin has added, of which Ovis knows nothing. */
const LONG = "verification-before-completion-of-all", ADDED = all("frobnicate Frobs it", "sync-all Take all of it over", `${LONG} Look at it once more`);
const GROK = [...ADDED, ...all("always-approve Toggle always-approve mode (skip all permission prompts)", "new|clear Start a new session", "compact Compact conversation history", "docs|howto|guides Open How-to Guides or online Build docs", "doctor|terminal-setup|terminal-check|terminal-info Check this session and show available fixes",
  "export Export the current conversation to a file or clipboard", "tasks List background tasks, subagents, and scheduled tasks", "jump Jump to a turn in the conversation", "logout Log out and return to the login screen", "timestamps Toggle message timestamps on/off", "toggle-mouse-reporting Toggle terminal mouse reporting",
  "release-notes|changelog View release notes for the current version", "debug Toggle debug overlays", "model|m Switch the active model", "quit|exit Quit the application", "settings|config|preferences|prefs Open the settings modal", "team:ship What the team does before it ships"), { names: ["imagine"], what: "Make a picture of words", wantsWords: true }];
const OMP = [...ADDED, ...all("model|models Switch model for this session", "modelpreset Save and switch model presets", "restart Start omp anew in place", "reload-plugins Reload skills, commands and plugins", "setup|providers Open provider setup", "debug Open debug tools selector", "branch|rewind Rewind to a previous message",
  "cleanse Hand off what keeps failing", "compact Manually compact the session context", "new Start a new session", "stats Launch the local stats dashboard", "logout Logout from OAuth provider")];
const GJC = [...ADDED, { names: ["goal"], what: "Plan and track an autonomous goal", isAhead: true }, ...all("go What the person has written there", "new Start a new session", "clear Clear context while preserving this session ID", "fork Choose an earlier prompt to continue in a new session", "handoff Generate a handoff and continue in a new session", "model|models Select model (opens selector UI)", "session Show session info or delete the current session transcript/artifacts",
  "exit|quit Exit the application", "background|bg Detach UI and continue running in background", "compact Compact context and continue this session", "resume Resume a previous session", "logout Logout from OAuth provider")];
const MUSE = [...ADDED, ...all("goal Start or manage continuous work toward a goal", "model Choose model", "new|clear Clear terminal and start a fresh session", "permissions choose what Muse Code is allowed to do", "compact Summarize the conversation to free up context", "status Show how the session stands", "stop Stop all that runs in the background")];
const GEMINI = [...ADDED, ...all("clear|new Clear the screen and start a new session", "compress|summarize|compact Compresses the context by replacing it with a summary", "quit|exit Exit the cli", "stats|usage Check session stats", "tasks|bg|background Toggle background tasks view", "restore Restore a tool call", "docs Open the documentation in your browser", "model Choose the model", "auth Manage authentication", "bug-memory Write down what fills the memory")];
/**
 * What Enter does with a pasted name. `opens`: a paste opens a list, and it takes the first row of that. `completes`: it makes the best one of it, and no list shows that.
 * `plain`: it takes what stands there. `says`: the search looks into what they do as well. `isSure`: a name that it has runs by that, and its list shows the first name of each.
 * For Muse nobody has recorded it.
 */
const PROGRAMS: Readonly<Record<string, { its: Command[]; how: "opens" | "completes" | "plain" | "unknown"; says?: true; isSure?: true }>> = {
  "grok 1.0.116": { its: GROK, how: "opens" }, "omp 18.14.0": { its: OMP, how: "opens", says: true }, "omp 19.4.5": { its: OMP, how: "plain" }, "gjc 0.23.4": { its: GJC, how: "completes", says: true },
  "gemini 0.74.1": { its: GEMINI, how: "opens", isSure: true }, "muse 1.5.5": { its: MUSE, how: "unknown" }, "pi 1.4.0": { its: OMP, how: "plain" }, "omo 5.1.203": { its: OMP, how: "plain" }, "kimi 2.11.1": { its: OMP, how: "plain" },
};
/** Usual names for a command that none of them has, some that are only begun, and one for Grok that only a file here has. */
const LACKS = ["clean", "start", "test", "lint", "port", "check", "ask", "up", "bug", "save", "load", "reset", "run", "ship"], BEGUN = ["comp", "go", "logo", "New", "summ"], UNREAD = "expo";
const inOrder = (name: string, text: string): boolean => { let at = 0; for (const letter of text.toLowerCase()) if (letter === name[at]?.toLowerCase()) at++; return at >= name.length; };
/** The name as these lists show it where they have no room for all of it: Grok ends it with a sign, omp and Gemini do not. */
function shownBy(agent: string, name: string, columns: number): string {
  if (agent === "grok") { const room = Math.min(39, Math.floor((columns - 10) * 3 / 5) - 1); return name.length > room ? `${name.slice(0, room - 1)}…` : name; }
  return agent === "omp" ? name.slice(0, columns > 40 ? 30 : 33) : agent === "gemini" ? name.slice(0, Math.floor(columns / 2) - 2) : name;
}
/** By their letters in order, the very name first, then one that begins so, then any other, and last what only says so. A name of a plugin's counts without the plugin too. */
const found = (name: string, its: readonly Command[], says = false): { name: string; rank: number; of: Command }[] => its.flatMap((of) => {
  const [best] = of.names.map((one) => ({ name: one, rank: one === name || one.endsWith(`:${name}`) ? 0 : one.startsWith(name.toLowerCase()) ? of.isAhead ? -1 : 1 : inOrder(name, one) ? 2 : 9 })).sort((a, b) => a.rank - b.rank);
  return best!.rank < 9 ? [{ ...best!, of }] : says && inOrder(name, of.what) ? [{ name: of.names[0]!, rank: 3, of }] : [];
}).sort((a, b) => a.rank - b.rank);

it("has each agent carry out the command that was sent wherever it has that, and never another one that its search takes for the nearest (#8962)", async () => {
  const home = mkdtempSync(join(tmpdir(), "nearest-")), NAMES = ["HOME", "USERPROFILE"], before = NAMES.map((name) => process.env[name]);
  for (const [at, name] of [[".grok/commands", UNREAD], [".gjc/agent/commands", "go"]] as const) { mkdirSync(join(home, at), { recursive: true }); writeFileSync(join(home, at, `${name}.md`), "Do it"); }
  const sent = fc.constantFrom(...Object.entries(PROGRAMS).flatMap(([of, { its }]) => [...its.flatMap(({ names }) => names), ...LACKS, ...BEGUN, UNREAD].map((name): [string, string] => [of, name])));
  try {
    for (const name of NAMES) process.env[name] = home;
    await fc.assert(fc.asyncProperty(sent, fc.integer({ min: 40, max: 140 }), fc.integer({ min: 8, max: 45 }), fc.constantFrom("idle", "working"), fc.record({ opens: fc.boolean(), late: fc.nat(5), isElsewhere: fc.boolean() }), fc.array(fc.constantFrom("Fix the login", "/save", "Start a new session"), { maxLength: 30 }), async ([of, name], width, rows, status, { opens, late, isElsewhere }, over) => {
      const { its, how, says, isSure } = PROGRAMS[of]!, drawing = DRAWINGS.find((one) => `${one.agent} ${one.of}` === of)!, isGrok = drawing.agent === "grok", isMuse = drawing.agent === "muse", isOpen = how === "opens" || (how === "unknown" && opens);
      // nobody has recorded how a list stands under a name that is wider than its terminal, nor how Muse draws one as wide as that
      const columns = Math.max(width, isMuse ? 60 : name.length + 8);
      // at work some of them have another key, which takes no row
      fc.pre(status === "idle" || isGrok || drawing.agent === "gjc");
      // Grok's list has as many rows as there is room for over its line
      const best = found(name, its, says).map((one) => isSure && one.rank !== 0 ? { ...one, name: one.of.names[0]! } : one), offers = isOpen ? best.slice(0, isGrok ? Math.max(0, rows - 9) : undefined).map((one): [string, string] => [shownBy(drawing.agent, isMuse || isSure ? one.of.names[0]! : one.name, columns), one.of.what]) : [], view = { columns, rows, over, offers };
      fc.pre(isGrok || isKnown(drawing, view, { paste: `/${name}` }));
      // a file here says that Grok has this one: where no list shows there, nobody can tell that it has not
      fc.pre(name !== UNREAD || (isGrok && offers.length > 0));
      const isIts = its.some(({ names }) => names.includes(name)), isAdded = name.includes(":") || ADDED.some(({ names }) => names.includes(name)), isKnownFile = name !== "go" || !isElsewhere;
      // capitals make no other name of it
      const knows = its.some(({ names }) => names.includes(name.toLowerCase())) && !isAdded && isKnownFile;
      let line = "", did: string | undefined, seen = 0, looks = 0;
      const { talk, typed } = pane(drawing.agent, () => {
        for (const input of typed.slice(seen)) {
          if ("text" in input) [line, looks] = [input.text, 0];
          else if ("key" in input && line) {
            const isAlone = !/\s$/.test(line), first = how === "completes" || isOpen ? best[0] : undefined;
            if (isAlone && first?.of.wantsWords) { line += " "; continue; }
            // omp takes nothing by what that says alone
            did = first && isAlone && !(first.rank === 3 && isOpen) ? first.name : isIts ? name : "words";
            line = "";
          }
        }
        seen = typed.length;
        // what it has only written down closes that list
        return drawn(drawing, looks++ < late || /\s$/.test(line) ? { ...view, offers: [] } : view, line ? { paste: line.trimEnd() } : undefined);
      }, () => ({ status: did ? "working" : status, mark: did ? "2" : "1" }), undefined, { key: 0, look: 0, ...isElsewhere && { there: "/srv/shop" } });
      const { result } = await inNoTime(() => talk.message("p", { request: crypto.randomUUID(), text: `/${name}`, files: [], conversation: null })), [first] = best;
      // what goes on from a name that is only begun is meant by that, where a list shows it or Ovis knows of it, but not where Ovis knows of the shorter one
      const nearest = first && (first.rank === 0 || (Math.abs(first.rank) === 1 && !(isIts && knows) && (name !== UNREAD || isElsewhere))) ? first.name : undefined;
      const isBegun = first !== undefined && Math.abs(first.rank) === 1, wanted = first?.of.wantsWords ? undefined : isGrok && offers.length === 0 ? knows ? first!.name : undefined
        : offers.length > 0 ? (isMuse && knows) || (isSure && isBegun) ? first!.name : nearest : how === "completes" && isBegun && !(isIts && isKnownFile) ? first.name : isIts ? name : "words";
      expect([of, name, did, result]).toEqual([of, name, wanted, wanted === undefined ? "unclear" : "delivered"]);
    }), { numRuns: 400, examples: ([
      // the one that switches all questions off is the only one of Grok's whose name has these letters
      ["grok 1.0.116", "save"], ["grok 1.0.116", "save", { status: "working" }], ["grok 1.0.116", "save", { late: 4 }], ["grok 1.0.116", "save", { columns: 40, rows: 8, over: ["/save"] }], ["grok 1.0.116", "save", { over: ["/save"] }], ["grok 1.0.116", "quit", { rows: 8 }], ["grok 1.0.116", "frobnicate", { over: ["/save"] }],
      ["grok 1.0.116", "expo"], ["grok 1.0.116", "expo", { late: 4 }], ["grok 1.0.116", "expo", { isElsewhere: true }], ["grok 1.0.116", "ship"], ["grok 1.0.116", "team:ship", { rows: 8 }], ["grok 1.0.116", "imagine"], ["grok 1.0.116", "comp"], ...["grok 1.0.116", "omp 18.14.0", "gemini 0.74.1"].map((of) => [of, LONG, { columns: 46 }] as const), ["gjc 0.23.4", "New"], ["gjc 0.23.4", LONG], ["gjc 0.23.4", "start"], ["gjc 0.23.4", "frobnicate", { status: "working" }], ["gjc 0.23.4", "comp"], ["gjc 0.23.4", "go"], ["gjc 0.23.4", "go", { isElsewhere: true }],
      ["omp 18.14.0", "start"], ["omp 18.14.0", "port", { late: 5 }], ["omp 18.14.0", "load", { late: 5 }], ["omp 19.4.5", "frobnicate"], ["gemini 0.74.1", "start"], ["gemini 0.74.1", "bug"], ["gemini 0.74.1", "run", { late: 5 }], ["gemini 0.74.1", "compact"], ["gemini 0.74.1", "exit"], ["gemini 0.74.1", "comp"], ["gemini 0.74.1", "summ"], ["gemini 0.74.1", "New"], ["gemini 0.74.1", "frobnicate"], ["grok 1.0.116", "New", { rows: 8 }], ["muse 1.5.5", "New"], ["muse 1.5.5", "test"], ["muse 1.5.5", "test", { late: 5 }], ["muse 1.5.5", "clear"], ["muse 1.5.5", "frobnicate", { opens: false }],
    ] as const).map((one): [[string, string], number, number, string, { opens: boolean; late: number; isElsewhere: boolean }, string[]] => {
      const [of, name, { columns = 100, rows = 40, status = "idle", opens = true, late = 0, isElsewhere = false, over = [] } = {}] = one as readonly [string, string, Partial<{ columns: number; rows: number; status: string; opens: boolean; late: number; isElsewhere: boolean; over: readonly string[] }>?];
      return [[of, name], columns, rows, status, { opens, late, isElsewhere }, [...over]];
    }) });
  } finally {
    for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
    rmSync(home, { recursive: true });
  }
}, 30_000);
