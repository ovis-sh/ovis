import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withShellHook, writeShellHooks } from "./terminal-env.ts";
import { hasTypedAgents, keepTypedAgents } from "./typed-agents.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-typed-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const ALL = { skipPermissionsInTerminals: true, claudeLaunchMode: "bypassPermissions", codexLaunchMode: "fullAccess", agentPermissions: { agy: "on" } };
const win = process.platform === "win32";

/** A home with programs that say what they were started with. */
function home(name: string) {
  const at = join(root, name), bin = join(at, "bin"), hooks = join(at, "shell");
  mkdirSync(bin, { recursive: true });
  for (const program of ["claude", "codex", "agy"]) { writeFileSync(join(bin, program), `#!/bin/sh\nprintf '<%s' ${program}; for one in "$@"; do printf '|%s' "$one"; done; echo '>'\n`); chmodSync(join(bin, program), 0o755); }
  return { at, bin, hooks };
}
/** What programs say that somebody types in a terminal as Ovis opens one. */
async function types(shell: string, { at, bin, hooks }: ReturnType<typeof home>, lines: readonly string[], between?: () => void): Promise<string[]> {
  writeShellHooks(hooks);
  const path = Bun.which(shell)!, env = withShellHook({ SHELL: path, PATH: `${bin}:/usr/bin:/bin`, HOME: at, TERM: "dumb" }, {}, hooks, false, hasTypedAgents(hooks)) as Record<string, string>;
  let said = "";
  const ready = async (mark: string): Promise<void> => { for (const until = Date.now() + 8_000; !said.includes(mark);) { if (Date.now() > until) throw new Error(`${shell} did not get to ${mark}: ${said}`); await Bun.sleep(10); } };
  const child = Bun.spawn([path, "-i"], { env, cwd: at, terminal: { cols: 200, rows: 50, data: (_, data) => { said += new TextDecoder().decode(data); } } });
  const enter = async (line: string, n: number): Promise<void> => { child.terminal!.write(`${line}; echo do''ne${n}\n`); await ready(`done${n}`); };
  await enter("true", 0);
  for (const [i, line] of lines.entries()) { if (i === lines.length - 1) between?.(); await enter(line, i + 1); }
  child.terminal!.write("exit\n");
  await child.exited;
  return [...said.matchAll(/^<(.*)>\r?$/gm)].map(([, one]) => one!);
}

describe.skipIf(win)("an agent typed in a terminal", () => {
  for (const shell of ["bash", "zsh"]) describe.skipIf(!Bun.which(shell))(shell, () => {
    it("is started with the saved permission where somebody let all of them go on unasked", async () => {
      const its = home(`${shell}-on`);
      keepTypedAgents(its.hooks, ALL);
      expect(await types(shell, its, ["claude", "codex", "agy", "claude -c", "codex 'mend the test'"])).toEqual([
        "claude|--permission-mode|bypassPermissions", "codex|--sandbox|danger-full-access|--ask-for-approval|never", "agy|--dangerously-skip-permissions",
        "claude|--permission-mode|bypassPermissions|-c", "codex|--sandbox|danger-full-access|--ask-for-approval|never|mend the test",
      ]);
    });
    it("keeps what somebody writes themselves, and a command of the agent is left alone", async () => {
      const its = home(`${shell}-own`);
      keepTypedAgents(its.hooks, ALL);
      expect(await types(shell, its, ["claude --permission-mode plan", "codex -s read-only", "codex login", "claude mcp list", "echo hi | claude"])).toEqual(["claude|--permission-mode|plan", "codex|-s|read-only", "codex|login", "claude|mcp|list", "claude"]);
    });
    it("asks again in an open terminal as soon as it is turned off", async () => {
      const its = home(`${shell}-off`);
      keepTypedAgents(its.hooks, ALL);
      expect(await types(shell, its, ["agy", "agy"], () => keepTypedAgents(its.hooks, { ...ALL, skipPermissionsInTerminals: false }))).toEqual(["agy|--dangerously-skip-permissions", "agy"]);
    });
    it("leaves an alias of the person's own as it is", async () => {
      const its = home(`${shell}-alias`);
      writeFileSync(join(its.at, `.${shell}rc`), "alias agy='agy --mine'\n");
      keepTypedAgents(its.hooks, ALL);
      expect(await types(shell, its, ["agy", "codex"])).toEqual(["agy|--mine", "codex|--sandbox|danger-full-access|--ask-for-approval|never"]);
    });
  });

  it("is told nothing where nobody turned that on, whatever Ovis starts its own with", () => {
    const { hooks } = home("never");
    for (const skipPermissionsInTerminals of [undefined, false, "true", 1]) { keepTypedAgents(hooks, { ...ALL, skipPermissionsInTerminals }); expect(hasTypedAgents(hooks)).toBe(false); }
    expect(withShellHook({ SHELL: "/bin/bash" }, {}, hooks, false, hasTypedAgents(hooks))).toEqual({ SHELL: "/bin/bash" });
  });

  it("is written for this user alone, and nothing stays as it is turned off", () => {
    const { hooks } = home("files");
    keepTypedAgents(hooks, ALL);
    for (const file of ["agents.sh", "agents/claude"]) expect(statSync(join(hooks, file)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(hooks, "agents/codex"), "utf8")).toBe("--sandbox\ndanger-full-access\n--ask-for-approval\nnever\n");
    keepTypedAgents(hooks, {});
    for (const file of ["agents.sh", "agents"]) expect(existsSync(join(hooks, file))).toBe(false);
  });
});
