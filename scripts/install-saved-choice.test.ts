import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { settledPort } from "../apps/cli/plugin-port.ts";
import { readSavedRuntime } from "../apps/host/herdr-core/runtime-file.ts";
import { defaultStateDir } from "../apps/host/platform/update-state.ts";
import { installerSandbox, type Pc } from "./install-sh.test-helpers.ts";

/**
 * install.sh's record of herdr-core on a PC it set up on it: the choice Settings > Runtime saves (runtime-<port>.json in
 * the server's state folder), which every server reads before its own pick and which never locks the runtime.
 */

const { pc, sh, cleanup } = installerSandbox(["say", "fail", "core_dirs", "saved_setting", "choice_place", "save_choice_file", "save_core_choice", "core_choice_read", "check_core_choice"], "ovis-install-choice-");
afterAll(cleanup);

type Fixture = (at: Pc) => { env?: Record<string, string>; settings?: string; state?: (dir: string) => void };

/** the folder and port as the shell settles them, and as the server's own code does with the same settings and env */
function places(setup: Fixture) {
  const at = pc();
  const { env = {}, settings = "", state } = setup(at);
  const config = join(at.home, ".config", "ovis");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "env"), settings);
  const run = { ...at.env, ...env };
  const files = Object.fromEntries(settings.split("\n").filter((line) => line.includes("=")).map((line) => line.split("=", 2) as [string, string]));
  // apps/cli/plugin.ts: the settings files over the environment; homedir() is this HOME's
  const merged: Record<string, string> = { ...run, ...files };
  const server = { ...merged, XDG_CONFIG_HOME: merged["XDG_CONFIG_HOME"] || join(at.home, ".config") };
  const dir = defaultStateDir(server);
  state?.(dir);
  const shell = sh(`choice_place; echo "PLACE $choice_dir $choice_port"`, run).out;
  return { shell: /PLACE (\S+) (\S+)/.exec(shell)?.slice(1).join(" "), server: `${dir} ${settledPort(server)}` };
}

describe("choice_place", () => {
  it("is the state folder and port the server reads its saved runtime from", () => {
    const fixtures: [string, Fixture][] = [
      ["a fresh PC", () => ({})],
      ["XDG_CONFIG_HOME", ({ home }) => ({ env: { XDG_CONFIG_HOME: join(home, "xdg") } })],
      ["OVIS_STATE_DIR in the settings", ({ home }) => ({ settings: `OVIS_STATE_DIR=${join(home, "st")}\n` })],
      ["OVIS_STATE_DIR in the environment", ({ home }) => ({ env: { OVIS_STATE_DIR: join(home, "st2") } })],
      ["PORT in the settings over the environment's", () => ({ settings: "PORT=7400\n", env: { PORT: "7500" } })],
      ["PORT in the environment", () => ({ env: { PORT: "7500" } })],
      ["the port an earlier start kept", () => ({ state: (dir) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "plugin-port"), "17317\n"); } })],
    ];
    for (const [name, setup] of fixtures) {
      const { shell, server } = places(setup);
      expect({ name, place: shell }).toEqual({ name, place: server });
    }
  });
});

describe("save_core_choice", () => {
  const stateOf = (home: string) => join(home, ".config", "ovis");

  it("saves herdr-core as Settings saves it, owner-only, through a temporary file it leaves none of", () => {
    const { home, env } = pc();
    expect(sh(`save_core_choice && echo "WROTE $choice_port"`, env).out).toContain("WROTE 7317");
    expect(readSavedRuntime(stateOf(home), 7317)).toEqual({ runtime: "herdr-core", previous: null });
    expect(statSync(join(stateOf(home), "runtime-7317.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(stateOf(home))).toEqual(["runtime-7317.json"]);
  });

  it("never writes over a choice already saved", () => {
    const { home, env } = pc();
    mkdirSync(stateOf(home), { recursive: true });
    writeFileSync(join(stateOf(home), "runtime-7317.json"), `{"runtime":"herdr","previous":"herdr-core"}\n`);
    expect(sh(`save_core_choice || echo KEPT`, env).out).toContain("KEPT");
    expect(readSavedRuntime(stateOf(home), 7317)).toEqual({ runtime: "herdr", previous: "herdr-core" });
  });
});

describe("check_core_choice", () => {
  // the started Ovis as the installer asks it: `status` names its address, its health says where its runtime came from
  const cli = `core_cli() { echo "core_cli $*" >>"$HOME/calls"; case "$1" in status) echo "running http://127.0.0.1:$(cat "$HOME/port")" ;; start) cp "$HOME/after" "$HOME/answer" ;; esac; }`;
  const answer = (source: string) => `{"ok":true,"herdr_runtime":{"serving":"herdr-core","source":"${source}","locked":null}}`;
  const started = (port: number, first: string, after: string) => {
    const at = pc({ curl: `cat "$HOME/answer"` });
    writeFileSync(join(at.home, "port"), `${port}\n`);
    writeFileSync(join(at.home, "answer"), answer(first));
    writeFileSync(join(at.home, "after"), answer(after));
    const result = sh(`${cli}; save_core_choice; check_core_choice`, at.env);
    const calls = existsSync(join(at.home, "calls")) ? readFileSync(join(at.home, "calls"), "utf8") : "";
    return { at, result, calls, saved: readdirSync(join(at.home, ".config", "ovis")).filter((name) => name.startsWith("runtime-")).sort() };
  };

  it("leaves Ovis running when it read the choice saved for its port", () => {
    const { calls, saved } = started(7317, "saved", "saved");
    expect(calls).toBe("core_cli status\n");
    expect(saved).toEqual(["runtime-7317.json"]);
  });

  it("moves the choice to the port a start moved to, and restarts Ovis once to read it", () => {
    const { at, calls, saved } = started(17317, "detected", "saved");
    expect(calls).toBe("core_cli status\ncore_cli stop\ncore_cli start\ncore_cli status\n");
    expect(saved).toEqual(["runtime-17317.json"]);
    expect(readSavedRuntime(join(at.home, ".config", "ovis"), 17317)).toEqual({ runtime: "herdr-core", previous: null });
  });

  it("takes back what it saved and says so when Ovis still does not read it", () => {
    const { result, saved } = started(17317, "detected", "detected");
    expect(saved).toEqual([]);
    expect(result.out).toContain("Settings > Runtime");
  });
});
