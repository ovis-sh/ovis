import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HcConnection } from "../../../../packages/hc/connection.ts";
import { ConversationNotStarted, ConversationUnavailable } from "../common/conversation-shared.ts";
import { MachineClaudes, MachineTranscripts } from "./machine-transcript.ts";

const SESSION = "11111111-2222-4333-8444-555555555555";
const NEXT = "99999999-2222-4333-8444-555555555555";

/** The machine, played by this PC: `machine.exec` runs the real script here, with the machine's own home. */
describe("Claude Code's transcript on another machine of herdr-core (#4994)", () => {
  let dir: string, there: string, here: string, sent: number[];
  let transcripts: MachineTranscripts;
  let pid: number | undefined;
  const hc = {
    call: async (method: string, params: Record<string, unknown>) => {
      if (method === "terminal.get") return { foreground: pid === undefined ? null : { pid } };
      const proc = Bun.spawn(params["argv"] as string[], { env: { PATH: process.env["PATH"], HOME: there, ...(params["env"] as Record<string, string>) }, stdout: "pipe", stderr: "ignore" });
      const [stdout, code] = await Promise.all([new Response(proc.stdout).bytes(), proc.exited]);
      sent.push(stdout.byteLength);
      return { code, timed_out: false, truncated: false, stdout: Buffer.from(stdout).toString("base64") };
    },
  } as unknown as Pick<HcConnection, "call">;
  const project = () => join(there, ".claude", "projects", "-home-lab-app");
  const record = (sessionId: string, more: Record<string, unknown> = {}) => writeFileSync(join(there, ".claude", "sessions", `${claude.pid}.json`), JSON.stringify({ pid: claude.pid, sessionId, kind: "interactive", procStart: started, ...more }));
  const read = () => transcripts.read(hc, "t1");

  /** A process of the test's own: the script reads its environment, which for this one may name another store. */
  let claude: Bun.Subprocess, started: string;
  beforeAll(() => {
    claude = Bun.spawn(["sleep", "300"], { env: { PATH: process.env["PATH"] } });
    started = process.platform === "linux" ? readFileSync(`/proc/${claude.pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[19]!
      : Bun.spawnSync(["/bin/ps", "-o", "lstart=", "-p", String(claude.pid)], { env: { LC_ALL: "C", TZ: "UTC" } }).stdout.toString().trim();
  });
  afterAll(() => { claude.kill(); });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ovis-machine-transcript-"));
    there = join(dir, "there");
    here = join(dir, "here");
    mkdirSync(project(), { recursive: true });
    mkdirSync(join(there, ".claude", "sessions"));
    mkdirSync(here);
    transcripts = new MachineTranscripts(here);
    pid = claude.pid;
    sent = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("copies the transcript of the session the process's record names, then only what was written since", async () => {
    record(SESSION);
    const file = join(project(), `${SESSION}.jsonl`);
    writeFileSync(file, "a".repeat(50_000) + "\n");
    const path = await read();
    expect(readFileSync(path, "utf8")).toBe(readFileSync(file, "utf8"));
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    const inode = statSync(path).ino;
    appendFileSync(file, "\0é next\n");
    expect(await read()).toBe(path);
    expect(readFileSync(path).equals(readFileSync(file))).toBe(true);
    expect(statSync(path).ino).toBe(inode);
    expect(sent[1]).toBeLessThan(2000);
  });

  it.each(["..", "..\\..\\out", "C:"])("keeps no copy outside its own folder, whatever path the machine names (%s)", async (folder) => {
    const odd = { call: async (method: string) => method === "terminal.get" ? { foreground: { pid } }
      : { code: 0, timed_out: false, truncated: false, stdout: Buffer.from([SESSION, `/x/${folder}/${SESSION}.jsonl`, "1:2", "3", "0", "abc"].join("\0")).toString("base64") } } as unknown as Pick<HcConnection, "call">;
    await expect(transcripts.read(odd, "t1")).rejects.toBeInstanceOf(ConversationUnavailable);
    expect(existsSync(join(here, ".claude"))).toBe(false);
  });

  it("reads a transcript larger than one call carries", async () => {
    record(SESSION);
    const file = join(project(), `${SESSION}.jsonl`);
    writeFileSync(file, Buffer.alloc(15_000_000, "0123456789\n"));
    expect(readFileSync(await read()).equals(readFileSync(file))).toBe(true);
    expect(sent.length).toBe(3);
  });

  it("reads a transcript that was cut or replaced afresh", async () => {
    record(SESSION);
    const file = join(project(), `${SESSION}.jsonl`);
    writeFileSync(file, "one\ntwo\n");
    await read();
    writeFileSync(file, "x\n");
    expect(readFileSync(await read(), "utf8")).toBe("x\n");
    rmSync(file);
    writeFileSync(file, "another file\n");
    expect(readFileSync(await read(), "utf8")).toBe("another file\n");
  });

  it("follows the process to its next session, and tells one not written yet", async () => {
    record(SESSION);
    writeFileSync(join(project(), `${SESSION}.jsonl`), "old\n");
    await read();
    record(NEXT);
    expect(await read().catch((error: unknown) => error)).toBeInstanceOf(ConversationNotStarted);
    writeFileSync(join(project(), `${NEXT}.jsonl`), "new\n");
    expect(readFileSync(await read(), "utf8")).toBe("new\n");
  });

  it("names no session for a terminal, a record or a process that proves none", async () => {
    writeFileSync(join(project(), `${SESSION}.jsonl`), "private\n");
    await expect(read()).rejects.toThrow("no_session_id");
    record("../../etc/passwd");
    await expect(read()).rejects.toThrow("no_session_id");
    for (const more of [{ parkedJobId: "job" }, { kind: "bg" }]) {
      record(SESSION, more);
      await expect(read()).rejects.toThrow("no_session_id");
    }
    for (const procStart of ["1", "", undefined]) {
      record(SESSION, { procStart });
      await expect(read()).rejects.toThrow("no_session_id");
    }
    pid = undefined;
    await expect(read()).rejects.toThrow("no_session_id");
  });

  it("reads no transcript a linked project folder keeps outside the store", async () => {
    record(SESSION);
    const outside = join(dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, `${SESSION}.jsonl`), "private\n");
    symlinkSync(outside, join(there, ".claude", "projects", "linked"));
    expect(await read().catch((error: unknown) => error)).toBeInstanceOf(ConversationNotStarted);
  });

  it("reads through a store that is itself a link", async () => {
    record(SESSION);
    const kept = join(dir, "kept");
    mkdirSync(join(kept, "-home-lab-app"), { recursive: true });
    writeFileSync(join(kept, "-home-lab-app", `${SESSION}.jsonl`), "mine\n");
    rmSync(join(there, ".claude", "projects"), { recursive: true });
    symlinkSync(kept, join(there, ".claude", "projects"));
    expect(readFileSync(await read(), "utf8")).toBe("mine\n");
  });

  it("keeps one copy of a session that two terminals show in turn, or at once", async () => {
    record(SESSION);
    const file = join(project(), `${SESSION}.jsonl`);
    writeFileSync(file, "1\n");
    const path = await transcripts.read(hc, "t1");
    appendFileSync(file, "2\n");
    await transcripts.read(hc, "t2");
    await transcripts.read(hc, "t1");
    expect(readFileSync(path, "utf8")).toBe("1\n2\n");
    appendFileSync(file, "3\n");
    await Promise.all([transcripts.read(hc, "t1"), transcripts.read(hc, "t2")]);
    expect(readFileSync(path, "utf8")).toBe("1\n2\n3\n");
    await transcripts.clear();
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(await transcripts.read(hc, "t1"), "utf8")).toBe("1\n2\n3\n");
  });

  it("keeps no copy that a read under way would write after the last clearing", async () => {
    record(SESSION);
    writeFileSync(join(project(), `${SESSION}.jsonl`), "1\n");
    const reading = read().catch((error: unknown) => error);
    await transcripts.clear(true);
    expect(await reading).toBeInstanceOf(ConversationUnavailable);
    expect(existsSync(join(here, ".claude", "projects"))).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)("starts afresh after this PC refused a write", async () => {
    record(SESSION);
    const file = join(project(), `${SESSION}.jsonl`);
    writeFileSync(file, "one\n");
    const path = await read();
    appendFileSync(file, "two\n");
    chmodSync(path, 0o400);
    await expect(read()).rejects.toThrow("EACCES");
    appendFileSync(file, "three\n");
    expect(readFileSync(await read(), "utf8")).toBe("one\ntwo\nthree\n");
  });

  it.skipIf(process.getuid?.() === 0)("clears an earlier run's copies again where that failed", async () => {
    record(SESSION);
    writeFileSync(join(project(), `${SESSION}.jsonl`), "one\n");
    const old = join(here, ".claude", "projects", "old");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "x.jsonl"), "x");
    chmodSync(old, 0o500);
    await expect(read()).rejects.toThrow("EACCES");
    chmodSync(old, 0o700);
    expect(readFileSync(await read(), "utf8")).toBe("one\n");
  });

  describe("the session a message is held to", () => {
    it("names it, once for looks that begin together, and sees a switch", async () => {
      record(SESSION);
      const claudes = new MachineClaudes();
      const both = await Promise.all([claudes.look(hc, "t1"), claudes.look(hc, "t2")]);
      expect(both).toEqual([{ pid: claude.pid, session: SESSION }, { pid: claude.pid, session: SESSION }]);
      expect(sent.length).toBe(1);
      record(NEXT);
      expect((await claudes.look(hc, "t1"))?.session).toBe(NEXT);
    });

    it("takes the session the process has now, not one its record lists as an earlier one", async () => {
      const claudes = new MachineClaudes();
      const earlier = [{ sessionId: SESSION, parkedJobId: "1a2b3c4d", at: [1, 2] }, { sessionId: SESSION }];
      record(NEXT, { status: "idle", earlier });
      expect((await claudes.look(hc, "t1"))?.session).toBe(NEXT);
      writeFileSync(join(there, ".claude", "sessions", `${claude.pid}.json`), JSON.stringify({ earlier, name: "a, {b", sessionId: NEXT, kind: "interactive", procStart: started }, null, 2));
      expect((await claudes.look(hc, "t1"))?.session).toBe(NEXT);
    });

    it("asks which process is in front each time, and names none where its record does not", async () => {
      record(SESSION);
      const claudes = new MachineClaudes();
      expect(await claudes.look(hc, "t1")).not.toBeNull();
      pid = undefined;
      expect(await claudes.look(hc, "t1")).toBeNull();
      pid = claude.pid;
      record(SESSION, { parkedJobId: "1a2b3c4d" });
      expect(await claudes.look(hc, "t1")).toBeNull();
    });

    it("throws where the machine gives no answer, as one without a shell does", async () => {
      const claudes = new MachineClaudes();
      const none = { call: async (method: string) => method === "terminal.get" ? { foreground: { pid: 7 } } : { code: 127, timed_out: false, truncated: false, stdout: "" } } as unknown as Pick<HcConnection, "call">;
      expect(await claudes.look(none, "t1").catch((error: unknown) => error)).toBeInstanceOf(ConversationUnavailable);
    });
  });
});
