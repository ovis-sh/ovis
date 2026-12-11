import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_SESSION, appOwnsSession, appSessionSocket } from "./app-session.ts";

const DESKTOP = join(import.meta.dir, "..", "..", "apps", "desktop");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** a home whose hc config names a socket of its own, which the app's session never takes */
function configuredHome(): string {
  const home = mkdtempSync(join(tmpdir(), "ovis-app-session-"));
  dirs.push(home);
  mkdirSync(join(home, ".config", "herdr-core"), { recursive: true });
  writeFileSync(join(home, ".config", "herdr-core", "config.toml"), `socket = "${join(home, "configured.sock")}"\n`);
  return home;
}

describe("the app's own hc session", () => {
  it("is ovis, and the app owns that session alone", () => {
    expect({ session: APP_SESSION, owns: ["ovis", "default", "work", "", "Ovis", "ovis2"].map(appOwnsSession) }).toEqual({ session: "ovis", owns: [true, false, false, false, false, false] });
  });

  it("listens where hc puts that session's socket, whatever HC_SOCKET or hc's config name", () => {
    const home = configuredHome();
    const env = { HOME: home, HC_SOCKET: join(home, "inherited.sock"), HC_SESSION: "work" };
    expect({
      runtime: appSessionSocket({ env: { ...env, XDG_RUNTIME_DIR: "/run/user/1000" }, home, platform: "linux" }),
      noRuntime: appSessionSocket({ env, home, platform: "linux", userRuntimeDir: null }),
      userRuntime: appSessionSocket({ env, home, platform: "linux", userRuntimeDir: "/run/user/1000" }),
      windows: appSessionSocket({ env: { ...env, USERNAME: "Jane.Doe-2" }, home, platform: "win32" }),
    }).toEqual({
      runtime: "/run/user/1000/herdr-core/ovis.sock",
      noRuntime: join(home, ".local", "state", "herdr-core", "ovis", "ovis.sock"),
      userRuntime: "/run/user/1000/herdr-core/ovis.sock",
      windows: "\\\\.\\pipe\\herdr-core-JaneDoe2-ovis.sock",
    });
  });
});

describe("the uninstallers, which cannot import this, name the same session and socket", () => {
  const script = readFileSync(join(DESKTOP, "linux", "before-remove.sh"), "utf8");
  const ps1 = readFileSync(join(DESKTOP, "windows", "stop-ovis-core.ps1"), "utf8");

  /** before-remove.sh's own ovis_socket, run in `env` */
  function shellSocket(env: Record<string, string>): string {
    const run = Bun.spawnSync(["bash", "-c", `eval "$(sed -n '/^ovis_socket() {$/,/^}$/p' "$0")"; ovis_socket`, join(DESKTOP, "linux", "before-remove.sh")], { env: { PATH: "/usr/bin:/bin", ...env } });
    expect(run.exitCode).toBe(0);
    return run.stdout.toString().trim();
  }

  it.skipIf(process.platform !== "linux")("before-remove.sh works out the session's socket as appSessionSocket does", () => {
    const home = configuredHome();
    const cases: Record<string, string>[] = [{ HOME: home, XDG_RUNTIME_DIR: join(home, "run") }, { HOME: home }];
    expect(cases.map((env) => shellSocket({ ...env, HC_SOCKET: join(home, "inherited.sock") }))).toEqual(cases.map((env) => appSessionSocket({ env, home })));
  });

  it("before-remove.sh hands hc the app's session", () => {
    const commands = script.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
    expect([...commands.matchAll(/HC_SESSION=(\S+)/g)].map((match) => match[1])).toEqual([APP_SESSION]);
  });

  it("stop-ovis-core.ps1 names the session's pipe as appSessionSocket does, and hands hc that session", () => {
    const pipe = /^\$pipe = "(.*)\$\(\$env:USERNAME -replace '([^']+)', ''\)(.*)"$/m.exec(ps1);
    const render = (user: string) => (pipe ? `${pipe[1]}${user.replace(new RegExp(pipe[2]!, "g"), "")}${pipe[3]}` : null);
    const users = ["Jane.Doe-2", "admin", "user name"];
    expect({
      pipes: users.map(render),
      sessions: [...ps1.matchAll(/\$env:HC_SESSION = '([^']*)'/g)].map((match) => match[1]),
    }).toEqual({
      pipes: users.map((user) => appSessionSocket({ env: { USERNAME: user }, platform: "win32" })),
      sessions: [APP_SESSION],
    });
  });
});
