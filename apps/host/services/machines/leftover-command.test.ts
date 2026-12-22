/**
 * The older helper's notice against real processes: the stop command it names (bridge-proof.ts leftoverStopCommand), run
 * by a real shell as a person runs it, and that PC's own answer on whether the helper is gone (leftoverGone).
 */
import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseLstart, type ProcessBirth, readProcessBirth } from "../../platform/process-owner.ts";
import { leftoverBridge, leftoverGone, leftoverStopCommand } from "./bridge-proof.ts";
import type { SshConnection } from "./ssh.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

const LONG_AGO: ProcessBirth = { platform: "darwin", value: "Sat Dec 19 07:42:56 2015" };

/** What a page hands over when its text is copied: the notice is drawn with `white-space: nowrap`, which keeps one space of a run of them. */
const asDrawn = (command: string): string => command.replace(/[ \t\r\n]+/g, " ");

/** a process whose command line is an older bridge's, `ovis-server remote` */
async function helper() {
  const child = Bun.spawn([process.execPath, "-e", 'console.log("up"); setInterval(() => {}, 1000);', "/fixture/remote-v60/ovis-server", "remote"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  cleanups.push(async () => { child.kill(9); await child.exited; });
  await child.stdout.getReader().read();
  return child;
}
const lstart = (pid: number): string => parseLstart(Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).stdout.toString())!;
const run = (command: string): void => { Bun.spawnSync(["sh", "-c", command], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }); };
const running = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe.skipIf(process.platform === "win32")("the older helper's stop command", () => {
  // a Mac's birth is ps's start time, which Linux's ps writes the same way: the pipeline runs for real on both
  const births: [string, (pid: number) => ProcessBirth][] = [
    ["ps's start time (macOS)", (pid) => ({ platform: "darwin", value: lstart(pid) })],
    ["this PC's own birth", (pid) => { const read = readProcessBirth(pid); if (read.state !== "identified") throw new Error("no birth here"); return read.birth; }],
  ];
  for (const [name, birthOf] of births) {
    it(`stops that helper when copied from the notice, by ${name}`, async () => {
      const child = await helper();
      run(asDrawn(leftoverStopCommand({ pid: child.pid, birth: birthOf(child.pid) }, "posix")!));
      const ended = await Promise.race([child.exited.then(() => true), Bun.sleep(2_000).then(() => false)]);
      expect(ended).toBe(true);
    });
  }

  it("leaves a process of another start time, or one that is no Ovis helper, running", async () => {
    const child = await helper();
    run(asDrawn(leftoverStopCommand({ pid: child.pid, birth: LONG_AGO }, "posix")!));
    const other = Bun.spawn(["sleep", "30"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    cleanups.push(async () => { other.kill(9); await other.exited; });
    run(asDrawn(leftoverStopCommand({ pid: other.pid, birth: { platform: "darwin", value: lstart(other.pid) } }, "posix")!));
    await Bun.sleep(200);
    expect([running(child.pid), running(other.pid)]).toEqual([true, true]);
  });

  it("holds no run of spaces a page would draw as one, on any platform", () => {
    for (const [birth, kind] of [
      [{ platform: "darwin", value: "Sat Dec 5 07:42:56 2026" }, "posix"],
      [{ platform: "linux", value: "1b4e28ba-2fa1-41d2-883f-0016d3cca427:987" }, "posix"],
      [{ platform: "win32", value: "1734000000000" }, "windows"],
    ] as const) {
      const command = leftoverStopCommand({ pid: 4321, birth }, kind)!;
      expect(command).toBe(asDrawn(command));
    }
  });
});

/** A PC whose commands this one's shell runs, with programs of `shims` (name to script) before its own. */
function pcHere(shims: Record<string, string> = {}): SshConnection {
  const dir = mkdtempSync(join(tmpdir(), "ovis-leftover-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, script] of Object.entries(shims)) { writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`); chmodSync(join(dir, name), 0o755); }
  return { run: async (script: string) => {
    const child = Bun.spawnSync(["sh", "-s"], { stdin: new TextEncoder().encode(`${script}\n`), env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe" });
    if (child.exitCode !== 0) throw new Error(child.stderr.toString());
    return child.stdout.toString();
  } } as unknown as SshConnection;
}

describe.skipIf(process.platform === "win32")("whether the older helper is gone, asked of its PC", () => {
  const ownBirth = (pid: number): ProcessBirth => { const read = readProcessBirth(pid); if (read.state !== "identified") throw new Error("no birth here"); return read.birth; };
  // a Mac's branch reads ps alone, which Linux's answers the same way: it runs for real there behind another `uname`
  const pcs: [string, Record<string, string>, (pid: number) => ProcessBirth][] = [
    ["this PC", {}, ownBirth],
    ["a Mac", { uname: "echo Darwin" }, (pid) => ({ platform: "darwin", value: lstart(pid) })],
  ];
  for (const [name, shims, birthOf] of pcs) {
    it(`keeps it while it runs and lets it go once it ended, on ${name}`, async () => {
      const child = await helper();
      const known = leftoverBridge({ pid: child.pid, birth: birthOf(child.pid) }, "posix");
      const unknown = leftoverBridge({ pid: child.pid }, "posix");
      const pc = pcHere(shims);
      expect([await leftoverGone(pc, known), await leftoverGone(pc, unknown)]).toEqual([false, false]);
      // one that recorded no birth is known from here on by the one read at its pid
      expect(unknown.birth?.value).toBe(birthOf(child.pid).value);
      child.kill(9); await child.exited;
      expect([await leftoverGone(pc, known), await leftoverGone(pc, unknown)]).toEqual([true, true]);
    });

    it(`lets it go when another process has its pid now, on ${name}`, async () => {
      const child = await helper();
      const birth = birthOf(child.pid);
      const earlier = birth.platform === "linux" ? { ...birth, value: birth.value.replace(/:\d+$/, ":1") } : { ...birth, value: LONG_AGO.value };
      expect(await leftoverGone(pcHere(shims), leftoverBridge({ pid: child.pid, birth: earlier }, "posix"))).toBe(true);
    });

    it(`lets it go when it ended and only waits to be reaped, on ${name}`, async () => {
      // the shell's child ends at once, and the shell becomes a sleep that never reaps it
      const parent = Bun.spawn(["sh", "-c", "sleep 0 & echo $!; exec sleep 30"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
      cleanups.push(async () => { parent.kill(9); await parent.exited; });
      const pid = Number(new TextDecoder().decode((await parent.stdout.getReader().read()).value));
      const state = (): string => Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString().trim();
      for (let i = 0; i < 100 && !state().startsWith("Z"); i++) await Bun.sleep(20);
      expect(state()).toStartWith("Z");
      expect(await leftoverGone(pcHere(shims), leftoverBridge({ pid }, "posix"))).toBe(true);
    });
  }

  it("keeps it when the PC cannot tell: no working ps, no known system, a birth of another platform, no answer", async () => {
    const child = await helper();
    const dead = await helper();
    const mac = leftoverBridge({ pid: dead.pid, birth: { platform: "darwin", value: lstart(dead.pid) } }, "posix");
    dead.kill(9); await dead.exited;
    expect(await leftoverGone(pcHere({ uname: "echo Darwin", ps: "exit 1" }), mac)).toBe(false);
    expect(await leftoverGone(pcHere({ uname: "echo Darwin", ps: "exit 127" }), mac)).toBe(false);
    expect(await leftoverGone(pcHere({ uname: "echo Other" }), mac)).toBe(false);
    if (process.platform === "linux") expect(await leftoverGone(pcHere(), leftoverBridge({ pid: child.pid, birth: LONG_AGO }, "posix"))).toBe(false);
    await expect(leftoverGone(pcHere({ uname: "kill -9 $PPID" }), mac)).rejects.toThrow();
  });

  it("reads a Windows PC's answer: gone only when nothing runs there or another process does", async () => {
    const asks: string[] = [];
    const windows = (said: string) => ({ runPowerShell: async (script: string) => { asks.push(script); return said; } }) as unknown as SshConnection;
    const cim = { pid: 4321, birth: { platform: "win32", value: "1734000000000" } as ProcessBirth };
    const handle = { pid: 4321, birth: { ...cim.birth, source: "handle" as const } };
    const gone = (said: string, of: typeof cim) => leftoverGone(windows(said), leftoverBridge(of, "windows"));
    expect(await gone("none\n", cim)).toBe(true);
    expect(await gone("win32 R 1734000000000\n", cim)).toBe(false);
    expect(await gone("win32 R 1734000009000\n", cim)).toBe(true);
    // a birth read through the process's handle can be an hour off CIM's (process-owner.ts): within it nothing is proved
    expect(await gone("win32 R 1734003600000\n", handle)).toBe(false);
    expect(await gone("win32 R 1734009000000\n", handle)).toBe(true);
    expect(await gone("", cim)).toBe(false);
    expect(await gone("win32 R later\n", cim)).toBe(false);
    expect(asks[0]).toContain("ProcessId=4321");
  });
});
