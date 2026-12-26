import { appendFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import type { HcConnection } from "../../../../packages/hc/connection.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { coreConnection } from "../../herdr-core/runtime.ts";
import { ConversationNotStarted, ConversationUnavailable } from "../common/conversation-shared.ts";
import { SESSION_ID } from "./claude-sessions.ts";

/**
 * Claude Code's transcript on another machine of the core (#4994). Nothing of Ovis runs there, so that machine's own
 * `/bin/sh` finds it through this PC's core (`machine.exec`), as machine-files.ts reads its files: as that machine's
 * user, from the pid hc names in front of the terminal, which is never looked up on this PC. Its bytes are kept in the
 * private home folder that machine's server runs with (machine-bridge.ts), where every reader of a transcript here
 * reads them as a local file; a later read carries over only what Claude wrote since.
 */
type Core = Pick<HcConnection, "call">;

/** Under hc's 8 MB of output for one call, with room for the facts before the bytes. */
const CHUNK_BYTES = 7_000_000;
/** How much of the copy's end is read again each time: it no longer matches where another file took its inode, or it was rewritten. */
const OVERLAP_BYTES = 1024;
const EXEC_SECONDS = 20;
const CALL_MS = 30_000;
/** A roster and a send wait for this one, which reads a few small files. */
const LOOK_SECONDS = 5;

/**
 * `session <pid>` names the session (`id`) the record of that Claude process holds, and the store (`dir`) it is in. It
 * fails where none is recorded: a record without the exact start of the process now running is refused, as an earlier
 * process of the same pid may have left it (sameStart), and so is one whose conversation moved to a background job. One caught being rewritten is read again. The record
 * also lists the sessions the process had before, which are left out (`own`).
 */
const SESSION_SH = `field() { printf '%s\\n' "$own" | tr ',{' '\\n\\n' | sed -n 's/^[[:space:]]*"'"$1"'"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' | head -n 1; }
spaced() { printf '%s\\n' "$1" | sed -e 's/[[:space:]][[:space:]]*/ /g' -e 's/^ //' -e 's/ $//'; }
recorded() {
  dir= id=
  [ -r "/proc/$1/environ" ] && dir=$(tr '\\000' '\\n' < "/proc/$1/environ" | sed -n 's/^CLAUDE_CONFIG_DIR=//p' | head -n 1)
  [ -n "$dir" ] || dir=$HOME/.claude
  record=$dir/sessions/$1.json
  [ -f "$record" ] && [ -r "$record" ] && kill -0 "$1" 2>/dev/null || return 1
  own=$(tr -d '\\n' < "$record" | sed -e ':a' -e 's/\\[[^][]*\\]//g' -e 'ta')
  start=$(field procStart)
  if [ -r "/proc/$1/stat" ]; then now=$(sed 's/.*) //' "/proc/$1/stat" | cut -d ' ' -f 20)
  else now=$(TZ=UTC ps -o lstart= -p "$1" 2>/dev/null); fi
  [ -n "$start" ] && [ "$(spaced "$start")" = "$(spaced "$now")" ] || return 1
  [ "$(field kind)" = interactive ] && [ -z "$(field parkedJobId)" ] || return 1
  id=$(field sessionId)
  case $id in ""|*[!0-9a-fA-F-]*) return 1 ;; esac
}
session() { recorded "$1" || { [ -f "$record" ] && sleep 0.1 && recorded "$1"; }; }
`;

/** Each argument a pid: prints it and its session, empty where none is recorded, each NUL-terminated. */
const LOOK_SH = `${SESSION_SH}for pid; do
  session "$pid" || id=
  printf '%s\\000%s\\000' "$pid" "$id"
done`;

/**
 * `$1` Claude's pid, `$2` the file (device:inode) the copy here is of, `$3` where to go on from, `$4` the most to send.
 * Prints the session, then, once Claude wrote its transcript, the path, device:inode, size and the offset the bytes
 * start at, each NUL-terminated, and the bytes. Exit 2: no session is recorded for that process.
 */
const SCRIPT = `${SESSION_SH}had=$2 from=$3 max=$4
session "$1" || exit 2
printf '%s\\000' "$id"
file=
store=$(cd -P "$dir/projects" 2>/dev/null && pwd) || exit 0
for f in "$store"/*/"$id.jsonl"; do
  [ -f "$f" ] && [ ! -L "$f" ] && [ -r "$f" ] || continue
  case $(cd -P "\${f%/*}" && pwd) in "$store"/*) ;; *) continue ;; esac
  if [ -z "$file" ] || [ "$f" -nt "$file" ]; then file=$f; fi
done
[ -n "$file" ] || exit 0
exec < "$file"
is=$(stat -L -c %d:%i -- "$file" 2>/dev/null || stat -L -f %d:%i -- "$file") || exit 4
size=$(($(wc -c < "$file")))
[ "$is" = "$had" ] && [ "$from" -le "$size" ] || from=0
printf '%s\\000%s\\000%s\\000%s\\000' "$file" "$is" "$size" "$from"
tail -c "+$((from + 1))" | head -c "$max"`;

interface Copy { path: string; identity: string; length: number; end: Buffer }
interface Part { session: string; file: { path: string; identity: string; size: number; from: number; bytes: Buffer } | null }

async function readPart(hc: Core, pid: number, copy: Copy | undefined): Promise<Part> {
  const ran = await hc.call("machine.exec", {
    argv: ["/bin/sh", "-c", SCRIPT, "ovis-claude", String(pid), copy?.identity ?? "", String(copy === undefined ? 0 : copy.length - copy.end.byteLength), String(CHUNK_BYTES)],
    env: { LC_ALL: "C" }, timeout: EXEC_SECONDS,
  }, CALL_MS).catch(() => null);
  if (ran === null || ran.timed_out || ran.truncated) throw new ConversationUnavailable("transcript_missing");
  if (ran.code !== 0) throw new ConversationUnavailable(ran.code === 2 ? "no_session_id" : "transcript_missing");
  const out = Buffer.from(ran.stdout, "base64");
  const facts: string[] = [];
  let at = 0;
  for (let end = out.indexOf(0); end !== -1 && facts.length < 5; end = out.indexOf(0, at)) {
    facts.push(out.toString("utf8", at, end));
    at = end + 1;
  }
  const [session, path, identity, size, from] = facts;
  if (session === undefined || !SESSION_ID.test(session)) throw new ConversationUnavailable("no_session_id");
  if (path === undefined) return { session, file: null };
  if (identity === undefined || size === undefined || from === undefined) throw new ConversationUnavailable("transcript_missing");
  return { session, file: { path, identity, size: Number(size), from: Number(from), bytes: out.subarray(at) } };
}

/** The transcripts of one machine's Claude Code, kept under `home`, its server's own home folder. */
export class MachineTranscripts {
  private readonly copies = new Map<string, Copy>();
  private readonly reading = new Map<string, Promise<string>>();
  private cleared: Promise<void> | null = null;
  /** One write at a time: two terminals can show one session, whose copy is one file. */
  private writing: Promise<unknown> = Promise.resolve();
  private closed = false;
  constructor(private readonly home: string) {}

  /** The copy of the transcript of the Claude in front of terminal `terminal`, brought up to date. */
  read(hc: Core, terminal: string): Promise<string> {
    const now = this.reading.get(terminal);
    if (now !== undefined) return now;
    const read = this.update(hc, terminal).finally(() => this.reading.delete(terminal));
    this.reading.set(terminal, read);
    return read;
  }

  private async update(hc: Core, terminal: string): Promise<string> {
    // what an earlier run of this server kept is read afresh
    await (this.cleared ??= this.clear().catch((error: unknown) => { this.cleared = null; throw error; }));
    const pid = (await hc.call("terminal.get", { terminal }).catch(() => null))?.foreground?.pid;
    if (typeof pid !== "number") throw new ConversationUnavailable("no_session_id");
    for (;;) {
      const copy = this.copies.get(terminal);
      const { session, file } = await readPart(hc, pid, copy);
      if (file === null) throw new ConversationNotStarted(session, "claude-transcript", session);
      const folder = posix.basename(posix.dirname(file.path));
      if (folder === "" || folder === "." || folder === ".." || /[\\:]/.test(folder)) throw new ConversationUnavailable("transcript_missing");
      const path = join(this.home, ".claude", "projects", folder, `${session}.jsonl`);
      const kept = await (this.writing = this.writing.catch(() => {}).then(() => this.keep(terminal, copy, path, file)));
      if (kept && file.from + file.bytes.byteLength >= file.size) return path;
    }
  }

  /** Writes what was read to the copy. False: it does not go on from the copy there is, which is then read afresh. */
  private async keep(terminal: string, copy: Copy | undefined, path: string, file: NonNullable<Part["file"]>): Promise<boolean> {
    if (this.closed) throw new ConversationUnavailable("transcript_missing");
    let { bytes } = file;
    this.copies.delete(terminal);
    if (copy !== undefined && copy.path === path && copy.identity === file.identity && file.from === copy.length - copy.end.byteLength
      && bytes.subarray(0, copy.end.byteLength).equals(copy.end)) {
      // another terminal's read, or a write that failed half way, left it longer than this one knows
      if ((await stat(path).catch(() => null))?.size !== copy.length) return false;
      bytes = bytes.subarray(copy.end.byteLength);
      if (bytes.byteLength > 0) await appendFile(path, bytes);
      else if (copy.length < file.size) throw new ConversationUnavailable("transcript_missing");
    } else if (file.from === 0) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      // put in the old one's place while that still holds its inode: readers tell another transcript by it
      await writeFile(`${path}.new`, bytes, { mode: 0o600 });
      await rename(`${path}.new`, path);
    } else return false;
    this.copies.set(terminal, { path, identity: file.identity, length: file.from + file.bytes.byteLength, end: Buffer.from(file.bytes.subarray(-OVERLAP_BYTES)) });
    return true;
  }

  /** Removes every copy, once a write under way is done: none outlives the server that made it. `last`: nothing is written after it. */
  clear(last = false): Promise<void> {
    this.closed ||= last;
    const cleared = this.writing.catch(() => {}).then(() => {
      this.copies.clear();
      return rm(join(this.home, ".claude", "projects"), { recursive: true, force: true });
    });
    this.writing = cleared;
    return cleared;
  }
}

let transcripts: MachineTranscripts | null = null;

/** Removes the copies of this server and of an earlier one that was killed. */
export const clearMachineTranscripts = (last = false): Promise<void> => (transcripts ??= new MachineTranscripts(userHome())).clear(last);

/** The transcript of the Claude in terminal `terminal` of the machine this server shows (hcMachine), as a file here. */
export function machineClaudeTranscript(terminal: string): Promise<string> {
  return (transcripts ??= new MachineTranscripts(userHome())).read(coreConnection(), terminal);
}

export interface MachineClaude { readonly pid: number; readonly session: string }

/** Which session the Claude in front of a terminal of the machine runs, asked of that machine. Looks that begin together go as one call. */
export class MachineClaudes {
  /** The next call, which takes in every look that begins before it goes: once the one on its way has answered. */
  private asked: { pids: Set<number>; answer: Promise<Map<number, string>> } | null = null;
  private asking: Promise<unknown> = Promise.resolve();

  /** Null where no Claude with a session is in front. Throws where the machine does not say, as one without `/bin/sh`. */
  async look(hc: Core, terminal: string): Promise<MachineClaude | null> {
    const pid = (await hc.call("terminal.get", { terminal })).foreground?.pid;
    if (typeof pid !== "number") return null;
    if (this.asked === null) {
      const pids = new Set<number>();
      const answer = this.asking.then(() => { this.asked = null; return this.ask(hc, [...pids]); });
      this.asking = answer.catch(() => {});
      this.asked = { pids, answer };
    }
    this.asked.pids.add(pid);
    const session = (await this.asked.answer).get(pid);
    return session === undefined ? null : { pid, session };
  }

  private async ask(hc: Core, pids: number[]): Promise<Map<number, string>> {
    const ran = await hc.call("machine.exec", { argv: ["/bin/sh", "-c", LOOK_SH, "ovis-claude", ...pids.map(String)], env: { LC_ALL: "C" }, timeout: LOOK_SECONDS }, LOOK_SECONDS * 1000 + 1000);
    const facts = Buffer.from(ran.stdout, "base64").toString("utf8").split("\0");
    if (ran.code !== 0 || ran.timed_out || ran.truncated || facts.length !== pids.length * 2 + 1) throw new ConversationUnavailable("no_session_id");
    return new Map(pids.flatMap((pid, at): [number, string][] => {
      const session = facts[at * 2 + 1]!;
      return facts[at * 2] === String(pid) && SESSION_ID.test(session) ? [[pid, session]] : [];
    }));
  }
}

const claudes = new MachineClaudes();
export const machineClaude = (terminal: string): Promise<MachineClaude | null> => claudes.look(coreConnection(), terminal);
