import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_SESSION_FILE } from "../../../packages/hc/app-session.ts";
import { CHOICE_FILE, chosenSession, ownCore, sessionState, switchToShared } from "./coreSession.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** a data folder (`<userData>`) holding what an earlier install left there */
function userData(left: { record?: string; bin?: true; choice?: string } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-session-"));
  dirs.push(dir);
  if (left.record !== undefined) writeFileSync(join(dir, APP_SESSION_FILE), left.record);
  if (left.bin) mkdirSync(join(dir, "bin"));
  if (left.choice !== undefined) writeFileSync(join(dir, CHOICE_FILE), left.choice);
  return dir;
}

const choiceIn = (dir: string): string | null => existsSync(join(dir, CHOICE_FILE)) ? readFileSync(join(dir, CHOICE_FILE), "utf8") : null;

describe("the session a launch runs the app's core on", () => {
  it("is hc's shared session for a new install, and stays so once the install has run", () => {
    const dir = userData();
    expect(chosenSession(dir)).toBe("default");
    expect(choiceIn(dir)).toBe("default\n");
    // its first launch left a copy of hc and a record behind: still a choice made, not an install from before
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, APP_SESSION_FILE), "ovis\n");
    expect(chosenSession(dir)).toBe("default");
  });

  it.each([
    ["a record of the app's own session", { record: "ovis\n/run/user/1000/herdr-core/ovis.sock\n" }, "ovis"],
    ["a record from before endpoints", { record: "ovis\n" }, "ovis"],
    ["a record of another session the app was started on", { record: "ost\n" }, "ovis"],
    ["only its copy of hc, from before records", { bin: true }, "ovis"],
    ["a record of the shared session", { record: "default\n" }, "default"],
  ] as const)("keeps an install from before where it was (%s)", (_, left, session) => {
    const dir = userData(left);
    expect(chosenSession(dir)).toBe(session);
    expect(choiceIn(dir)).toBe(`${session}\n`);
  });

  it("works the choice out again where the file names neither session", () => {
    expect(chosenSession(userData({ choice: "work\n" }))).toBe("default");
    expect(chosenSession(userData({ choice: "work\n", bin: true }))).toBe("ovis");
  });

  it("offers the switch to the shared session only to an install on the app's own session that HC_SESSION does not name", () => {
    expect(sessionState({}, userData({ choice: "ovis\n" }))).toEqual({ session: "ovis", offered: true });
    expect(sessionState({ HC_SESSION: " ost " }, userData({ choice: "ovis\n" }))).toEqual({ session: "ost", offered: false });
    expect(sessionState({}, userData({ choice: "default\n" }))).toEqual({ session: "default", offered: false });
  });
});

describe.skipIf(process.platform !== "linux")("the switch to the shared session", () => {
  /** an hc that writes down each command it is asked and exits 0 */
  function loggedHc(dir: string): { hc: string; asked: () => string } {
    const hc = join(dir, "hc");
    writeFileSync(hc, `#!/bin/sh\necho "$*" >> '${join(dir, "asked")}'\n`);
    chmodSync(hc, 0o755);
    return { hc, asked: () => existsSync(join(dir, "asked")) ? readFileSync(join(dir, "asked"), "utf8") : "" };
  }
  const env = (dir: string) => ({ PATH: "/usr/bin:/bin", HOME: join(dir, "home"), XDG_RUNTIME_DIR: join(dir, "run"), XDG_CONFIG_HOME: join(dir, "config") });

  it("finds nothing to stop where no core listens on the app's own session", () => {
    const dir = userData({ record: `ovis\n${join("/nowhere", "ovis.sock")}\n`, choice: "ovis\n" });
    expect(ownCore(env(dir), dir, "linux")).toEqual({ kind: "none" });
  });

  it("moves the install to the shared session, asking hc nothing, when no core runs on its own session", async () => {
    const dir = userData({ record: "ovis\n", choice: "ovis\n" });
    const { hc, asked } = loggedHc(dir);
    expect(await switchToShared(hc, env(dir), dir)).toEqual({ switched: true });
    expect({ choice: choiceIn(dir), asked: asked(), state: sessionState({}, dir) }).toEqual({ choice: "default\n", asked: "", state: { session: "default", offered: false } });
  });
});
