import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HC_RELEASE } from "../apps/host/herdr-core/install.ts";
import { runtimeTraces } from "../apps/host/herdr-core/runtime-choice.ts";
import { installerSandbox, type Pc } from "./install-sh.test-helpers.ts";

/**
 * install.sh on a PC with neither herdr nor herdr-core: Linux and macOS install the pinned herdr-core
 * and run Ovis on it; any trace of herdr's TUI (the one the server reads, runtime-choice.ts) keeps herdr.
 */

const { pc, sh, cleanup } = installerSandbox(
  ["say", "fail", "sha256", "kill_tree", "bounded", "is_core", "core_dirs", "saved_setting", "find_core", "herdr_here", "herdr_app_here", "hc_pin", "hc_is", "install_hc", "pick_runtime"],
  "ovis-install-default-",
  ["BIN_DIR", "HC_VERSION"],
);
afterAll(cleanup);

const CORE = `[ "$1" = --version ] && echo "hc 0.1.17" || exit 1`;
const STAND_IN = `install_hc() { echo INSTALL_HC; core="$BIN_DIR/herdr-core"; }`;

describe("pick_runtime with no OVIS_RUNTIME", () => {
  const pick = (env: Record<string, string>, platform = "linux-x64") =>
    sh(`os=${platform.split("-")[0]}; platform=${platform}; ${STAND_IN}; pick_runtime; echo "RUNTIME $runtime"`, env);

  it("installs herdr-core and runs on it on a Linux or macOS PC with nothing of herdr", () => {
    for (const platform of ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"]) {
      const result = pick(pc().env, platform);
      expect(result.out).toContain("INSTALL_HC\n");
      expect(result.out).toContain("RUNTIME herdr-core\n");
    }
  });

  it("keeps herdr, installing nothing, wherever herdr's TUI left a trace, even where herdr-core answers", () => {
    const traces: ((at: Pc) => Record<string, string>)[] = [
      ({ home }) => touch(join(home, ".local", "bin", "herdr")),
      ({ home }) => touch(join(home, ".config", "herdr", "config.toml")),
      ({ home }) => touch(join(home, ".config", "herdr", "herdr.sock")),
      ({ home }) => ({ ...touch(join(home, "xdg", "herdr", "config.toml")), XDG_CONFIG_HOME: join(home, "xdg") }),
      ({ home }) => ({ ...touch(join(home, "run", "herdr.sock")), HERDR_SOCKET: join(home, "run", "herdr.sock") }),
      ({ home }) => ({ ...touch(join(home, "etc", "herdr.toml")), HERDR_CONFIG_PATH: join(home, "etc", "herdr.toml") }),
    ];
    for (const trace of traces) {
      for (const tools of [{}, { "herdr-core": CORE }] as Record<string, string>[]) {
        const at = pc(tools);
        const result = pick({ ...at.env, ...trace(at) });
        expect(result.out).toContain("RUNTIME herdr\n");
        expect(result.out).not.toContain("INSTALL_HC");
      }
    }
  });

  it("keeps herdr where the Herdr app or an earlier herdr plugin install is, or herdr-core has no build for this PC", () => {
    const app = pc();
    mkdirSync(join(app.home, ".local", "share", "herdr-app"), { recursive: true });
    const plugin = pc();
    mkdirSync(join(plugin.home, ".local", "share", "ovis", "plugin"), { recursive: true });
    for (const [env, platform] of [[app.env, "linux-x64"], [plugin.env, "linux-x64"], [pc().env, "linux-riscv64"]] as const) {
      const result = pick(env, platform);
      expect(result.out).toContain("RUNTIME herdr\n");
      expect(result.out).not.toContain("INSTALL_HC");
    }
  });

  it("installs nothing of herdr-core where OVIS_RUNTIME=herdr", () => {
    const result = pick({ ...pc().env, OVIS_RUNTIME: "herdr" });
    expect(result.out).toContain("RUNTIME herdr\n");
    expect(result.out).not.toContain("INSTALL_HC");
  });
});

describe("herdr_here and herdr_app_here", () => {
  it("read the same traces the server reads to pick its runtime", () => {
    const setups: ((at: Pc) => Record<string, string>)[] = [
      () => ({}),
      ({ home }) => touch(join(home, ".local", "bin", "herdr")),
      ({ bin }) => touch(join(bin, "herdr"), 0o755),
      ({ home }) => touch(join(home, ".config", "herdr", "config.toml")),
      ({ home }) => touch(join(home, ".config", "herdr", "herdr.sock")),
      ({ home }) => ({ ...touch(join(home, "xdg", "herdr", "herdr.sock")), XDG_CONFIG_HOME: join(home, "xdg") }),
      ({ home }) => ({ HERDR_SOCKET: join(home, "gone.sock") }),
      ({ home }) => ({ ...touch(join(home, "run", "h.sock")), HERDR_SOCKET: join(home, "run", "h.sock") }),
      ({ home }) => ({ ...touch(join(home, "etc", "herdr.toml")), HERDR_CONFIG_PATH: join(home, "etc", "herdr.toml") }),
      ({ home }) => ({ HERDR_CONFIG_PATH: join(home, "gone.toml") }),
      ({ home }) => ({ ...touch(join(home, "opt", "herdr")), OVIS_HERDR_BIN: join(home, "opt", "herdr") }),
      ({ bin }) => ({ ...touch(join(bin, "my-herdr"), 0o755), OVIS_HERDR_BIN: "my-herdr" }),
      ({ home }) => ({ OVIS_HERDR_BIN: join(home, "gone") }),
      ({ home }) => dir(join(home, ".local", "share", "herdr-app")),
      ({ home }) => dir(join(home, "Applications", "Herdr.app")),
      ({ home }) => dir(join(home, ".config", "herdr-app")),
      ({ home }) => ({ ...dir(join(home, "xdg", "herdr-app")), XDG_CONFIG_HOME: join(home, "xdg") }),
    ];
    for (const [setupIndex, setup] of setups.entries()) {
      const at = pc();
      const extra = { setupIndex: String(setupIndex), ...setup(at) };
      const env = { ...at.env, ...extra };
      const server = runtimeTraces({ env, home: at.home, platform: "linux", systemAppDirs: [] });
      const shell = sh(`os=linux; herdr_here && echo TUI; herdr_app_here && echo APP; echo DONE`, env).out;
      expect({ extra, tui: shell.includes("TUI\n"), app: shell.includes("APP\n") })
        .toEqual({ extra, tui: server.tuiInstalled || server.tuiRunning, app: server.appInstalled });
    }
  });
});

describe("install_hc", () => {
  const archive = (version: string) => {
    const at = pc();
    const work = join(at.home, "release");
    mkdirSync(work);
    writeFileSync(join(work, "herdr-core"), `#!/bin/sh\n[ "$1" = --version ] && echo "hc ${version}" || exit 1\n`, { mode: 0o755 });
    writeFileSync(join(work, "LICENSE"), "MIT\n");
    const file = join(at.home, "herdr-core.tar.gz");
    expect(Bun.spawnSync(["tar", "-czf", file, "-C", work, "herdr-core", "LICENSE"]).exitCode).toBe(0);
    return { file, sha: new Bun.CryptoHasher("sha256").update(readFileSync(file)).digest("hex") };
  };
  // a curl that records the address it was asked for and hands out the test's archive
  const curl = (file: string) => `out=""; while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; https://*) echo "$1" >>"$HOME/fetched" ;; esac; shift; done; cp '${file}' "$out"`;
  const install = (at: Pc, sha: string) => sh(`platform=linux-x64; hc_pin() { echo "linux-x86_64 ${sha}"; }; install_hc; echo "CORE $core"`, at.env);
  const bin = (at: Pc) => join(at.home, ".local", "bin");

  it("puts the pinned release's herdr-core into ~/.local/bin with hc linked to it", () => {
    const { file, sha } = archive(HC_RELEASE.version);
    const at = pc({ curl: curl(file) });
    const result = install(at, sha);
    expect(result.code).toBe(0);
    expect(readFileSync(join(at.home, "fetched"), "utf8")).toBe(`https://releases.herdr.dev/core/${HC_RELEASE.version}/herdr-core-linux-x86_64.tar.gz\n`);
    expect(result.out).toContain(`CORE ${bin(at)}/herdr-core\n`);
    expect(statSync(join(bin(at), "herdr-core")).mode & 0o111).not.toBe(0);
    expect(readlinkSync(join(bin(at), "hc"))).toBe("herdr-core");
    expect(readdirSync(bin(at)).sort()).toEqual(["hc", "herdr-core"]);
  });

  it("refuses a download that does not match its pinned checksum, or answers another version, leaving ~/.local/bin as it was", () => {
    const pinned = archive(HC_RELEASE.version);
    const wrong = install(pc({ curl: curl(pinned.file) }), "0".repeat(64));
    expect(wrong.code).toBe(1);
    expect(wrong.out).toContain("checksum");
    const older = archive("0.1.22");
    const at = pc({ curl: curl(older.file) });
    const result = install(at, older.sha);
    expect(result.code).toBe(1);
    expect(result.out).toContain(`not herdr-core ${HC_RELEASE.version}`);
    expect(existsSync(bin(at))).toBe(false);
  });

  it("replaces no herdr-core already in ~/.local/bin, and links hc only where there is none", () => {
    const { file, sha } = archive(HC_RELEASE.version);
    const taken = pc({ curl: curl(file) });
    touch(join(bin(taken), "herdr-core"));
    expect(install(taken, sha).code).toBe(1);
    expect(readFileSync(join(bin(taken), "herdr-core"), "utf8")).toBe("");
    const other = pc({ curl: curl(file), hc: "echo herbstclient" });
    expect(install(other, sha).code).toBe(0);
    expect(readdirSync(bin(other))).toEqual(["herdr-core"]);
  });
});

describe("hc_pin", () => {
  it("pins the herdr-core Ovis's own install pins, per platform, and nothing for others", () => {
    expect(sh(`echo "$HC_VERSION"`, pc().env).out).toBe(`${HC_RELEASE.version}\n`);
    for (const [platform, target] of Object.entries(HC_RELEASE.targets)) {
      const name = new RegExp(`^https://releases\\.herdr\\.dev/core/${HC_RELEASE.version}/herdr-core-(.+)\\.tar\\.gz$`).exec(target!.url)?.[1];
      expect(sh(`platform=${platform}; hc_pin`, pc().env).out).toBe(`${name} ${target!.sha256}\n`);
    }
    expect(sh(`platform=linux-riscv64; hc_pin`, pc().env).code).toBe(1);
  });
});

function touch(path: string, mode = 0o644): Record<string, string> {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "", { mode });
  return {};
}

function dir(path: string): Record<string, string> {
  mkdirSync(path, { recursive: true });
  return {};
}
