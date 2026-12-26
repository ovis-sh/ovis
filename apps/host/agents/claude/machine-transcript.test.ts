import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HcConnection } from "../../../../packages/hc/connection.ts";
import { ConversationNotStarted } from "../common/conversation-shared.ts";
import { MachineTranscripts } from "./machine-transcript.ts";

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
  const record = (sessionId: string, more: Record<string, unknown> = {}) => writeFileSync(join(there, ".claude", "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId, ...more }));
  const read = () => transcripts.read(hc, "t1");

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ovis-machine-transcript-"));
    there = join(dir, "there");
    here = join(dir, "here");
    mkdirSync(project(), { recursive: true });
    mkdirSync(join(there, ".claude", "sessions"));
    mkdirSync(here);
    transcripts = new MachineTranscripts(here);
    pid = process.pid;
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
    record(SESSION, { parkedJobId: "job" });
    await expect(read()).rejects.toThrow("no_session_id");
    if (process.platform === "linux") {
      record(SESSION, { procStart: "1" });
      await expect(read()).rejects.toThrow("no_session_id");
    }
    pid = undefined;
    await expect(read()).rejects.toThrow("no_session_id");
  });
});
