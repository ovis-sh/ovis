import { afterAll, beforeAll, expect, it, jest, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Agent } from "../agents/agent.ts";
import { AGENTS, agentOf } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Agents } from "../wire/v1.ts";
import { createNext, type Host } from "./index.ts";
import type { Input, Runtime } from "./runtime.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "work-there-"))), PATH = "/usr/bin:/bin", env = { HOME: process.env["HOME"], PATH: process.env["PATH"], SHELL: process.env["SHELL"] };
/** Says which program it is and what it was given, a line each. */
const SAYS = `#!/bin/sh\nprintf '%s\\n' "$0" "$@"\n`;
const program = (path: string): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, SAYS, { mode: 0o755 }); return path; };
const startable = AGENTS.filter((agent) => agent.start !== undefined), nameOf = (agent: Agent): string => agent.start!({})[0]!, NAMES = [...new Set(startable.map(nameOf))];
/** A process of this PC whose shell waits for what it runs: the shell on the other machine has the same number. Both end with their input. */
let held: Bun.Subprocess<"pipe", "ignore", "ignore">;
beforeAll(() => {
  held = Bun.spawn(["/bin/sh", "-c", "cat; :"], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
  // this PC has all of them, and a folder that the other one has not
  for (const name of NAMES) program(join(root, "here/bin", name));
  mkdirSync(join(root, "here/only-here"), { recursive: true });
  Object.assign(process.env, { HOME: join(root, "here"), PATH: `${join(root, "here/bin")}:${PATH}`, SHELL: "/bin/sh" });
});
afterAll(async () => { await held.stdin.end(); await held.exited; for (const [name, value] of Object.entries(env)) if (value === undefined) delete process.env[name]; else process.env[name] = value; rmSync(root, { recursive: true, force: true }); });

/** How that machine has a program: beside those of the system, where installers put it, where only its person's own files look, by a short name of theirs, or as nothing that could be started. */
type Way = "on its path" | "in ~/.local/bin" | "by its profile" | "by an alias" | "a function";
interface Machine { has: Partial<Record<string, Way>>; says: string; shell: string }
/** Without an agent it is a terminal alone. */
interface Begun { agent: string | null; permission: number; effort: number; model: string | undefined; folder: string }
const way = fc.constantFrom<Way>("on its path", "in ~/.local/bin", "by its profile", "by an alias", "a function"), begun: fc.Arbitrary<Begun> = fc.record({
  agent: fc.option(fc.constantFrom(...startable.map(({ id }) => id)), { freq: 8 }), permission: fc.nat({ max: 9 }), effort: fc.nat({ max: 9 }), model: fc.constantFrom(undefined, "fable"), folder: fc.constantFrom("~", "~/a shop", "~/link", "/", "~/only-here", "here"),
});
/** A machine, mostly with what is to be started there, and some others. */
const scene: fc.Arbitrary<[Machine, Begun[]]> = fc.array(begun, { minLength: 1, maxLength: 2 }).chain((all) => fc.tuple(fc.record({
  has: fc.tuple(fc.dictionary(fc.constantFrom(...NAMES), way, { maxKeys: 3 }), ...all.map(({ agent }) => fc.option(way, { freq: 5 }).map((way) => way === null || agent === null ? {} : { [nameOf(agentOf(agent)!)]: way }))).map((parts) => Object.assign({}, ...parts) as Machine["has"]),
  says: fc.constantFrom("", "Welcome to lab", "claude /nowhere/claude", "alias codex='/nowhere/codex'"), shell: fc.constantFrom(...["/bin/sh", Bun.which("bash")].filter((shell) => shell !== null)),
}), fc.constant(all)));
let count = 0;
/** The other machine, whose programs run here with its own home, and what was typed into its terminals. */
function machineOf({ has, says, shell }: Machine) {
  const home = join(root, `there-${count++}`), at = new Map<string, string>(), profile = [`echo "${says}"`, 'PATH=$PATH:"$HOME/tools"'], typed: { folder: string; command: string }[] = [], folders: string[] = [];
  mkdirSync(join(home, "a shop"), { recursive: true });
  symlinkSync(join(home, "a shop"), join(home, "link"));
  for (const [name, way] of Object.entries(has)) {
    if (way === "a function") profile.push(`${name.replaceAll("-", "_")}() { :; }`);
    else at.set(name, program(join(home, { "on its path": "bin", "in ~/.local/bin": ".local/bin", "by its profile": "tools", "by an alias": "own/bin" }[way!], name)));
    if (way === "by an alias") profile.push(`alias ${name}='~/own/bin/${name}'`);
  }
  writeFileSync(join(home, ".profile"), profile.join("\n"));
  const run = (argv: readonly string[], cwd = home) => Bun.spawnSync([...argv], { cwd, env: { HOME: home, PATH: `${join(home, "bin")}:${PATH}`, SHELL: shell, LC_ALL: "C" } });
  const runtime = {
    kind: "herdr-core", elsewhere: "lab", exec: async (argv: readonly string[]) => { const { exitCode: code, stdout: out } = run(argv); return { code, out, cut: false }; },
    read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }), screen: async () => "$ ", running: async (pane: string) => ({ folder: folders[Number(pane)]!, session: null, processes: [{ pid: held.pid, argv: ["-sh"] }] }),
    change: async ({ folder }: { folder: string }) => String(folders.push(realpathSync(folder)) - 1), type: async (pane: string, input: Input) => { typed.push({ folder: folders[Number(pane)]!, command: (input as { command: string }).command }); },
  } as unknown as Runtime;
  return { home, at, typed, folders, runtime, /** What starts there by what was typed. */ starts: (command: string): string[] => run(["/bin/sh", "-c", command]).stdout.toString().trimEnd().split("\n") };
}

it.skipIf(process.platform === "win32")("starts on another machine the agents that it has, by its own word and with the same words as here, and nothing of what this PC has (#6600)", async () => {
  jest.useFakeTimers();
  // what waits for a shell takes no time of ours
  const sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => { jest.advanceTimersByTime(Number(ms)); }), warn = spyOn(console, "warn").mockImplementation(() => {});
  const host = { usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [], adds: () => ["--of-this-pc"] } as unknown as Host;
  try {
    await fc.assert(fc.asyncProperty(scene, async ([machine, starts]) => {
      const there = machineOf(machine), next = createNext(there.runtime, join(there.home, "state-of-this-pc"), host);
      try {
        const { agents } = await (await next.fetch(new Request("http://pc/v1/agents")))!.json() as Agents;
        expect(agents.map(({ id }) => id)).toEqual(startable.filter((agent) => there.at.has(nameOf(agent))).map(({ id }) => id));
        // which models it can take only files of that machine say, and a first message would wait in one of this PC
        expect(agents.filter(({ models, first }) => models || first)).toEqual([]);
        for (const { agent: id, permission, effort, model, folder } of starts) {
          const agent = id === null ? undefined : agentOf(id)!, offered = agents.find((one) => one.id === id), pick = (all: readonly string[] | undefined, n: number): string | undefined => all?.[n % (all.length + 1)], its = { permission: pick(offered?.permissions, permission), effort: pick(offered?.efforts, effort), model };
          const path = agent && there.at.get(nameOf(agent)), before = there.typed.length, made = there.folders.length;
          const answer = (await next.fetch(new Request("http://pc/v1/layout", { method: "POST", body: JSON.stringify({ do: "new_workspace", folder, ...agent && { start: { agent: id, ...its } } }) })))!, said = await answer.text();
          // what has it ask first lies on this PC
          const goes = !["~/only-here", "here"].includes(folder) && (!agent || (path !== undefined && !agent.asks));
          expect([answer.status, said, there.folders.length - made, there.typed.length - before]).toEqual([goes ? 200 : 409, goes ? expect.any(String) : expect.stringMatching(/There is no (?:folder|place|\S+ on this PC)/), goes ? 1 : 0, goes && agent ? 1 : 0]);
          if (goes) expect(there.folders.at(-1)).toBe(realpathSync(folder.replace("~", there.home)));
          if (!goes || !agent) continue;
          expect(there.starts(there.typed.at(-1)!.command)).toEqual([path!, ...its.permission ? agent.permissions![its.permission]! : [], ...its.effort ? agent.efforts![its.effort]! : [], ...agent.start!({ ...model && { model } }).slice(1)]);
          expect(there.typed.at(-1)!.folder).toBe(there.folders.at(-1)!);
        }
      } finally { await next.stop(); }
    }), { numRuns: 60, examples: [
      [[{ has: { codex: "on its path" }, says: "", shell: "/bin/sh" }, [{ agent: "codex", permission: 0, effort: 0, model: undefined, folder: "~/a shop" }]]],
      // what has pi ask is a file, which that machine has not
      [[{ has: { pi: "on its path" }, says: "", shell: "/bin/sh" }, [{ agent: "pi", permission: 0, effort: 0, model: undefined, folder: "~" }]]],
    ] });
  } finally { sleep.mockRestore(); warn.mockRestore(); jest.useRealTimers(); }
}, 30_000);
