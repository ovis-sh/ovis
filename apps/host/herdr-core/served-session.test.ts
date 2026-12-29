import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { servedCoreSession } from "./served-session.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** A short home under /tmp (the socket limit counts its length; macOS tmpdir() is long), a state folder, and a server for herdr session `work`. */
function setup(session = "work") {
  const home = mkdtempSync("/tmp/ss-");
  roots.push(home);
  const stateDir = join(home, "ovis");
  mkdirSync(stateDir);
  const env = { HOME: home, HERDR_SOCKET: join(home, ".config/herdr/sessions", session, "herdr.sock") };
  const socket = (name: string) => join(home, ".local/state/herdr-core", name, `${name}.sock`);
  return { home, stateDir, env, socket };
}

describe("servedCoreSession", () => {
  it("names the core after the herdr session of a server with no runtime history", () => {
    const { stateDir, env } = setup();
    expect(servedCoreSession(env, stateDir, 7317, "darwin")).toBe("work");
  });

  it("keeps the core that this server's move journal names", () => {
    const { stateDir, env, socket } = setup();
    writeFileSync(join(stateDir, "runtime-move-7317.json"), JSON.stringify({ core: socket("default"), state: "interrupted" }));
    expect(servedCoreSession(env, stateDir, 7317, "darwin")).toBeUndefined();
    writeFileSync(join(stateDir, "runtime-move-7317.json"), JSON.stringify({ core: socket("work"), state: "switching" }));
    expect(servedCoreSession(env, stateDir, 7317, "darwin")).toBe("work");
    // another port's journal is another server's
    expect(servedCoreSession(env, stateDir, 7318, "darwin")).toBe("work");
  });

  it("leaves a server already on herdr-core on default unless a core of the name exists", () => {
    const { home, stateDir, env } = setup();
    writeFileSync(join(stateDir, "runtime-7317.json"), JSON.stringify({ runtime: "herdr-core" }));
    expect(servedCoreSession(env, stateDir, 7317, "darwin")).toBeUndefined();
    mkdirSync(join(home, ".local/state/herdr-core/work"), { recursive: true });
    expect(servedCoreSession(env, stateDir, 7317, "darwin")).toBe("work");
  });

  it("names the core when the saved choice is herdr", () => {
    const { stateDir, env } = setup();
    writeFileSync(join(stateDir, "runtime-7317.json"), JSON.stringify({ runtime: "herdr" }));
    expect(servedCoreSession(env, stateDir, 7317, "darwin")).toBe("work");
  });

  it("keeps default when the named socket would not fit a Unix socket path", () => {
    const { stateDir, env } = setup("s".repeat(64));
    expect(servedCoreSession(env, stateDir, 7317, "darwin")).toBeUndefined();
  });

  it("keeps the unnamed herdr session, and a named HC_SESSION, as they are", () => {
    const { home, stateDir } = setup();
    expect(servedCoreSession({ HOME: home, HERDR_SOCKET: join(home, ".config/herdr/herdr.sock") }, stateDir, 7317, "darwin")).toBeUndefined();
    expect(servedCoreSession({ HOME: home, HERDR_SOCKET: join(home, ".config/herdr/sessions/work/herdr.sock"), HC_SESSION: "x" }, stateDir, 7317, "darwin")).toBeUndefined();
  });
});
