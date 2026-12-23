import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import * as herdr from "../herdr/client.ts";
import * as jobs from "../platform/foreground-job.ts";
import * as starts from "../platform/process-start.ts";
import { requireTerminal, terminalHolder, terminalReturned } from "./terminal-holder.ts";

// Which program below an agent has its terminal. The process trees, line modes and screens are those of Codex 0.179.0, Claude
// Code 2.1.354 and Hermes 0.21.5 on Linux, recorded 2026-12-23; `linuxTerminalChild` itself reads real ones in foreground-job.test.ts.
const RULE = "─".repeat(60);
const CLAUDE_BOX = ["● Done", "", RULE, "❯ ", RULE, "  ? for shortcuts"].join("\n");
const CODEX_BOX = ["  >_ OpenAI Codex (v0.179.0)", "", "› Ask Codex to do anything", "", "  GPT-5.5 default · /home/user/work", "  ← for agents · ? for shortcuts"].join("\n");
const CODEX_EDITOR = CODEX_BOX.replace("← for agents · ? for shortcuts", "Save and close external editor to continue.");
const WIDE = "─".repeat(80);
const HERMES_BOX = ["✦ Tip: a tip", WIDE, "❯ Draft a reply to the last email in my inbox", WIDE, " ☤ claude-opus-4.6 · ctx -- · [░░░░░░░░░░] -- · 14s"].join("\n");
const VIM = ["", "~", "~", "~", "\"/tmp/prompt.md\" 0L, 0B"].join("\n");

const info = spyOn(herdr, "paneProcessInfo");
const screen = spyOn(herdr, "paneRead");
const child = spyOn(jobs, "linuxTerminalChild");
const lines = spyOn(jobs, "takesLines");
const reads = spyOn(jobs, "readsTerminal");
const started = spyOn(starts, "processStartUpperBound");
const spies = [info, screen, child, lines, reads, started];
afterEach(() => { for (const spy of spies) spy.mockReset(); });
afterAll(() => { for (const spy of spies) spy.mockRestore(); });

interface Below { ownJob?: boolean; whole?: boolean | null; reads?: boolean; after?: number; age?: number; shows?: string }
function below({ ownJob = false, whole = false, reads: reading = false, after = 600_000, age = 60_000, shows = VIM }: Below | undefined = {}): void {
  info.mockResolvedValue({ pane_id: "p", shell_pid: 40, foreground_processes: [] });
  child.mockReturnValue({ pid: 44, birth: 9, after, tty: "/dev/pts/3", ownJob });
  lines.mockResolvedValue(whole);
  reads.mockReturnValue(reading);
  started.mockReturnValue(Date.now() - age);
  screen.mockResolvedValue({ text: shows } as never);
}

describe.skipIf(process.platform !== "linux")("terminalHolder", () => {
  it.each<[string, string, Below, boolean]>([
    ["Codex's vim", "codex", {}, true],
    ["Codex's window editor, which leaves the box drawn", "codex", { shows: CODEX_EDITOR }, true],
    ["Codex's shell with a job of its own", "codex", { ownJob: true, shows: CODEX_BOX }, true],
    ["Claude's vim", "claude", {}, true],
    ["Claude's window editor", "claude", { whole: true, shows: CLAUDE_BOX.replace("❯ ", "  Save and close the editor to continue…") }, true],
    ["Hermes's window editor, which leaves the box drawn", "hermes", { whole: true, shows: HERMES_BOX }, true],
    ["the line editor of Hermes's /prompt, which leaves the box drawn", "hermes", { reads: true, shows: HERMES_BOX }, true],
    ["nano under an agent whose box nobody reads", "nobody", { reads: true }, true],
    ["a window editor of an agent whose box nobody reads", "nobody", { whole: true }, true],
    // held for no reason, a message would be held every day
    ["a program that has the terminal from the agent's start", "claude", { reads: true, after: 3_000 }, false],
    ["the same while the terminal still takes whole lines, as an agent's does that starts", "claude", { whole: true, after: 3_000 }, false],
    ["vim under an agent whose box nobody reads", "nobody", {}, false],
    ["a helper started later that keeps the terminal beside Claude's box", "claude", { shows: CLAUDE_BOX }, false],
    ["the same beside Codex's box", "codex", { shows: CODEX_BOX }, false],
    ["the same beside Hermes's box", "hermes", { shows: HERMES_BOX }, false],
  ])("%s", async (_, agent, facts, held) => {
    below(facts);
    expect((await terminalHolder("p", agent)) !== null).toBe(held);
    const send = requireTerminal("p", agent);
    if (held) await expect(send).rejects.toMatchObject({ code: "agent_blocked", check: "terminal-held" });
    else await expect(send).resolves.toBeUndefined();
  });

  it("takes Hermes's full screen for Hermes itself, however late it came, so that an editor below it is found", async () => {
    below();
    await terminalHolder("p", "hermes");
    const owns = child.mock.calls[0]![1];
    const screenOf = (script: string) => ({ pid: 44, name: "node-MainThread", argv: ["/home/user/.hermes/tools/node/bin/node", "--expose-gc", script] });
    expect(["/home/user/.hermes/hermes-agent/ui-tui/dist/entry.js", "/home/user/work/dist/entry.js"].map((script) => owns(screenOf(script)))).toEqual([true, false]);
    child.mockClear();
    await terminalHolder("p", "claude");
    expect(child.mock.calls[0]![1](screenOf("/home/user/.hermes/hermes-agent/ui-tui/dist/entry.js"))).toBe(false);
  });

  it.each<[string, string, string, string[], boolean]>([
    ["Gemini's screen, which it starts as itself once more (0.74.1)", "gemini", "node", ["/usr/bin/node", "--max-old-space-size=94332", "/usr/bin/gemini"], true],
    ["Claude's native build under its version and title", "claude", "2.1.354", ["Claude"], true],
    ["an editor that runs in node", "gemini", "node", ["/usr/bin/node", "--no-warnings", "/usr/bin/editor", "/tmp/gemini"], false],
    ["a shell that starts one", "gemini", "sh", ["sh", "-c", "gemini"], false],
  ])("knows the agent's own program: %s", async (_, agent, name, argv, its) => {
    below();
    await terminalHolder("p", agent);
    expect(child.mock.calls[0]![1]({ pid: 44, name, argv })).toBe(its);
  });

  it("waits out a program that is gone a moment later, as the ps that Codex runs, or by the time its screen was read", async () => {
    const seen = { pid: 44, birth: 9, after: 600_000, tty: "/dev/pts/3", ownJob: false };
    below({ age: 0 });
    child.mockReturnValueOnce(seen).mockReturnValueOnce(seen).mockReturnValue(null);
    expect(await terminalHolder("p", "codex")).toBeNull();
    below();
    child.mockReturnValueOnce(seen).mockReturnValue(null);
    expect(await terminalHolder("p", "codex")).toBeNull();
    below({ age: 950 });
    expect(await terminalHolder("p", "codex")).toMatchObject({ pid: 44 });
  });

  it("does not take a runtime that did not answer for a free terminal: the send fails, and the wait looks again", async () => {
    for (const read of [info, screen]) {
      below();
      const back = terminalReturned("p", "codex");
      expect(await back()).toBe(false);
      read.mockRejectedValue(new Error("herdr did not answer"));
      await expect(requireTerminal("p", "codex")).rejects.toThrow("herdr did not answer");
      for (let look = 0; look < 3; look++) await expect(back()).rejects.toThrow("herdr did not answer");
    }
  });
  it("holds nothing where there is nothing to tell: no program, or an agent on another PC", async () => {
    below();
    child.mockReturnValue(null);
    expect(await terminalHolder("p", "codex")).toBeNull();
    below();
    expect(await terminalHolder("p", "codex", { pane_id: "p", shell_pid: 40, foreground_processes: [], other_machine: true })).toBeNull();
    expect(await terminalHolder("p", null)).toBeNull();
  });

  it("says the terminal is back at the second look in a row without the program, by when herdr has read the agent again", async () => {
    below();
    const back = terminalReturned("p", "codex"), program = { pid: 44, birth: 9, after: 600_000, tty: "/dev/pts/3", ownJob: true };
    // the box is on the screen from the first look on, but herdr can still say what it read before the program came
    screen.mockResolvedValue({ text: CODEX_BOX } as never);
    const seen: boolean[] = [];
    for (const open of [true, false, true, false, false]) {
      child.mockReturnValue(open ? program : null);
      seen.push(await back());
    }
    expect(seen).toEqual([false, false, false, false, true]);
  });
});

it("reads nothing elsewhere, where no system says what reads the terminal", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  below();
  for (const value of ["darwin", "win32"]) {
    Object.defineProperty(process, "platform", { ...platform, value });
    try { expect(await terminalHolder("p", "codex")).toBeNull(); } finally { Object.defineProperty(process, "platform", platform); }
  }
  expect(info).not.toHaveBeenCalled();
});
