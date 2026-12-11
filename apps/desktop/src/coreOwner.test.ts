import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORE_OWNER_FILE, ownsCore, type CoreOwner } from "./coreOwner.ts";

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** field 22 of /proc/<pid>/stat: when the process started, in clock ticks after boot */
function startOf(pid: number): string {
  const stat = readFileSync(`/proc/${pid}/stat`, "latin1");
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]!;
}

/** this test process standing in for the core: listening on a unix socket of its own, with the record that names it */
async function liveCore() {
  const dir = mkdtempSync(join(tmpdir(), "ovis-owner-"));
  dirs.push(dir);
  const socket = join(dir, "ovis.sock");
  const server = createServer();
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  const file = join(dir, CORE_OWNER_FILE);
  const record: CoreOwner = { version: 1, pid: process.pid, start: startOf(process.pid), program: realpathSync(process.execPath), session: "ovis", socket };
  const expected = { program: process.execPath, session: "ovis", socket };
  return { dir, file, record, expected, server };
}

const write = (file: string, value: unknown): void => writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));

describe.skipIf(process.platform !== "linux")("ownsCore", () => {
  it("names the live instance its record describes", async () => {
    const core = await liveCore();
    write(core.file, core.record);
    expect(await ownsCore(core.file, core.expected)).toEqual(core.record);
  });

  it("names no core while there is no record", async () => {
    const core = await liveCore();
    expect(await ownsCore(core.file, core.expected)).toBeNull();
  });

  it.each([
    ["another start time", { start: "1" }],
    ["another program", { program: "/usr/bin/env" }],
    ["another session", { session: "default" }],
    ["another socket", { socket: "/tmp/ovis-owner-elsewhere.sock" }],
    ["a pid that is not an integer", { pid: 1.5 }],
    ["a pid given as text", { pid: String(process.pid) }],
    ["a pid of 0", { pid: 0 }],
    ["another version", { version: 2 }],
    ["a missing field", { program: undefined }],
  ] as const)("names no core for a record with %s", async (_, change) => {
    const core = await liveCore();
    write(core.file, { ...core.record, ...change });
    expect(await ownsCore(core.file, core.expected)).toBeNull();
  });

  it.each(["", "{", "null", "[]", "1"])("names no core for a record that does not parse as one: %p", async (text) => {
    const core = await liveCore();
    write(core.file, text);
    expect(await ownsCore(core.file, core.expected)).toBeNull();
  });

  it("names no core for a recorded process that has ended", async () => {
    const core = await liveCore();
    const ended = Bun.spawn(["true"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    await ended.exited;
    write(core.file, { ...core.record, pid: ended.pid });
    expect(await ownsCore(core.file, core.expected)).toBeNull();
  });

  it("names no core when the recorded instance no longer listens on the recorded socket", async () => {
    const core = await liveCore();
    write(core.file, core.record);
    await new Promise<void>((resolve) => core.server.close(() => resolve()));
    expect(await ownsCore(core.file, core.expected)).toBeNull();
  });

  it("names no core when the app's copy is not the program the record names", async () => {
    const core = await liveCore();
    write(core.file, core.record);
    expect(await ownsCore(core.file, { ...core.expected, program: join(core.dir, "herdr-core") })).toBeNull();
  });
});
