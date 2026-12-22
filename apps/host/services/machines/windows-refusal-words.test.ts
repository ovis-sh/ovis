import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectHost, UNSUPPORTED_HOST } from "./remote-host.ts";
import { SshConnection } from "./ssh.ts";

// A PC whose check fails in both shells, behind a stand-in ssh: each shell's exit code and bytes as recorded from a real PC
// (Windows 11 in Korean, OpenSSH Server, cmd as its shell), or as OpenSSH and a POSIX shell answer. It needs a POSIX shell.
const STAND_IN = String.raw`#!/bin/sh
prev=""; master=""; control=""; last=""
for a in "$@"; do
  [ "$prev" = "-S" ] && control="$a"
  [ "$a" = "-M" ] && master=1
  prev="$a"; last="$a"
done
if [ -n "$master" ]; then : > "$control"; exec sleep 30; fi
case "$last" in
  exit) exit 0 ;;
  "sh -"*) kind=sh ;;
  powershell*) kind=powershell ;;
  *) kind="$last" ;;
esac
[ "$last" = "pc" ] && exec sleep 30
echo "$kind" >> "$FAKE_PC/calls"
[ -f "$FAKE_PC/$kind.out" ] && cat "$FAKE_PC/$kind.out"
[ -f "$FAKE_PC/$kind.err" ] && cat "$FAKE_PC/$kind.err" >&2
code="$(cat "$FAKE_PC/$kind.code" 2>/dev/null || echo 1)"
[ "$code" = "stopped" ] && kill -TERM $$
exit "$code"
`;

/** the bytes of code page 949 the PC sent */
const hex = (bytes: string) => Buffer.from(bytes.replaceAll(" ", ""), "hex");
const NOT_FOUND = "c0ba28b4c229 20 b3bbbace 20 b6c7b4c2 20 bfdcbace 20 b8edb7c9 2c 20 bdc7c7e0c7d2 20 bcf6 20 c0d6b4c2 20 c7c1b7ceb1d7b7a5 2c 20 b6c7b4c2 0d0a b9e8c4a1 20 c6c4c0cfc0cc 20 bec6b4d5b4cfb4d9 2e 0d0a";
const notFound = (name: string) => Buffer.concat([Buffer.from(`'${name}'`), hex(NOT_FOUND)]);
const POSITION = "c0a7c4a1 20 c1d9 3a 31 20 b9aec0da 3a 31";
const clixml = (...lines: (string | Buffer)[]) => Buffer.concat([Buffer.from('#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">'),
  ...lines.flatMap((line) => [Buffer.from('<S S="Error">'), Buffer.from(line), Buffer.from("_x000D__x000A_</S>")]), Buffer.from("</Objs>")]);

interface Answer { code: number | "stopped"; err?: string | Buffer; out?: string | Buffer }
interface Pc { sh: Answer; powershell: Answer; chcp?: Answer }
const KOREAN: Answer = { code: 0, out: Buffer.concat([hex("c8b0bcba 20 c4dab5e5 20 c6e4c0ccc1f6"), Buffer.from(": 949\r\n")]) };
const NO_SH: Answer = { code: 1, err: notFound("sh") };
const NOTICE = "** WARNING: connection is not using a post-quantum key exchange algorithm.\r\n** This session may be vulnerable to \"store now, decrypt later\" attacks.\r\n";

describe.skipIf(process.platform === "win32")("why a PC's check failed in both shells", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

  async function refused(pc: Pc, shared = true): Promise<{ said: string; calls: string[] }> {
    const root = mkdtempSync(join(tmpdir(), "ovis-refusal-")), bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "ssh"), STAND_IN);
    chmodSync(join(bin, "ssh"), 0o755);
    for (const [shell, answer] of Object.entries(pc) as [string, Answer][]) {
      writeFileSync(join(root, `${shell}.code`), String(answer.code));
      if (answer.err !== undefined) writeFileSync(join(root, `${shell}.err`), answer.err);
      if (answer.out !== undefined) writeFileSync(join(root, `${shell}.out`), answer.out);
    }
    const saved = { OVIS_SSH: process.env["OVIS_SSH"], FAKE_PC: process.env["FAKE_PC"] };
    Object.assign(process.env, { OVIS_SSH: join(bin, "ssh"), FAKE_PC: root });
    const ssh = new SshConnection({ destination: "pc" }, join(root, "state"), undefined, false, shared);
    cleanups.push(() => {
      ssh.close();
      for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      rmSync(root, { recursive: true, force: true });
    });
    await ssh.start();
    const said = await detectHost(ssh).then(() => "detected", (error: Error) => error.message);
    return { said, calls: readFileSync(join(root, "calls"), "utf8").trim().split("\n") };
  }

  it("says PowerShell's own words, read in the PC's code page, never those about a missing sh", async () => {
    expect(await refused({ sh: NO_SH, powershell: { code: 1, err: notFound("powershell") }, chcp: KOREAN }))
      .toEqual({ said: "'powershell'은(는) 내부 또는 외부 명령, 실행할 수 있는 프로그램, 또는\n배치 파일이 아닙니다.", calls: ["sh", "powershell", "chcp"] });
  });
  it("reads a PowerShell error from before the script set UTF-8", async () => {
    const { said } = await refused({ sh: NO_SH, powershell: { code: 1, err: clixml("The profile could not be loaded", hex(POSITION), "    + FullyQualifiedErrorId : x") }, chcp: KOREAN });
    expect(said).toBe("The profile could not be loaded\n위치 줄:1 문자:1\n    + FullyQualifiedErrorId : x");
  });
  it("takes PowerShell's UTF-8 as it is, asking nothing more", async () => {
    expect(await refused({ sh: NO_SH, powershell: { code: 1, err: clixml("경로를 찾을 수 없습니다.") }, chcp: KOREAN })).toEqual({ said: "경로를 찾을 수 없습니다.", calls: ["sh", "powershell"] });
  });
  it("reads each line in the encoding it came in, where a Windows program the script ran wrote beside PowerShell", async () => {
    const { said } = await refused({ sh: NO_SH, powershell: { code: 1, err: Buffer.concat([notFound("tar"), clixml("경로를 찾을 수 없습니다.")]) }, chcp: KOREAN });
    expect(said).toBe("경로를 찾을 수 없습니다.");
  });
  it("reads each record of PowerShell's one line in the encoding it came in, and asks nothing for one it does not show", async () => {
    const progress = Buffer.concat([Buffer.from('<Obj S="progress" RefId="0"><MS><PR N="Record"><AV>'), hex(POSITION), Buffer.from("</AV></PR></MS></Obj>")]);
    const mixed = (...lines: (string | Buffer)[]) => Buffer.from(clixml(...lines).toString("latin1").replace('<S S="Error">', `${progress.toString("latin1")}<S S="Error">`), "latin1");
    expect(await refused({ sh: NO_SH, powershell: { code: 1, err: mixed("경로를 찾을 수 없습니다.") }, chcp: KOREAN })).toEqual({ said: "경로를 찾을 수 없습니다.", calls: ["sh", "powershell"] });
    expect((await refused({ sh: NO_SH, powershell: { code: 1, err: mixed(hex(POSITION), "경로를 찾을 수 없습니다.") }, chcp: KOREAN })).said).toBe("위치 줄:1 문자:1\n경로를 찾을 수 없습니다.");
  });
  it.each(["Welcome! Server port 1252\r\n", "Copyright 2026\r\n"])("takes the code page from chcp's own line, after what the account's shell prints first: %j", async (banner) => {
    const chcp = { code: 0, out: Buffer.concat([Buffer.from(banner), KOREAN.out as Buffer]) };
    expect((await refused({ sh: NO_SH, powershell: { code: 1, err: notFound("powershell") }, chcp })).said).toStartWith("'powershell'은(는) 내부 또는 외부 명령");
  });
  it.each([
    ["the PC does not tell its code page", { code: 1 }],
    ["its code page has no decoder here", { code: 0, out: "Aktive Codepage: 850.\r\n" }],
  ] as [string, Answer][])("leaves out what stays unreadable and says what failed: %s", async (_name, chcp) => {
    expect((await refused({ sh: NO_SH, powershell: { code: 1, err: notFound("powershell") }, chcp })).said).toBe("PowerShell failed");
    expect((await refused({ sh: NO_SH, powershell: { code: 1, err: clixml("The profile could not be loaded", hex(POSITION)) }, chcp })).said).toBe("The profile could not be loaded\nPowerShell failed");
  });
  it("opens no further connection for it where each command is one of its own", async () => {
    expect(await refused({ sh: NO_SH, powershell: { code: 1, err: Buffer.concat([Buffer.from(NOTICE), notFound("powershell")]) }, chcp: KOREAN }, false)).toEqual({ said: "PowerShell failed", calls: ["sh", "powershell"] });
    expect((await refused({ sh: NO_SH, powershell: { code: 1, err: `${NOTICE}'powershell' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n` } }, false)).said)
      .toBe("'powershell' is not recognized as an internal or external command,\noperable program or batch file.");
  });
  it("says that PowerShell failed when it ended without a word", async () => {
    expect((await refused({ sh: NO_SH, powershell: { code: 1 } })).said).toBe("PowerShell failed");
  });
  it.each([
    ["no sh", NO_SH],
    ["the sh of Git for Windows", { code: 0, out: "MINGW64_NT-10.0-26200\nx86_64\n/c/Users/u\n/c/Users/u/.config\n\n" }],
  ] as [string, Answer][])("says ssh's own failure of the PowerShell command on a PC with %s", async (_name, sh) => {
    expect((await refused({ sh, powershell: { code: 255, err: "mm_send_fd: sendmsg(2): Message too long\r\nmux_client_request_session: send fds failed\r\n" } })).said).toStartWith("mm_send_fd: sendmsg(2): Message too long");
  });
  it.each([
    ["bash", { code: 127, err: "bash: line 1: powershell: command not found\n" }],
    ["a shell that speaks another language", { code: 127, err: "bash: 줄 1: powershell: 명령어를 찾을 수 없음\n" }],
    ["a shell in an encoding of its own", { code: 127, err: Buffer.concat([Buffer.from("bash: powershell: "), hex(NOT_FOUND)]) }],
    ["csh, which has no exit code of its own for it", { code: 1, err: "powershell: Command not found.\n" }],
  ] as [string, Answer][])("keeps the reason of a PC without PowerShell, asking it nothing more: %s", async (_name, powershell) => {
    expect(await refused({ sh: { code: 2, err: "sh: 1: cannot create /tmp/x: Read-only file system\n" }, powershell, chcp: KOREAN }))
      .toEqual({ said: "sh: 1: cannot create /tmp/x: Read-only file system", calls: ["sh", "powershell"] });
    expect((await refused({ sh: { code: 0, out: "FreeBSD\namd64\n/home/u\n/home/u/.config\n\n" }, powershell })).said).toBe(UNSUPPORTED_HOST);
  });
  it.each([
    ["Nushell", { code: 1, err: "Error: nu::shell::external_command\n  Command `powershell` not found\n" }],
    ["csh in a language and encoding of its own", { code: 1, err: Buffer.concat([Buffer.from("powershell: "), hex(POSITION), Buffer.from("\n")]) }],
    ["a connection that ends before PowerShell is asked", { code: 255, err: "Connection to pc closed by remote host.\r\n" }],
  ] as [string, Answer][])("keeps the reason sh gave on a PC that has it: %s", async (_name, powershell) => {
    expect((await refused({ sh: { code: 2, err: "sh: 1: cannot create /tmp/x: Read-only file system\n" }, powershell })).said).toBe("sh: 1: cannot create /tmp/x: Read-only file system");
    expect((await refused({ sh: { code: 0, out: "FreeBSD\namd64\n/home/u\n/home/u/.config\n\n" }, powershell })).said).toBe(UNSUPPORTED_HOST);
  });
  it("does not blame PowerShell on a PC whose account runs no command, which says so on stdout alone", async () => {
    const closed: Answer = { code: 1, out: "This account is currently not available.\n" };
    expect((await refused({ sh: closed, powershell: closed })).said).toBe("SSH command failed (1)");
  });
  it("asks nothing more once ssh itself failed or the command was stopped, and says which it was", async () => {
    const bytes = Buffer.from([0xff, 0xfe]), refusedTwice = { code: 255, err: "Connection refused\r\n" } as const;
    expect(await refused({ sh: refusedTwice, powershell: { code: 255, err: bytes }, chcp: KOREAN })).toEqual({ said: "Connection refused", calls: ["sh", "powershell"] });
    for (const err of [bytes, NOTICE, ""]) expect(await refused({ sh: NO_SH, powershell: { code: 255, err }, chcp: KOREAN })).toEqual({ said: "SSH command failed (255)", calls: ["sh", "powershell"] });
    expect(await refused({ sh: NO_SH, powershell: { code: "stopped", err: notFound("x") }, chcp: KOREAN })).toEqual({ said: "PowerShell failed", calls: ["sh", "powershell"] });
  });
  it("keeps the first reason when ssh itself failed both times", async () => {
    expect((await refused({ sh: { code: 255, err: "Connection to pc closed by remote host.\r\n" }, powershell: { code: 255, err: "mux_client_request_session: read from master failed: Broken pipe\r\n" } })).said)
      .toBe("Connection to pc closed by remote host.");
  });
});
