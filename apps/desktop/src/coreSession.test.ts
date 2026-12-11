import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_SESSION_FILE } from "../../../packages/hc/app-session.ts";
import { CHOICE_FILE, chosenSession, sessionState, switchSession, type SwitchSteps } from "./coreSession.ts";

const dirs: string[] = [];
const listeners: Server[] = [];
afterEach(() => {
  for (const listener of listeners.splice(0)) listener.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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
    ["a record of the app's own session", { record: "ovis\n/run/user/1000/herdr-core/ovis.sock\n" }],
    ["a record from before endpoints", { record: "ovis\n" }],
    ["a record of another session the app was started on", { record: "ost\n" }],
    ["only its copy of hc, from before records", { bin: true }],
    // a launch once overridden with HC_SESSION=default recorded that run, not a choice
    ["a last record of the shared session from a one-off override, beside its copy of hc", { record: "default\n", bin: true }],
    ["a last record of the shared session from a one-off override", { record: "default\n" }],
  ] as const)("keeps an install from before on the app's own session (%s)", (_, left) => {
    const dir = userData(left);
    expect(chosenSession(dir)).toBe("ovis");
    expect(choiceIn(dir)).toBe("ovis\n");
  });

  it("works the choice out again where the file names neither session", () => {
    expect(chosenSession(userData({ choice: "work\n" }))).toBe("default");
    expect(chosenSession(userData({ choice: "work\n", bin: true }))).toBe("ovis");
  });
});

describe("what Settings offers", () => {
  const env = (dir: string) => ({ PATH: "/usr/bin:/bin", HOME: join(dir, "home"), XDG_RUNTIME_DIR: join(dir, "run"), XDG_CONFIG_HOME: join(dir, "config") });

  it("offers the shared session to an install on the app's own session, and nothing where HC_SESSION names one", () => {
    const own = userData({ choice: "ovis\n" });
    expect(sessionState(env(own), own, "linux")).toEqual({ session: "ovis", offer: "shared" });
    expect(sessionState({ ...env(own), HC_SESSION: " ost " }, own, "linux")).toEqual({ session: "ost", offer: null });
  });

  it("offers nothing on the shared session while no core runs on the app's own", () => {
    const dir = userData({ choice: "default\n" });
    expect(sessionState(env(dir), dir, "linux")).toEqual({ session: "default", offer: null });
  });

  it.skipIf(process.platform !== "linux")("offers the way back while a core still listens on the app's own session", async () => {
    const dir = userData({ choice: "default\n" });
    mkdirSync(join(dir, "run", "herdr-core"), { recursive: true });
    const listener = createServer();
    listeners.push(listener);
    await new Promise<void>((resolve) => listener.listen(join(dir, "run", "herdr-core", "ovis.sock"), resolve));
    expect(sessionState(env(dir), dir, "linux")).toEqual({ session: "default", offer: "own" });
  });
});

describe("the switch between sessions", () => {
  /** steps that write down what was asked of them, the target's probe answering `probe` and a launch answering `launch` */
  function steps(probe: Awaited<ReturnType<SwitchSteps["probe"]>>, launch: (session: string) => string | null = () => null) {
    const asked: string[] = [];
    const given: SwitchSteps = {
      probe: async (session) => { asked.push(`probe ${session}`); return probe; },
      stopServer: async () => { asked.push("stop server"); },
      launch: async (session) => { asked.push(`launch ${session}`); return launch(session); },
      restore: async (session) => { asked.push(`launch ${session}`); },
    };
    return { asked, given };
  }

  it("stops and changes nothing where another Ovis already serves the target, and gives its refusal", async () => {
    const dir = userData({ choice: "ovis\n" });
    const { asked, given } = steps({ free: false, message: "Another Ovis already serves this herdr-core (/run/default.sock)" });
    expect(await switchSession(dir, "ovis", "default", given)).toEqual({ switched: false, refusal: "Another Ovis already serves this herdr-core (/run/default.sock)" });
    expect({ asked, choice: choiceIn(dir) }).toEqual({ asked: ["probe default"], choice: "ovis\n" });
  });

  it("saves the target only once Ovis serves it", async () => {
    const dir = userData({ choice: "ovis\n" });
    const { asked, given } = steps({ free: true });
    expect(await switchSession(dir, "ovis", "default", given)).toEqual({ switched: true });
    expect({ asked, choice: choiceIn(dir) }).toEqual({ asked: ["probe default", "stop server", "launch default"], choice: "default\n" });
  });

  it("starts again on the session it had, its choice unchanged, where the target refuses after all", async () => {
    const dir = userData({ choice: "ovis\n" });
    const { asked, given } = steps({ free: true }, (session) => session === "default" ? "Another Ovis already serves this herdr-core" : null);
    expect(await switchSession(dir, "ovis", "default", given)).toEqual({ switched: false, refusal: "Another Ovis already serves this herdr-core" });
    expect({ asked, choice: choiceIn(dir) }).toEqual({ asked: ["probe default", "stop server", "launch default", "launch ovis"], choice: "ovis\n" });
  });

  it("starts again on the session it had, its choice unchanged, where the choice cannot be saved", async () => {
    const dir = userData({ choice: "ovis\n" });
    // the choice is written aside, then renamed into place: a folder where its file would go fails the write
    mkdirSync(join(dir, `${CHOICE_FILE}.tmp`));
    const { asked, given } = steps({ free: true });
    const result = await switchSession(dir, "ovis", "default", given);
    expect(result.switched).toBe(false);
    expect({ asked, choice: choiceIn(dir) }).toEqual({ asked: ["probe default", "stop server", "launch default", "stop server", "launch ovis"], choice: "ovis\n" });
  });
});
