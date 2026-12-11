import { describe, expect, it, onTestFinished } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { herdrRpc, ping, sessionSnapshot, workspaceCreate, worktreeCreate } from "../apps/host/herdr/client.ts";
import { DEFAULT_TEST_SESSION } from "../packages/hc/test-session.ts";
import { committedRepo } from "./test-git.ts";

const answers = (socket: string): Promise<boolean> => ping(socket).then(() => true, () => false);
const pluginIds = async (socket: string): Promise<string[]> =>
  (await herdrRpc<{ plugins: { plugin_id: string }[] }>("plugin.list", {}, socket)).plugins.map((entry) => entry.plugin_id);

/**
 * A user's config folder with one installed plugin whose startup hook leaves a file, and a fresh run's environment
 * with it as XDG_CONFIG_HOME. The session's herdr is stopped and the folder removed after the test; a herdr that
 * does not stop keeps its folder, and the test fails naming it.
 */
function userWithPlugin(installed = true, named: string | null = "plugins") {
  // a short root: the session socket lives under it (104 bytes on macOS, 108 on Linux)
  const root = mkdtempSync(join("/tmp", "herdr-test-plugins-"));
  const user = join(root, "config");
  const plugin = join(root, "plugin");
  const ran = join(root, "startup-ran");
  // null: the session a run uses when it names none
  const session = named ?? DEFAULT_TEST_SESSION;
  const socket = join(user, "herdr", "sessions", session, "herdr.sock");
  const herdr = Bun.which(process.env["OVIS_HERDR_BIN"] || "herdr")!;
  const env: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !/^(HERDR_|OVIS_TEST_USER_)/.test(entry[0]))),
    XDG_CONFIG_HOME: user, XDG_STATE_HOME: join(root, "state"), OVIS_HERDR_BIN: herdr, ...(named === null ? {} : { HERDR_TEST_SESSION: named }),
  };
  const stop = () => Bun.spawnSync([herdr, "--session", session, "server", "stop"], { env, stdout: "pipe", stderr: "pipe" });
  onTestFinished(async () => {
    if (await answers(socket) && stop().exitCode !== 0) throw new Error(`the test herdr at ${socket} did not stop; ${root} is kept`);
    rmSync(root, { recursive: true, force: true });
  });
  if (installed) {
    mkdirSync(plugin);
    writeFileSync(join(plugin, "herdr-plugin.toml"), [
      'id = "example.user-plugin"', 'name = "User plugin"', 'version = "0.0.0"', 'min_herdr_version = "0.9.0"', 'platforms = ["linux", "macos"]',
      "[[startup]]", `command = ${JSON.stringify(["sh", "-c", `: > '${ran}'`])}`, "",
    ].join("\n"));
    const linked = Bun.spawnSync([herdr, "plugin", "link", plugin], { env, stdout: "pipe", stderr: "pipe" });
    if (linked.exitCode !== 0) throw new Error(`herdr plugin link failed: ${linked.stderr}`);
  }
  // what every test run does first: the preload starts the session's herdr, which outlives it
  const preload = () => {
    const started = Bun.spawnSync([process.execPath, join(import.meta.dir, "test-herdr.ts")], { env, cwd: root, stdout: "pipe", stderr: "pipe" });
    if (started.exitCode !== 0) throw new Error(`scripts/test-herdr.ts failed: ${started.stderr}`);
  };
  const stopped = async () => {
    expect(stop().exitCode).toBe(0);
    for (const deadline = Date.now() + 10_000; await answers(socket);) {
      if (Date.now() > deadline) throw new Error(`the test herdr at ${socket} did not stop`);
      await Bun.sleep(50);
    }
  };
  return { root, herdr, env, session, socket, ran, stopped, preload };
}

// herdr runs every plugin the user installed (its plugins.json) in each server it starts: an installed Ovis's
// startup hook would start the user's own Ovis from inside the test session. A unit run starts no herdr.
describe.skipIf(process.platform === "win32" || process.env["HERDR_TEST_MODE"] === "unit")("the test herdr", () => {
  it("runs none of the user's installed plugins, and stops as its session", async () => {
    const { socket, ran, stopped, preload } = userWithPlugin();
    preload();
    expect(await pluginIds(socket)).toEqual([]);
    expect(existsSync(ran)).toBe(false);
    // the documented way to stop it, `herdr --session <name> server stop`, still reaches it
    await stopped();
  }, 30_000);

  it("replaces a session herdr that an older checkout started with the user's plugins after a run of this one", async () => {
    const { herdr, env, session, socket, stopped, preload } = userWithPlugin();
    preload();
    await stopped();
    const older = Bun.spawn([herdr, "--session", session, "server"], { env, stdout: "ignore", stderr: "ignore" });
    onTestFinished(() => older.kill());
    for (const deadline = Date.now() + 10_000; !(await answers(socket));) {
      if (Date.now() > deadline) throw new Error(`the older checkout's herdr at ${socket} did not start`);
      await Bun.sleep(50);
    }
    expect(await pluginIds(socket)).toEqual(["example.user-plugin"]);

    preload();
    expect(await pluginIds(socket)).toEqual([]);
    expect(await older.exited).toBe(0);
  }, 30_000);

  it("leaves a server at the session path older checkouts use alone, and starts its own at the versioned one", async () => {
    const { herdr, env, socket, preload } = userWithPlugin(false, null);
    // an older checkout's test herdr, still in use by that checkout's runs: its ownership cannot be told from here
    const old = join(dirname(dirname(socket)), "ovis-test", "herdr.sock");
    const older = Bun.spawn([herdr, "--session", "ovis-test", "server"], { env, stdout: "ignore", stderr: "ignore" });
    onTestFinished(() => older.kill());
    for (const deadline = Date.now() + 10_000; !(await answers(old));) {
      if (Date.now() > deadline) throw new Error(`the older checkout's herdr at ${old} did not start`);
      await Bun.sleep(50);
    }

    // what a stop and a start in its place would lose: a workspace the older checkout's run has open there
    const open = (await workspaceCreate({ cwd: dirname(socket), label: "ovis-test-older-run" }, old)).workspace.workspace_id;

    preload();
    const left = (await sessionSnapshot(old)).workspaces.map((workspace) => workspace.workspace_id);
    expect({ kept: left.includes(open), ours: await answers(socket) }).toEqual({ kept: true, ours: true });
  }, 30_000);

  it("starts the versioned session's herdr with the tests' git config, so its git runs none of the account's hooks", async () => {
    const { root, env, socket, preload } = userWithPlugin(false, null);
    // the account's git config: a post-checkout hook that leaves a file, which `git worktree add` runs
    const home = join(root, "home"), hooks = join(home, "hooks"), hooked = join(root, "hook-ran");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "post-checkout"), `#!/bin/sh\n: > '${hooked}'\n`, { mode: 0o755 });
    writeFileSync(join(home, ".gitconfig"), `[core]\n\thooksPath = ${hooks}\n`);
    env["HOME"] = home;
    preload();

    const { repo } = committedRepo("ovis-session-git-");
    onTestFinished(() => rmSync(repo, { recursive: true, force: true }));
    const workspace = await workspaceCreate({ cwd: repo, label: "ovis-test-session-git" }, socket);
    const checkout = join(root, "checkout");
    await worktreeCreate({ workspaceId: workspace.workspace.workspace_id, branch: "ovis-test-session-git", path: checkout }, socket);
    expect({ checkout: existsSync(join(checkout, "README.md")), hook: existsSync(hooked) }).toEqual({ checkout: true, hook: false });
  }, 30_000);
});
