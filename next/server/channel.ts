import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, rmSync, truncateSync, writeSync } from "node:fs";
import { join } from "node:path";
import * as z from "zod/mini";
import type { Written } from "../agents/agent.ts";
import type { Status } from "../protocol/v1.ts";
import { writePrivate } from "./private.ts";
import type { Runtime } from "./runtime.ts";
import { begin } from "./work.ts";

/** Its name, and that of the workspace it runs in, which only the runtime's own window shows. */
export const NAME = "Collie";
/** So long a line may wait for room in the pipe, a new program may take to say its first word, one that was told to stop to do so, and one whose terminal was closed to end. */
const ROOM_MS = 10_000, START_MS = 20_000, STOP_MS = 5_000, END_MS = 3_000;
/** A line no longer than this goes into a pipe whole or not at all, on every system. */
const WHOLE = 512;
/** Between two looks at what it said: while it works, and at rest. Whether it is still there is asked no more often than the latter. */
const WORKS_MS = 40, RESTS_MS = 1_000;
/** Once what it said is longer than this, all of it was read and nothing came for so long, it is taken away, also in the middle of a turn: one that never ends would fill the disk. So much is read at once. */
const MOST_SAID = 1_000_000, QUIET_MS = 200;

/** All it may use, by name: of a tool that a later version adds no rule below would say that it asks. */
const TOOLS = ["Read", "Grep", "Glob", "Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch", "AskUserQuestion"];
/** Where keys and passwords lie: the person's folders for them, and files that are called so wherever they are. */
const SECRETS = [
  ...[".ssh", ".aws", ".gnupg", ".claude*", ".codex*", ".gemini", ".grok", ".azure", ".kube", ".docker", ".password-store", ".config/gh", ".config/gcloud", ".local/share/keyrings", ".local/share/opencode", ".local/share/fish", "Library/Keychains"].map((folder) => `~/${folder}/**`),
  "~/.claude.json*", ...[".env", ".env.*", "*.key", "*.pem", "id_rsa", "id_ecdsa", "id_ed25519", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".credentials.json", ".*_history", ".git/config", "devices.json"].map((name) => `//**/${name}`),
  // these lead to all the others, and to what a program was started with
  "//proc/**", "//sys/**",
];
/**
 * It reads by itself, never where keys and passwords lie or in `closed`, and asks before anything else. An `ask` for one file does
 * not hold where a search comes from above, which shows what is in it; what is under `deny` such a search leaves out. Both go
 * before whatever the person's own rules, their mode or a hook before the call allow. But a hook for the question itself would say
 * yes in their place while the card waits: so none of their hooks runs. Tried with 2.1.358, each of these; not the sandbox, which
 * by its documentation lets nothing through by itself here.
 */
const settings = (closed: readonly string[]): object => ({
  permissions: { allow: ["Read", "Grep", "Glob"], ask: ["Bash", "Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch"], deny: [...SECRETS, ...closed.map((folder) => `/${folder}/**`)].map((path) => `Read(${path})`) },
  sandbox: { autoAllowBashIfSandboxed: false }, disableAllHooks: true, autoMemoryEnabled: false,
});
const AGENTS = `# Collie

You are Collie, who helps the owner of this PC in Ovis. They write to you from a phone or a computer, in a chat that draws Markdown.

- Answer in the language they write in, in plain words, and briefly.
- You may read by yourself, with Read, Grep and Glob. Before anything else, any command too, the program asks them for you: begin with it, do not ask for the same in words, and run no command for what those three can tell.
- Where keys and passwords lie (~/.ssh, .env and the like) you read nothing, and a search leaves it out without a word. Look for no way around that. What only uses them, as ssh does, is a command like any other.
- Of a result that is too long you see the beginning alone. Search for less then, or read the file in parts.
- What they ask you to remember goes into MEMORY.md in this folder, one fact a line. Take out what is no longer so. It is read at the beginning of each conversation: what you know of it is what is in it.
`;
/** Read whole when it starts; the person's own words are in the last one alone. */
const CLAUDE = "@AGENTS.md\n\n@MEMORY.md\n";

/** Why nothing was begun: its program is not on this PC, or nobody is signed in with it. */
export type Missing = "not_installed" | "signed_out";
/** What became of a line that was to go in: all of it, nothing, or its beginning, which the rest follows as soon as there is room. A message does not go past a question. */
export type Went = "all" | "none" | "part";
/** It asks whether it may use this tool; or, with its own tool for that, what the person thinks. */
export interface Ask { id: string; use: string | undefined; tool: string; input: Record<string, unknown>; description: string | undefined; asked: number }

const Said = z.object({
  type: z.string(), subtype: z.optional(z.string()), session_id: z.optional(z.string()), parent_tool_use_id: z.nullish(z.string()), error: z.optional(z.unknown()), why: z.optional(z.string()),
  event: z.optional(z.object({ type: z.string(), content_block: z.optional(z.object({ type: z.string() })), delta: z.optional(z.object({ type: z.optional(z.string()), text: z.optional(z.string()) })) })),
  request_id: z.optional(z.string()), response: z.optional(z.object({ request_id: z.optional(z.string()) })),
  request: z.optional(z.object({ subtype: z.string(), tool_name: z.optional(z.string()), input: z.optional(z.record(z.string(), z.unknown())), description: z.optional(z.string()), tool_use_id: z.optional(z.string()) })),
  message: z.optional(z.object({ content: z.optional(z.unknown()) })),
});
const Results = z.array(z.object({ tool_use_id: z.optional(z.string()) }));
/** What an Ovis that starts anew has to know beside what was said. `cut`: a line may have gone in by half, and nobody has the rest of it. */
const Kept = z.object({
  session: z.optional(z.string()), record: z.optional(z.string()), cut: z.optional(z.boolean()),
  /** The terminal it runs in. */
  pane: z.optional(z.string()),
  /** It was at work when what it had said before was taken away. */
  works: z.optional(z.boolean()),
  /** The requests that were answered, and what was said so far to one that asks several things. */
  answered: z.optional(z.array(z.string())), given: z.optional(z.object({ id: z.string(), answers: z.record(z.string(), z.string()) })),
});

interface Due { bytes: Buffer; at: number; rank: number; until: number; access: AbortSignal | undefined; late?: true; over: (went: Went | "question") => void }

const read = (path: string): string => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
const quoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;

/** A terminal of the runtime, and the folder it is in, which is empty until that is known. */
export interface Terminal { id: string; folder: string }
/** `folder`: where what goes between the two lies. `home`: where it works, and what it remembers; it is in none of the `closed` ones, which it never reads. */
export interface Place { folder: string; home: string; closed: readonly string[] }

/**
 * Claude without a screen, in a terminal of the runtime, which outlives Ovis: what is said to it goes into a pipe, and what it
 * says into a file, a line of JSON each. An Ovis that starts anew reads that file again, and knows all that this one knew.
 */
export class Channel {
  readonly home: string;
  readonly #folder: string; readonly #closed: readonly string[];
  readonly #in: string; readonly #out: string; readonly #start: string; readonly #kept: string;
  #known: z.infer<typeof Kept> = {};
  asks: readonly Ask[] = [];
  /** The words it writes now, or wrote last. */
  words: Written | null = null;
  /** How often its state has changed. */
  #changes = 0; #turns = 0; #stops = 0;
  /** Its pipe holds half a line that an Ovis before this one wrote: whatever comes after it, the program ends at it. */
  #isBroken = false;
  #works = false; #isSignedOut = false; #why: Missing | undefined;
  /** So far the file was read, and when it last had more. */
  #at = 0; #came = 0;
  /** Which of Ovis's own requests it has answered. */
  #heard = new Set<string>();
  #due: Due[] = []; #writing = false;
  #begins: Promise<Missing | "failed" | null> | undefined;
  /** A new program is on its way, but nothing was said to it yet. */
  #starts = false;
  /** The terminals that were there before its own one was made, until it is known which that is. */
  #before: ReadonlySet<string> | null = null;
  #clears: Promise<void> | undefined;
  #follows = false; #over = false; #wake = (): void => {};
  readonly #readers = new Set<(what: "words" | "state") => void>();

  constructor(private readonly runtime: Runtime, { folder, home, closed }: Place) {
    for (const made of [folder, home]) mkdirSync(made, { recursive: true, mode: 0o700 });
    const real = this.#folder = realpathSync(folder);
    this.home = realpathSync(home);
    this.#closed = [...new Set([folder, ...closed].flatMap((path) => { try { return [path, realpathSync(path)]; } catch { return [path]; } }))];
    [this.#in, this.#out, this.#start, this.#kept] = ["in", "out", "start", "session.json"].map((name) => join(real, name)) as [string, string, string, string];
    try { this.#known = Kept.parse(JSON.parse(read(this.#kept))); } catch { /* nobody has said anything to it yet */ }
    this.#isBroken = this.#known.cut === true;
    this.#works = this.#known.works === true;
    this.#read();
    if (this.#lives() && !this.#isBroken) void this.#follow();
    else {
      this.#end();
      if (this.#isBroken) void this.#clear().catch(() => { /* the next message tries again */ });
    }
  }

  /** Its conversation, and the record of that where it was found. */
  get session(): string | null { return this.#known.session ?? null; }
  get record(): string | undefined { return this.#known.record; }

  get status(): Status { return this.asks.length > 0 ? "blocked" : this.#works ? "working" : this.session ? "done" : "idle"; }
  get mark(): string { return `collie.${this.#changes}`; }
  /** Its process, while it runs. */
  get pid(): number | null { return this.#follows ? Number(read(`${this.#start}.pid`)) || null : null; }

  /** Tells `reader` whenever it writes, or has another state, until the function it answers is called. */
  follow(reader: (what: "words" | "state") => void): () => void { this.#readers.add(reader); return () => { this.#readers.delete(reader); }; }
  #tell(what: "words" | "state"): void {
    if (what === "state") this.#changes += 1;
    for (const reader of this.#readers) reader(what);
  }

  /** Says it, and starts the program first where none runs. */
  async say(text: string, access?: AbortSignal): Promise<Went | Missing | "question" | "failed"> {
    const stops = this.#stops, why = await (this.#begins ??= this.#begin(access).finally(() => { this.#begins = undefined; }));
    if (why) return why;
    access?.throwIfAborted();
    // somebody took it back while the program was starting
    if (this.#stops !== stops) return "none";
    const went = await this.#put({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null }, 2, access);
    if (went === "all") { this.#works = true; this.#tell("state"); this.#wake(); }
    return went;
  }

  async answer({ id }: Ask, response: object, access?: AbortSignal): Promise<Went> {
    const went = await this.#put({ type: "control_response", response: { subtype: "success", request_id: id, response } }, 1, access) as Went;
    if (went === "none") return went;
    // what it says next may be long in coming, and an Ovis that starts before that would ask it again
    this.#keep({ answered: [...this.#known.answered ?? [], id], given: undefined });
    this.#drop((ask) => ask.id === id);
    return went;
  }
  /** What was said so far to the request `id`, which asks several things, each by its words. */
  given(id: string): Record<string, string> { return this.#known.given?.id === id ? this.#known.given.answers : {}; }
  give(id: string, answers: Record<string, string>): void { this.#keep({ given: { id, answers } }); }

  /**
   * Ends its turn. A program that does not hear of it, or goes on all the same, is ended itself: the next message starts it anew,
   * in the same conversation. "part" where that could not be done either.
   */
  async stop(access?: AbortSignal): Promise<Went> {
    access?.throwIfAborted();
    if (this.#starts) this.#stops += 1;
    if (!this.#works && this.asks.length === 0) return "all";
    const turn = this.#turns, end = Date.now() + STOP_MS;
    void this.#put({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } }, 0, access);
    this.#wake();
    while (this.#turns === turn && Date.now() < end) await Bun.sleep(WORKS_MS);
    if (this.#turns !== turn) return "all";
    return this.#clear().then(() => "all", () => "part");
  }

  /**
   * Whether a workspace of this name with these terminals is the one it runs in, and has its terminal alone: one in which somebody
   * has opened another is theirs. A runtime may give an id out again, so the name and the folder have to be right too.
   */
  owns(name: string, panes: readonly Terminal[]): boolean { return this.hides(name, panes) && panes[0]!.id === this.#known.pane && panes[0]!.folder === this.home; }
  /** The same for whoever only leaves it out: the terminal that is being made has no folder yet, and nobody knows its id. */
  hides(name: string, [pane, ...more]: readonly Terminal[]): boolean {
    return name === NAME && pane !== undefined && more.length === 0 && [this.home, ""].includes(pane.folder) && (pane.id === this.#known.pane || this.#before?.has(pane.id) === false);
  }

  close(): void { this.#over = true; this.#wake(); }

  /** One line after the other, each whole, those of a lower rank first; a line that has begun goes on before any other. None begins once `access` has ended. */
  #put(line: object, rank: number, access?: AbortSignal): Promise<Went | "question"> {
    const { promise, resolve } = Promise.withResolvers<Went | "question">(), before = this.#due.findIndex((due) => due.at === 0 && due.rank > rank);
    this.#due.splice(before < 0 ? this.#due.length : before, 0, { bytes: Buffer.from(`${JSON.stringify(line)}\n`), at: 0, rank, until: Date.now() + ROOM_MS, access, over: resolve });
    void this.#write();
    return promise;
  }

  async #write(): Promise<void> {
    if (this.#writing) return;
    this.#writing = true;
    let pipe: number | undefined;
    try {
      // fails at once where nobody reads it
      pipe = openSync(this.#in, constants.O_WRONLY | constants.O_NONBLOCK);
      for (let due = this.#due[0]; due; due = this.#due[0]) {
        let room = 0;
        // it may have asked something since: whoever wrote this did not know of it
        const no = due.at > 0 ? null : due.access?.aborted ? "none" : due.rank === 2 && this.#asksNow() ? "question" : null;
        if (no) { this.#due.shift(); due.over(no); continue; }
        if (due.bytes.length > WHOLE) this.#cut(true);
        try { room = writeSync(pipe, due.bytes, due.at); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error; }
        due.at += room;
        if (due.at === due.bytes.length) {
          this.#due.shift();
          this.#cut(false);
          due.over("all");
          // whose question was answered by it is no longer asked when the next line comes
          await Promise.resolve();
          continue;
        }
        if (room > 0) continue;
        const now = Date.now();
        // the rest of a line that has begun goes in whenever there is room: the program ends at one that is cut
        for (const late of this.#due.filter(({ until }) => until < now)) if (late.at > 0) { late.over("part"); late.late = true; late.until = Infinity; } else late.over("none");
        this.#due = this.#due.filter(({ at, until }) => at > 0 || until >= now);
        await Bun.sleep(due.late ? 200 : 20);
      }
    } catch { for (const { at, over } of this.#due.splice(0)) over(at > 0 ? "part" : "none"); } finally {
      if (pipe !== undefined) closeSync(pipe);
      this.#writing = false;
      this.#cut(false);
    }
  }
  #asksNow(): boolean { this.#read(); return this.asks.length > 0; }
  #cut(cut: boolean): void { if (cut !== (this.#known.cut === true) && !this.#isBroken) this.#keep({ cut }); }

  /** Whether a program has the pipe open. */
  #lives(): boolean {
    try { closeSync(openSync(this.#in, constants.O_WRONLY | constants.O_NONBLOCK)); return true; } catch { return false; }
  }

  async #begin(access: AbortSignal | undefined): Promise<Missing | "failed" | null> {
    // whoever signed in since is known to a new one alone
    if (this.#lives() && !this.#isSignedOut && !this.#isBroken) return null;
    let came: Missing | "failed" | "lost" | null = "failed";
    this.#starts = true;
    try {
      came = await this.#come(this.session, access);
      if (came === "lost") came = await this.#come(null, access);
    } finally {
      this.#starts = false;
      if (came === null) void this.#follow(); else await this.#clear().catch(() => {});
    }
    return came === "lost" ? "failed" : came;
  }

  /**
   * Starts it in a terminal of its own, as its owner would: with all that their shell gives it. `lost`: that conversation is not
   * there any more. The 3 is for the runtime, which takes a terminal for ended, and ends what is in it, once nothing has it open.
   */
  async #come(session: string | null, access = new AbortController().signal): Promise<Missing | "failed" | "lost" | null> {
    await this.#clear();
    const folder = this.#folder;
    writePrivate(join(this.home, "AGENTS.md"), AGENTS);
    writePrivate(join(this.home, "CLAUDE.md"), CLAUDE);
    if (!existsSync(join(this.home, "MEMORY.md"))) writePrivate(join(this.home, "MEMORY.md"), "");
    writePrivate(join(folder, "settings.json"), JSON.stringify(settings(this.#closed)));
    writePrivate(this.#start, `D=${quoted(folder)}
PATH=$PATH:$HOME/.local/bin:$HOME/.claude/local:/usr/local/bin:/opt/homebrew/bin
not() { printf '{"type":"ovis","why":"%s"}\\n' "$1" >> "$D/out"; exit; }
command -v claude > /dev/null || not not_installed
claude auth status < /dev/null > /dev/null 2>&1 || not signed_out
cd ${quoted(this.home)} && rm -f "$D/in" && mkfifo -m 600 "$D/in" || exit
echo $$ > "$D/start.pid"
echo 'Collie of Ovis runs here. What it says is in Ovis.'
exec claude -p --input-format stream-json --output-format stream-json --include-partial-messages --verbose --permission-prompt-tool stdio --permission-mode default --tools ${TOOLS.join()} --strict-mcp-config --settings "$D/settings.json"${session ? ` --resume ${quoted(session)}` : ""} <> "$D/in" >> "$D/out" 3>&2 2> "$D/err"
`);
    rmSync(this.#in, { force: true });
    for (const path of [this.#out, join(folder, "err")]) writePrivate(path, "");
    this.#at = 0;
    this.#why = undefined;
    this.#isSignedOut = this.#isBroken = false;
    this.#keep({ cut: false, works: false, answered: [], given: undefined });
    this.#before = new Set((await this.runtime.read()).panes.map(({ id }) => id));
    let pane: string | null;
    try {
      pane = await this.runtime.change({ do: "new_workspace", folder: this.home, name: NAME }, access);
      if (pane === null) return "failed";
      this.#keep({ pane });
    } finally { this.#before = null; }
    // so every shell can say it, fish too, and the terminal ends with the program
    await begin(this.runtime, pane, () => `exec sh ${quoted(this.#start)}`, async () => undefined, access);
    const hello = crypto.randomUUID();
    let came = false;
    for (const end = Date.now() + START_MS; Date.now() < end; await Bun.sleep(WORKS_MS)) {
      this.#read();
      if (this.#why) return this.#why;
      if (this.#heard.has(hello)) return null;
      if (!this.#lives()) { if (came) return /No conversation found/.test(read(join(folder, "err"))) ? "lost" : "failed"; } else if (!came) {
        came = true;
        void this.#put({ type: "control_request", request_id: hello, request: { subtype: "initialize" } }, 0);
      }
    }
    return "failed";
  }

  /** Closes the terminal it had, and waits until what ran there is gone: two would write into one file. Throws where it is still there. */
  #clear(): Promise<void> { return this.#clears ??= this.#clearNow().finally(() => { this.#clears = undefined; }); }
  async #clearNow(): Promise<void> {
    const closes = async (): Promise<void> => {
      const { workspaces, panes } = await this.runtime.read();
      for (const workspace of workspaces) if (this.owns(workspace.name, panes.filter(({ id }) => workspace.panes.includes(id)))) await this.runtime.change({ do: "close_workspace", workspace: workspace.id });
    };
    // a runtime that is not there closes nothing, but the program can be ended all the same
    for (const ends of [closes, () => this.#kill()]) {
      await Promise.race([ends().catch(() => {}), Bun.sleep(END_MS)]);
      for (const end = Date.now() + END_MS; this.#lives() && Date.now() < end;) await Bun.sleep(WORKS_MS);
      if (!this.#lives()) break;
    }
    if (this.#lives()) throw new Error("What Collie ran in cannot be ended");
    // it finds its pipe closed, and what is still in it goes nowhere
    while (this.#writing) await Bun.sleep(WORKS_MS);
    this.#end();
  }
  /** Ends a program that does not hear its terminal close, with all it has started, if it is still the one that began there. */
  async #kill(): Promise<void> {
    const all = (await new Response(Bun.spawn(["ps", "-axww", "-o", "pid=,ppid=,command="], { stdin: "ignore", stdout: "pipe", stderr: "ignore" }).stdout).text()).split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter((line) => line !== null);
    const its = all.filter(([, pid, , command]) => pid === read(`${this.#start}.pid`).trim() && command!.includes(join(this.#folder, "settings.json"))).map(([, pid]) => pid!);
    for (const parent of its) its.push(...all.filter(([, , of]) => of === parent).map(([, pid]) => pid!));
    for (const pid of its) try { process.kill(Number(pid), "SIGKILL"); } catch { /* it ended by itself */ }
  }

  /** It runs no more: nobody waits for an answer, and nothing goes on. */
  #end(): void {
    const { status } = this;
    if (this.#works || this.asks.length > 0) this.#turns += 1;
    this.#works = false;
    this.asks = [];
    if (this.status !== status) this.#tell("state");
  }
  #drop(which: (ask: Ask) => boolean): void {
    const left = this.asks.filter((ask) => !which(ask));
    if (left.length === this.asks.length) return;
    this.asks = left;
    this.#tell("state");
  }

  /** Reads on for as long as it runs. */
  async #follow(): Promise<void> {
    if (this.#follows) return;
    this.#follows = true;
    for (let asked = 0; !this.#over; ) {
      if (Date.now() - asked >= RESTS_MS) {
        asked = Date.now();
        // it may have said something before it ended
        if (!this.#lives()) { this.#read(); break; }
      }
      this.#read();
      const { promise, resolve } = Promise.withResolvers<void>(), timer = setTimeout(resolve, this.#works && this.asks.length === 0 ? WORKS_MS : RESTS_MS);
      timer.unref();
      this.#wake = resolve;
      await promise;
      clearTimeout(timer);
    }
    this.#follows = false;
    if (!this.#over) this.#end();
  }

  /** Reads what it has said since, whole lines alone. */
  #read(): void {
    let file: number;
    try { file = openSync(this.#out, "r"); } catch { return; }
    try {
      const { size } = fstatSync(file), { words, status } = this, changes = this.#changes, now = performance.now();
      if (size < this.#at) this.#at = 0;
      for (let most = MOST_SAID, from = this.#at; this.#at < size;) {
        const some = Buffer.allocUnsafe(Math.min(most, size - this.#at)), end = some.subarray(0, readSync(file, some, 0, some.length, this.#at)).lastIndexOf(10) + 1;
        // a line may be longer than that, as of a picture, and one that is not whole yet waits
        if (end === 0 && some.length < most) break;
        if (end === 0) { most *= 2; continue; }
        if (this.#at === from) this.#came = now;
        this.#at += end;
        for (const line of some.toString("utf8", 0, end).split("\n")) if (line) this.#hear(line);
      }
      if (this.status !== status && this.#changes === changes) this.#tell("state");
      if (this.words !== words) this.#tell("words");
      // a question that is open and words that are not over are told by that file alone
      if (this.#at < MOST_SAID || now - this.#came < QUIET_MS || this.asks.length > 0 || (this.words && !this.words.over)) return;
      this.#keep({ works: this.#works, answered: [] });
      // a line that came between these two would be lost; were it the last one of a turn, Stop ends that all the same
      if (this.#at === fstatSync(file).size) { truncateSync(this.#out, 0); this.#at = 0; }
    } finally { closeSync(file); }
  }

  #hear(line: string): void {
    let said: z.infer<typeof Said>;
    // a line that a later version writes otherwise says nothing here
    try { said = Said.parse(JSON.parse(line)); } catch { return; }
    // a helper of its own writes no answer
    const { type, subtype, event, request, request_id: id } = said, own = !said.parent_tool_use_id;
    if (type === "ovis") this.#why = said.why === "not_installed" || said.why === "signed_out" ? said.why : undefined;
    else if (type === "system" && subtype === "init") {
      this.#works = true;
      if (said.session_id && said.session_id !== this.session) this.keep(said.session_id);
    } else if (type === "stream_event" && own && event) {
      const { words } = this, { content_block: block, delta } = event;
      if (event.type === "content_block_start" && block?.type === "text") this.words = { part: (words?.part ?? 0) + 1, text: "" };
      else if (delta?.type === "text_delta" && words && !words.over) this.words = { ...words, text: words.text + (delta.text ?? "") };
      else if (event.type === "content_block_stop" && words) this.words = { ...words, over: true };
    } else if (type === "assistant" && own) {
      if (said.error === "authentication_failed") this.#isSignedOut = true;
    } else if (type === "control_request" && request?.subtype === "can_use_tool" && id !== undefined) {
      if (!this.#known.answered?.includes(id)) { this.asks = [...this.asks, { id, use: request.tool_use_id, tool: request.tool_name ?? "", input: request.input ?? {}, description: request.description, asked: Date.now() }]; this.#tell("state"); }
    } else if (type === "control_cancel_request") this.#drop((ask) => ask.id === id);
    else if (type === "control_response") { if (said.response?.request_id) this.#heard.add(said.response.request_id); }
    else if (type === "user") {
      const uses = Results.safeParse(said.message?.content).data?.map(({ tool_use_id }) => tool_use_id) ?? [];
      this.#drop(({ use }) => use !== undefined && uses.includes(use));
    } else if (type === "result") {
      this.#works = false;
      this.#turns += 1;
      this.asks = [];
      if (this.words) this.words = { ...this.words, over: true };
      this.#tell("state");
    }
  }

  /** Writes down which conversation it is in, and where that has its record. */
  keep(session: string, record?: string): void { this.#keep({ session, record }); }
  /** On a full disk it is so for as long as this runs. */
  #keep(more: z.infer<typeof Kept>): void {
    this.#known = { ...this.#known, ...more };
    try { writePrivate(this.#kept, JSON.stringify(this.#known)); } catch { /* as said */ }
  }
}
