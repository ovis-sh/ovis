import { describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobProcessesBelow, linuxForegroundJob, linuxTerminalChild, readsTerminal, takesLines } from "./foreground-job.ts";

function fixture(parent = 10) {
  const stat = (name: string, parentId: number, group: number, born: number) =>
    `0 (${name}) S ${parentId} ${group} 10 34817 12 ${"0 ".repeat(13)}${born} 0`;
  const files = new Map([
    ["/proc/10/stat", stat("bash", 1, 10, 10)],
    ["/proc/12/stat", stat("codex", parent, 12, 20)],
    ["/proc/12/cmdline", "codex\0--remote\0unix:///tmp/example/codex.sock\0"],
  ]);
  const read = (file: string) => {
    const value = files.get(file);
    if (value === undefined) throw new Error(file);
    return value;
  };
  return { files, read };
}

it.each([10, 11])("reads the foreground leader from the shell's terminal even through a launcher (parent %i)", parent => {
  const { read } = fixture(parent);
  expect(linuxForegroundJob(10, read)).toEqual({
    pid: 12, name: "codex", argv: ["codex", "--remote", "unix:///tmp/example/codex.sock"], identity: "10:10/12:20",
  });
});

it.each(["other tty", "other session", "background", "pid reused", "shell changed", "unreadable", "zombie"])("ignores an uncertain foreground job: %s", reason => {
  const { read, files } = fixture();
  const file = "/proc/12/stat";
  const job = files.get(file)!;
  if (reason === "other tty") files.set(file, job.replace("34817", "34818"));
  if (reason === "other session") files.set(file, job.replace("10 34817", "11 34817"));
  if (reason === "background") files.set(file, job.replace("34817 12", "34817 13"));
  if (reason === "unreadable") files.delete("/proc/12/cmdline");
  if (reason === "zombie") files.set(file, job.replace(") S ", ") Z "));
  expect(linuxForegroundJob(10, path => {
    if (path.endsWith("/cmdline")) {
      if (reason === "pid reused") files.set(file, job.replace("20 0", "22 0"));
      if (reason === "shell changed") files.set("/proc/10/stat", read("/proc/10/stat").replace("34817 12", "34817 13"));
    }
    return read(path);
  })).toBeNull();
});

it("keeps the empty arguments of the foreground leader", () => {
  const { files, read } = fixture();
  files.set("/proc/12/cmdline", "codex\0\0--remote\0\0");
  expect(linuxForegroundJob(10, read)?.argv).toEqual(["codex", "", "--remote", ""]);
});

it.skipIf(process.platform !== "linux")("keeps the empty arguments of a process below the leader", async () => {
  const shell = Bun.spawn(["/bin/bash", "-c", `/bin/sh -c 'echo; read -r _' '' x '' <&0 & wait`], { stdin: "pipe", stdout: "pipe" });
  try {
    await shell.stdout.getReader().read();
    expect((await jobProcessesBelow(shell.pid))?.map((entry) => entry.argv)).toEqual([["/bin/sh", "-c", "echo; read -r _", "", "x", ""]]);
  } finally {
    await shell.stdin.end();
    await shell.exited;
  }
});

describe.skipIf(process.platform !== "linux")("the program an agent gave its terminal to", () => {
  const editor = "sh -c 'echo child; read -r x'";
  const waits = "sh -c 'echo child; sleep 60'";
  /** Ends every process of the terminal `shell` leads. Closing it hangs up only the job in front: one in the background stays. */
  function endAll(shell: number): void {
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
        if (Number(stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[3]) === shell) process.kill(Number(entry), "SIGKILL");
      } catch { /* ended meanwhile */ }
    }
  }
  /** What is below a script named `the-agent`, run in a terminal of its own, once the last program it starts has printed `child`. */
  async function below(script: string, launch = "bash the-agent", reads = false) {
    const folder = mkdtempSync(join(tmpdir(), "ovis-terminal-child-"));
    writeFileSync(join(folder, "the-agent"), `${script}\n:\n`);
    const ready = Promise.withResolvers<void>();
    let output = "";
    const shell = Bun.spawn(["bash", "--norc", "-c", `${launch}; :`], { cwd: folder, terminal: { cols: 80, rows: 24, data(_terminal, bytes) {
      output += new TextDecoder().decode(bytes);
      if (output.includes("child")) ready.resolve();
    } } });
    try {
      await ready.promise;
      const found = linuxTerminalChild(shell.pid, ({ argv }) => argv[1] === "the-agent");
      // a program prints before it reads
      for (const deadline = Date.now() + 5_000; reads && found && !readsTerminal(found.pid) && Date.now() < deadline;) await Bun.sleep(10);
      return found && { argv: readFileSync(`/proc/${found.pid}/cmdline`, "utf8").split("\0").slice(0, -1).join(" "), ownJob: found.ownJob, lines: await takesLines(found.tty), reads: readsTerminal(found.pid) };
    } finally {
      endAll(shell.pid);
      await shell.exited;
      shell.terminal!.close();
      rmSync(folder, { recursive: true, force: true });
    }
  }
  const found = (argv: string, { ownJob = false, lines = true, reads = true } = {}) => ({ argv, ownJob, lines, reads });

  it.each<[string, string, string | undefined, ReturnType<typeof found> | null]>([
    ["an editor", editor, undefined, found("sh -c echo child; read -r x")],
    ["an editor that reads each key", "sh -c 'stty -icanon; echo child; read -r x'", undefined, found("sh -c stty -icanon; echo child; read -r x", { lines: false })],
    ["an editor through a shell: the shell", `sh -c "${editor}; :"`, undefined, found("sh -c sh -c 'echo child; read -r x'; :")],
    ["a program with a job of its own", `set -m; ${editor}`, undefined, found("sh -c echo child; read -r x", { ownJob: true })],
    ["below an agent that a launcher started, and that started itself again", `if [ "$1" ]; then ${editor}; else bash the-agent again; fi`, "sh -c 'bash the-agent; :'", found("sh -c echo child; read -r x")],
    ["the newer of two", `sleep 60 <&0 & sleep 0.1; ${editor}`, undefined, found("sh -c echo child; read -r x")],
    ["a program that keeps the terminal and does not read it", "sh -c 'echo child; sleep 60; :' <&0 & wait", undefined, found("sh -c echo child; sleep 60; :", { reads: false })],
    ["an editor on the terminal by its other name", `${editor} < /dev/tty`, undefined, found("sh -c echo child; read -r x")],
    ["none: the launcher of an agent at rest", "echo child; read -r x", "sh -c 'bash the-agent; :'", null],
    ["none: a tool server on a pipe", `: | ${waits}`, undefined, null],
    ["none: a command without input", `${waits} < /dev/null`, undefined, null],
    ["none: a job in the background", `set -m; ${waits} & wait`, undefined, null],
    ["none: no agent there", editor, "bash ./the-agent", null],
  ])("%s", async (_, script, launch, expected) => {
    expect(await below(script, launch, expected?.reads)).toEqual(expected);
  });

  it("none: a program that stays in the agent's job with another terminal for its input", async () => {
    const other = Bun.spawn(["sleep", "60"], { terminal: { cols: 80, rows: 24 } });
    try {
      expect(await below(`${waits} < ${readlinkSync(`/proc/${other.pid}/fd/0`)}`)).toBeNull();
    } finally {
      other.terminal!.close();
      other.kill();
      await other.exited;
    }
  });

  it("says nothing of a terminal that is not there", async () => {
    expect(await takesLines("/dev/pts/none")).toBeNull();
    expect(readsTerminal(2 ** 30)).toBeFalse();
    expect(linuxTerminalChild(2 ** 30, () => true)).toBeNull();
  });
});
