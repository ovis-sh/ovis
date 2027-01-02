import { afterAll, describe, expect, it, spyOn } from "bun:test";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AGENT_CATALOG } from "../../../packages/protocol/agent-catalog.ts";
import * as herdr from "../herdr/client.ts";
import { AgentInstaller, UNINSTALL_PATH } from "./agent-catalog-install.ts";
import { removalOf } from "./agent-removal.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-removal-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const of = (id: string) => AGENT_CATALOG.find((entry) => entry.id === id)!, ELF = Buffer.from("7f454c460201", "hex");
let homes = 0;
/** A home folder, with a quote and a space in its name, and what puts a program or a link into it. */
function home() {
  const at = join(root, `o'home ${++homes}`);
  const put = (path: string, what: string | Buffer = ELF): string => { const file = join(at, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, what); chmodSync(file, 0o755); return file; };
  const link = (path: string, to: string): string => { const file = join(at, path); mkdirSync(dirname(file), { recursive: true }); symlinkSync(to, file); return file; };
  return { at, put, link, /** also a link that leads nowhere any more */ has: (path: string) => lstatSync(join(at, path), { throwIfNoEntry: false }) !== undefined };
}
const runs = (command: string): number | null => Bun.spawnSync(["/bin/sh", "-c", command], { env: { PATH: "/usr/bin:/bin" } }).exitCode;

describe.skipIf(process.platform === "win32")("how an agent is taken off this PC", () => {
  it("takes the whole program of Claude Code's own installer, and leaves its sign-in and conversations", () => {
    const its = home();
    its.put(".local/share/claude/versions/2.1.0"); its.put(".local/share/claude/versions/2.1.1");
    its.put(".claude/.credentials.json", "{}"); its.put(".claude/projects/a.jsonl", "{}"); its.put(".local/bin/other");
    const command = removalOf(of("claude"), its.link(".local/bin/claude", join(its.at, ".local/share/claude/versions/2.1.1")), "linux", its.at)!;
    expect(runs(command)).toBe(0);
    expect([".local/bin/claude", ".local/share/claude", ".claude/.credentials.json", ".claude/projects/a.jsonl", ".local/bin/other"].map(its.has)).toEqual([false, false, true, true, true]);
  });

  it("takes a program of one file by every link to it, and nothing beside it", () => {
    const its = home();
    its.put(".grok/downloads/grok-1"); its.put(".grok/auth.json", "{}"); its.link(".grok/bin/grok", "../downloads/grok-1");
    expect(runs(removalOf(of("grok"), its.link(".local/bin/grok", join(its.at, ".grok/bin/grok")), "linux", its.at)!)).toBe(0);
    expect([".local/bin/grok", ".grok/bin/grok", ".grok/downloads/grok-1", ".grok/auth.json"].map(its.has)).toEqual([false, false, false, true]);
  });

  it("takes pi's releases and leaves what stands beside them", () => {
    const its = home();
    for (const file of ["install/current-version", "install/releases/1/pi", "sessions/a", "auth.json", "bin/rg"]) its.put(`.pi/agent/${file}`, "1");
    expect(runs(removalOf(of("pi"), its.put(".pi/agent/bin/pi", "#!/bin/sh\n"), "linux", its.at)!)).toBe(0);
    expect(["install", "bin/pi", "sessions/a", "auth.json", "bin/rg"].map((file) => its.has(`.pi/agent/${file}`))).toEqual([false, false, true, true, true]);
  });

  it("asks the package manager that brought it", () => {
    const its = home(), says = (id: string, file: string) => removalOf(of(id), its.put(file, "#!/usr/bin/env node\n"), "macos", its.at), q = (path: string) => `'${join(its.at, path).replaceAll("'", `'\\''`)}'`;
    its.put("node/lib/node_modules/@openai/codex/package.json", "{}"); its.put("node/bin/npm");
    expect(says("codex", "node/lib/node_modules/@openai/codex/bin/codex.js")).toBe(`${q("node/bin/npm")} uninstall -g --prefix ${q("node")} '@openai/codex'`);
    its.put(".bun/bin/bun");
    expect(says("codex", ".bun/install/global/node_modules/@openai/codex/bin/codex.js")).toBe(`${q(".bun/bin/bun")} remove -g '@openai/codex'`);
    expect(says("claude", "other/Caskroom/claude-code/2.1/claude")).toBeNull();
    its.put("brew/bin/brew");
    expect(says("claude", "brew/Caskroom/claude-code@latest/2.1/claude")).toBe(`${q("brew/bin/brew")} uninstall --cask 'claude-code@latest'`);
    expect(says("gemini", "brew/Cellar/gemini-cli/1/libexec/lib/node_modules/@google/gemini-cli/a.js")).toBe(`${q("brew/bin/brew")} uninstall 'gemini-cli'`);
    expect(says("letta", ".local/share/uv/tools/letta/bin/letta")).toBe("uv tool uninstall 'letta'");
    // what Homebrew's node holds is no formula of the agent's: node itself stays
    its.put("brew/Cellar/node/22/lib/node_modules/@openai/codex/package.json", "{}"); mkdirSync(join(its.at, "brew/Cellar/node/22/bin"));
    expect(says("codex", "brew/Cellar/node/22/lib/node_modules/@openai/codex/a.js")).toBe(`npm uninstall -g --prefix ${q("brew/Cellar/node/22")} '@openai/codex'`);
  });

  it("leaves a package that is none of the agent's, as it may hold other tools, and knows the agent's own name there", () => {
    const its = home(), says = (id: string, name: string) => { its.put(`node/lib/node_modules/${name}/package.json`, "{}"); its.put("node/bin/npm"); return removalOf(of(id), its.put(`node/lib/node_modules/${name}/bin/it.js`, "#!/usr/bin/env node\n"), "linux", its.at); };
    its.put(".bun/bin/bun");
    expect([says("codex", "team-tools"), says("codex", "@other/codex"), removalOf(of("codex"), its.put(".bun/install/global/node_modules/team-tools/codex.js"), "linux", its.at)]).toEqual([null, null, null]);
    expect(says("claude", "@anthropic-ai/claude-code")).toEndWith(" '@anthropic-ai/claude-code'");
  });

  it("leaves the one file by which a version manager starts all of its tools", () => {
    const its = home();
    its.put(".volta/bin/volta-shim"); its.put(".local/bin/mise");
    expect(removalOf(of("codex"), its.link(".volta/bin/codex", "volta-shim"), "linux", its.at)).toBeNull();
    expect(removalOf(of("codex"), its.link(".local/share/mise/shims/codex", join(its.at, ".local/bin/mise")), "linux", its.at)).toBeNull();
  });

  it("knows nothing of what it was not shown to be: a script of the person's, one of several versions, another's file, Windows", () => {
    const its = home(), others = home();
    expect(removalOf(of("opencode"), its.put(".local/bin/opencode", "#!/bin/sh\nexec real \"$@\"\n"), "linux", its.at)).toBeNull();
    expect(removalOf(of("qwen"), its.put(".local/bin/qwen", "#!/usr/bin/env sh\nexec mine\n"), "linux", its.at)).toBeNull();
    expect(removalOf(of("devin"), its.put(".local/share/devin/cli/_versions/3/bin/devin"), "linux", its.at)).toBeNull();
    expect(removalOf(of("codex"), its.put("shop/node_modules/@openai/codex/bin/codex"), "linux", its.at)).toBeNull();
    expect(removalOf(of("agy"), its.link(".local/bin/agy", others.put("bin/agy")), "linux", its.at)).toBeNull();
    expect(removalOf(of("agy"), join(its.at, "none"), "linux", its.at)).toBeNull();
    const droid = its.put(".local/bin/droid");
    for (const platform of ["windows", null] as const) expect(removalOf(of("droid"), droid, platform, its.at)).toBeNull();
    expect(removalOf(of("droid"), droid, "linux", its.at)).not.toBeNull();
  });
});

it("types the command into a tab that says so, takes no command from a request, and opens none where it knows no way", async () => {
  const spies = [
    spyOn(herdr, "sessionSnapshot").mockImplementation(async () => ({ workspaces: [{ workspace_id: "w1" }], panes: [{ pane_id: "w1:p9" }] }) as never),
    spyOn(herdr, "paneSendText").mockImplementation(async () => undefined),
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ shell_pid: 1, foreground_processes: [{ pid: 2 }] }) as never),
  ], tab = spyOn(herdr, "tabCreate").mockImplementation(async () => ({ root_pane: { pane_id: "w1:p9" }, tab: { tab_id: "w1:t9", workspace_id: "w1" } }) as never);
  try {
    const installer = new AgentInstaller("linux", "/home/user", { removal: async ({ id }) => id === "droid" ? "rm -f -- '/home/user/droid'" : null });
    const asks = async (body: unknown, path = UNINSTALL_PATH) => { const answer = (await installer.handle(new Request(`http://127.0.0.1${path}`, { method: "POST", body: JSON.stringify(body) }), path))!; return [answer.status, await answer.json()] as [number, { error?: { code: string }; command?: string }]; };
    const code = async (...given: Parameters<typeof asks>) => { const [status, { error }] = await asks(...given); return [status, error?.code]; };
    expect(await code({ agent: "droid", command: "rm -rf /" })).toEqual([400, "unknown_field"]);
    expect(await code({ agent: "nobody" })).toEqual([400, "unknown_agent"]);
    expect(await code({ agent: "claude" })).toEqual([409, "no_uninstall_command"]);
    expect(tab).not.toHaveBeenCalled();
    expect(await asks({ agent: "droid" })).toEqual([200, { pane_id: "w1:p9", workspace_id: "w1", command: "rm -f -- '/home/user/droid'", shell: "posix" } as never]);
    expect(tab.mock.calls[0]![0]).toMatchObject({ label: "Uninstall Droid" });
    // neither twice nor while it is installed anew
    expect(await code({ agent: "droid" })).toEqual([409, "install_running"]);
    expect(await code({ agent: "droid" }, "/api/agent-catalog/install")).toEqual([409, "install_running"]);
  } finally { for (const spy of [...spies, tab]) spy.mockRestore(); }
});
