import { Database } from "bun:sqlite";
import { expect, it, setSystemTime, spyOn } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { banner, card, head, lowest, recorded, type Said, talk } from "../../../packages/agents/codex/drawn.fixture.ts";
import { Chats, nameOf } from "../../../packages/api/chats.ts";
import type { Runtime } from "../../../packages/api/runtime.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import * as locks from "../agents/codex/codex-held-threads.ts";
import * as homes from "../agents/codex/codex-home.ts";
import * as servers from "../agents/codex/tmux-terminal.ts";
import * as herdr from "../herdr/client.ts";
import * as starts from "../platform/process-start.ts";
import * as sockets from "../platform/unix-peer.ts";
import * as windows from "../platform/windows-processes.ts";
import * as restartManager from "../platform/windows-restart-manager.ts";
import { proving } from "./next-held.ts";

/** How a Codex may stand in its pane, and what may come to pass there. Between two events so much time goes by, as nobody ends a turn, goes to another conversation and has that at work within three seconds. */
const setting = fc.record({
  line: fc.constantFrom("none", "alone", "first", "last"), front: fc.constantFrom("native", "launcher", "shell"), windows: fc.boolean(), server: fc.constantFrom("own", "own", "here", "elsewhere"),
  inline: fc.boolean(), ruled: fc.boolean(), cols: fc.constantFrom(40, 52, 80, 120), rows: fc.constantFrom(20, 36), alike: fc.boolean(), hook: fc.boolean(),
});
const TAKES = { types: 300, deletes: 300, lists: 800, closes: 300, begins: 1_000, runs: 1_500, quotes: 1_500, ends: 1_500, asks: 1_000, allows: 800, unsure: 300, knows: 300, scrolls: 500, returns: 300, cards: 1_000, new: 1_500, resumes: 4_000, forks: 1_500, gap: 100, waits: 60_000, restarts: 5_000, again: 4_000 };
type Does = keyof typeof TAKES;
const event = fc.record({ does: fc.constantFrom(...Object.keys(TAKES) as Does[]), n: fc.nat(3), looked: fc.boolean() });
type Setting = typeof setting extends fc.Arbitrary<infer One> ? One : never;
type Event = typeof event extends fc.Arbitrary<infer One> ? One : never;

const LINES = { none: ["model-with-reasoning", "current-dir", "thread-name"], alone: ["thread-id"], first: ["model-with-reasoning", "thread-id", "current-dir"], last: ["model-with-reasoning", "current-dir", "thread-name", "thread-id"] };
const NAMES = ["harbor", "orchard", "quarry", "lantern", "meadow", "copper", "garden", "station", "violin", "window", "bakery", "castle"];
/** The end of each conversation there, where they are alike. */
const NOTICE = ["And the notice?", "You received this notice because you subscribed to the results of the nightly build."] as const;

interface Thread { id: string; name: string; said: Said[]; path: string; written: boolean; of?: Thread; /** So many of its words are of the one it was forked from, and so many lines. */ from: number; first: number }

/** One Codex in a pane beside another one, both on the server that the terminals of a home share, with Codex's own list, records and locks. */
class Pane {
  #threads: Thread[] = [];
  #now: Thread;
  #above: string[] = [];
  #screen = "";
  #turn = false;
  #asks: string | undefined;
  #draft: string | undefined;
  #lists = false;
  #unsure = false;
  #gap = false;
  #up = false;
  /** Behind so many of its words it was asked for /status. */
  #cards: number[] = [];
  /** What herdr says of it by Codex's own hook: after /new and /resume the one before until something is said, and that of which a fork was made for good. */
  #reported: string | null = null;
  #seq = 1;
  #written = 0;
  /** No process of this PC. */
  #pid = 2 ** 30;
  #writes: string | undefined;
  readonly other: Thread;
  chats: Chats;
  constructor(readonly root: string, readonly run: number, readonly how: Setting, readonly list: Database) {
    this.other = this.#thread();
    this.#exchange(this.other, how.alike);
    this.#now = this.#thread();
    this.#exchange(this.#now, how.alike);
    const old = this.#thread();
    this.#exchange(old, how.alike);
    this.chats = new Chats(this.runtime);
  }
  get now(): Thread { return this.#now; }
  get cwd(): string { return `/srv/shop${this.run}`; }
  get rests(): boolean { return !this.#turn && !this.#lists && !this.#up; }
  /** Its line for messages is there, with the status under it. */
  get open(): boolean { return this.#asks === undefined && !this.#lists; }
  get shell(): number { return this.#pid + 2; }
  /** On a server that somebody runs, where that is told from what an address names. */
  get remote(): boolean { return this.how.server !== "own" && !this.how.windows; }
  /** Its conversations are on another PC. */
  get away(): boolean { return this.remote && this.how.server === "elsewhere"; }
  get asks(): boolean { return this.#asks !== undefined; }
  /** Its status line has the whole ID. */
  get named(): boolean { return !this.#gap && !this.remote && this.how.line !== "none" && this.open && this.#rows().slice(-4).join("").replaceAll(" ", "").includes(this.#now.id); }
  /** The lines of its own that stand there, and those that all of them have where they are alike. */
  #sight(): { last: string; own: string[]; common: string[] } {
    const bare = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 40), there = this.#rows(), screen = there.slice(Math.max(0, there.lastIndexOf(banner[1]!))).map((row) => row.replace(/[^\p{L}\p{N}]/gu, "")).join("");
    const lines = this.#now.said.slice(this.#now.from).flatMap((one) => "user" in one ? one.user.split("\n") : "answer" in one ? one.answer.split("\n") : "ran" in one ? one.ran : []), seen = lines.map(bare).filter((line) => line && screen.includes(line)), common = NOTICE.map(bare);
    return { last: bare(lines.at(-1) ?? ""), own: seen.filter((line) => !common.includes(line)), common: common.filter((line) => screen.includes(line)) };
  }
  /** So much of its own stands there as its words are known by: its last line, if that is a long one or has another beside it, and one that no other conversation has. */
  get told(): boolean { const { last, own, common } = this.#sight(); return own.length > 0 && [...own, ...common].includes(last) && (last.length === 40 || own.length + common.length > 1); }
  /** Nothing stands there but what the others end with too. */
  get alike(): boolean { const { own, common } = this.#sight(); return own.length === 0 && common.length > 0; }
  /** Of its words nothing but the end of one stands over the card that came last. */
  get covered(): boolean { const there = this.#rows(), over = there.slice(0, there.findLastIndex((row) => row.startsWith("›"))); return this.rests && this.#cards.at(-1) === this.#now.said.length && over.includes(card[2]!) && !over.some((row) => /^[›•]/.test(row)); }
  get works(): boolean { return this.#turn; }
  get up(): boolean { return this.#up; }
  get spoken(): boolean { return this.#now.said.length > this.#now.from; }

  #thread(of?: Thread): Thread {
    const n = this.#threads.length, id = `01a2${this.run.toString(16).padStart(4, "0")}-${(0xc000 + n).toString(16)}-7000-8000-${(this.run * 100 + n).toString(16).padStart(12, "0")}`;
    const path = join(this.root, "sessions", "2026", "12", "30", `rollout-2026-12-30T10-00-00-${id}.jsonl`), said = of ? [...of.said] : [];
    const thread: Thread = { id, name: `The ${NAMES[n % NAMES.length]} ${n}`, said, path, written: false, ...of && { of }, from: said.length, first: of ? of.first + readFileSync(of.path, "utf8").split("\n").length - 1 : 0 };
    this.#threads.push(thread);
    if (of) this.#write(thread, []);
    return thread;
  }
  #write(thread: Thread, said: readonly Said[]): void {
    const { of } = thread;
    if (!thread.written) {
      writeFileSync(thread.path, `${JSON.stringify(head(thread.id, this.cwd, of && { id: of.id, lines: thread.first, bytes: readFileSync(of.path).length }))}\n`);
      thread.written = true;
    }
    appendFileSync(thread.path, recorded(said, thread.said.length, new Date().toISOString()).map((line) => `${JSON.stringify(line)}\n`).join(""));
    thread.said.push(...said);
    this.list.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, ?, 'cli', ?, NULL) ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at").run(thread.id, thread.path, this.cwd, ++this.#written, thread.name);
  }
  #words(thread: Thread, about: string): string { return `${about} the ${thread.name.slice(4)} as it stands in part ${thread.said.length} of the book, and nothing else`; }
  #exchange(thread: Thread, notice: boolean): void {
    this.#write(thread, [{ user: this.#words(thread, "Look at") }, { answer: `${this.#words(thread, "I have looked at")}.\n${this.#words(thread, "All is well with")}.` }, { over: true }]);
    if (notice) this.#write(thread, [{ user: NOTICE[0] }, { answer: NOTICE[1] }, { over: true }]);
  }

  #status(): string[] {
    const { id, name } = this.#now, items = { "model-with-reasoning": "gpt-6 high", "current-dir": "/srv/shop", "thread-name": name, "thread-id": id };
    return LINES[this.how.line].map((item) => items[item as keyof typeof items]);
  }
  #talk(): string[] {
    const parts = [...this.#now.said, ...this.#writes === undefined ? [] : [{ answer: this.#writes }]], cardAt = (at: number): string[] => this.#cards.flatMap((one) => one === at ? card : []);
    return [...banner, ...cardAt(0), ...parts.flatMap((one, at) => [...talk([one], this.how.cols), ...cardAt(at + 1)])];
  }
  #rows(): string[] {
    const { cols, ruled, rows } = this.how, low = lowest({ cols, ruled, status: this.#status(), works: this.#turn, draft: this.#draft, asks: this.#asks, lists: this.#lists }), all = [...this.#above, ...this.#talk()];
    // it scrolls by itself where it has the screen, and leaves its line there
    if (this.#up) return [...all.slice(-90, -30), "        ↓ Back to bottom · esc", ...low.slice(low.indexOf(ruled ? "─".repeat(cols) : ""))].slice(-rows);
    return [...all, ...low].slice(this.how.inline ? -300 : -rows);
  }
  get state(): "working" | "blocked" | "unknown" | "idle" { return this.#asks !== undefined ? "blocked" : this.#unsure ? "unknown" : this.#turn ? "working" : "idle"; }
  #leave(...left: string[]): void { this.#above = this.how.inline ? [...this.#above, ...this.#talk(), ...left] : []; this.#cards = []; }

  /** False where this cannot come to pass now. */
  does({ does, n }: Event): boolean {
    const rests = this.rests && !this.#unsure, quoted = this.#threads.filter((one) => one !== this.#now && one.written)[n % 2]!;
    const go = (thread: Thread): true => { this.#leave(); this.#reported ??= this.#now.id; this.#now = thread; this.#draft = undefined; return true; };
    const text = quoted.said.flatMap((one) => "answer" in one ? one.answer : [])[0]!;
    switch (does) {
      case "types": if (!this.open) return false; this.#draft = ["a", "Go on and fix it", text, `codex resume ${quoted.id}\n\n${quoted.id} · /srv/shop`][n]; return true;
      case "deletes": if (this.#draft === undefined) return false; this.#draft = undefined; return true;
      case "lists": if (!rests || this.#draft !== undefined) return false; return this.#lists = true;
      case "closes": if (!this.#lists) return false; this.#lists = false; return true;
      case "begins": if (!rests) return false; if (!this.#now.of) this.#reported = null; this.#draft = undefined; this.#turn = true; this.#seq++; this.#write(this.#now, [{ user: this.#words(this.#now, "Look at") }]); return true;
      case "runs": if (!this.#turn || !this.open || this.#writes !== undefined) return false; this.#write(this.#now, [{ ran: `cat ${this.#now.name.slice(4).replace(" ", "/")}/part-${this.#now.said.length}.md`, printed: Array.from({ length: n < 2 ? 1 : 12 }, (_, at) => n % 2 ? text : `row ${at} of what it printed\nand another one`).join("\n") }]); return true;
      case "quotes": if (!this.#turn || !this.open) return false; this.#writes = `The other one says:\n${text.split("\n").map((line) => `> ${line}`).join("\n")}`; return true;
      case "scrolls": if (this.how.inline || !this.open || this.#up || this.#talk().length < 40) return false; return this.#up = true;
      case "returns": if (!this.#up) return false; this.#up = false; return true;
      case "cards": if (!rests) return false; this.#cards.push(this.#now.said.length); return true;
      case "asks": if (!this.#turn || !this.open || this.#up || this.#draft !== undefined) return false; if (this.#writes !== undefined) { this.#write(this.#now, [{ answer: this.#writes }]); this.#writes = undefined; } this.#write(this.#now, [{ ran: `touch ${this.#now.name.slice(4).replace(" ", "/")}/part-${this.#now.said.length}` }]); this.#asks = `touch ${this.#now.name.slice(4).replace(" ", "/")}/part-${this.#now.said.length - 1}`; this.#seq++; this.#unsure = false; return true;
      case "allows": if (this.#asks === undefined) return false; this.#asks = undefined; this.#seq++; return true;
      case "ends": if (!this.#turn || !this.open) return false; this.#write(this.#now, [{ answer: this.#writes ?? `${this.#words(this.#now, "I have looked at")}.\n${this.#words(this.#now, "All is well with")}.` }, { over: true }]); this.#writes = undefined; this.#turn = false; this.#unsure = false; this.#seq++; return true;
      case "unsure": if (this.#unsure || this.asks) return false; this.#unsure = true; this.#seq++; return true;
      case "knows": if (!this.#unsure) return false; this.#unsure = false; this.#seq++; return true;
      case "new": return rests && go(this.#thread());
      case "resumes": return rests && go(this.#threads.filter((one) => one !== this.#now && one !== this.other && one.written)[n % 2] ?? this.#thread());
      case "forks": return rests && this.#now.written && go(this.#thread(this.#now));
      // on a server of its own it is asked for them once
      case "gap": return this.#gap = !this.remote;
      case "restarts": this.chats = new Chats(this.runtime); return true;
      case "again": if (!rests) return false; this.#pid += 10; this.#leave(`To continue this session, run codex resume ${this.#now.id}`, "$ codex"); this.#reported = null; this.#now = this.#thread(); this.#draft = undefined; return true;
      case "waits": return true;
    }
  }

  #on(): string[] { return this.remote ? ["--remote", this.away ? "wss://build.example/codex" : `unix://${this.root}/codex.sock`] : []; }
  /** What herdr names in front: of a launcher or a shell on Windows that alone, and elsewhere it and what it runs. */
  front(): { pid: number; name: string; argv: string[] }[] {
    const { windows, front } = this.how, native = { pid: this.#pid, name: windows ? "codex.exe" : "codex", argv: [windows ? "C:\\npm\\codex.exe" : "/opt/codex/bin/codex", ...this.#on()] };
    if (front === "native") return [native];
    const before = front === "launcher" ? { pid: this.#pid + 1, name: "node", argv: windows ? ["C:\\nodejs\\node.exe", "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js"] : ["node", "/usr/local/bin/codex.js", ...this.#on()] } : { pid: this.shell, name: windows ? "pwsh.exe" : "bash", argv: windows ? ["pwsh.exe"] : ["bash", "./start.sh"] };
    return windows ? [before] : [before, native];
  }
  /** The processes of Windows: a shell, npm's launcher, Codex and the server that its terminals share. */
  table(): windows.ProcessRow[] {
    const shell = { pid: this.shell, parent: 500, path: "C:\\ps\\pwsh.exe", commandLine: "pwsh.exe", started: 80 }, launcher = { pid: this.#pid + 1, parent: shell.pid, path: "C:\\nodejs\\node.exe", commandLine: "C:\\nodejs\\node.exe C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js", started: 85 };
    const native = { pid: this.#pid, parent: this.how.front === "native" ? shell.pid : launcher.pid, path: "C:\\npm\\codex.exe", commandLine: "C:\\npm\\codex.exe", started: 90 }, server = { pid: 9, parent: 1, path: "C:\\npm\\codex.exe", commandLine: "C:\\npm\\codex.exe app-server", started: 70 };
    return [shell, ...this.how.front === "native" ? [] : [launcher], native, server];
  }
  get report() { return this.how.hook ? { source: "herdr:codex", agent: "codex", kind: "id", value: this.#reported ?? this.#now.id } : undefined; }
  own(): HerdrPane { return { pane_id: "p", terminal_id: "t", workspace_id: "w", tab_id: "w:t", agent: "codex", agent_status: this.state, cwd: this.cwd, foreground_cwd: this.cwd, focused: true, revision: 0, grid: { cols: this.how.cols, rows: this.how.rows }, ...this.report && { agent_session: this.report } } as HerdrPane; }
  held(): Map<string, locks.HeldThread> | null {
    const lost = this.#gap;
    this.#gap = false;
    return lost ? null : new Map(this.#threads.filter(({ written }) => written).map(({ id }) => [id, { pid: 9, loadedAt: 1, exec: false }]));
  }
  text(): string { return this.#screen = this.#rows().join("\n"); }
  readonly runtime: Runtime = proving({
    kind: "herdr", state: async (pane: string) => pane === "p" ? { agent: "codex", status: this.state, mark: `t.${this.#seq}`, since: null } : null,
    history: async () => this.text(), screen: async () => this.text(),
    running: async () => ({ folder: this.cwd, processes: this.front().map(({ pid, argv }) => ({ pid, argv })), session: this.report?.value ?? null, ...this.report && { report: this.report } }),
  } as unknown as Runtime);
  toString(): string { return `${this.#screen}\n--- ${this.state}, in ${this.#now.id} "${this.#now.name}"`; }
}

const plain: Setting = { line: "none", front: "native", windows: false, server: "own", inline: false, ruled: true, cols: 80, rows: 36, alike: false, hook: false }, low: Setting = { ...plain, ruled: false, cols: 40, rows: 20 };
const seen = (...does: (Does | [Does, number])[]): Event[] => does.map((one) => ({ does: typeof one === "string" ? one : one[0], n: typeof one === "string" ? 0 : one[1], looked: true }));
const unseen = (...does: Parameters<typeof seen>): Event[] => seen(...does).map((one) => ({ ...one, looked: false }));
const EXAMPLES: [Setting, Event[]][] = [
  // one letter in the line, and a question before a command, with the status line that Ovis writes
  [{ ...plain, line: "last" }, seen("types", "deletes", "begins", "ends")],
  // what somebody writes there may look like the status line of another one
  [{ ...low, line: "alone" }, seen(["types", 3])],
  [{ ...plain, line: "last" }, seen("begins", "asks", "allows")],
  [{ ...plain, line: "first" }, seen("begins", "unsure", "asks")],
  // npm's launcher or a shell in front, on Windows alone
  [{ ...plain, line: "last", front: "launcher" }, seen("begins")],
  [{ ...plain, line: "alone", front: "launcher", windows: true }, seen("begins")],
  [{ ...plain, line: "alone", front: "shell", windows: true }, seen("begins")],
  // a fork shows the words of the one before until something is said there: its ID alone tells, and not what herdr has heard
  [{ ...low, line: "first" }, seen("forks", "lists")],
  [{ ...low, line: "first", hook: true }, seen("forks", "lists")],
  [{ ...low, line: "first", front: "launcher" }, [...unseen("forks"), ...seen("types")]],
  [{ ...low, line: "alone" }, [...unseen("forks"), ...seen("types")]],
  // a tool prints what another conversation says, and the answer quotes it; or it fills a low window
  [plain, seen("begins", ["runs", 3], "quotes", "ends")],
  [low, [...unseen("begins"), ...seen(["runs", 2])]],
  // a second one in the same terminal
  [{ ...plain, inline: true }, seen("again", "begins", "ends")],
  // on a server that somebody runs on this PC, and on one elsewhere
  [{ ...plain, server: "here" }, seen("begins", "ends", "resumes")],
  [{ ...plain, server: "elsewhere" }, seen("begins")],
  // /status under what was said, and in a low window in its place
  [plain, seen("cards")],
  [low, seen("cards", "types", "deletes", "begins", "ends")],
  // while nothing proves the ID that stands under it, or nothing is written of the one that has it
  [{ ...low, line: "first" }, [...unseen("resumes"), ...seen("lists"), ...unseen("closes", "cards", "gap"), ...seen("types")]],
  [{ ...low, line: "first" }, [...unseen(["resumes", 3], "cards"), ...seen("types")]],
  // and with nothing but its first row in sight, over the sign that somebody looks further up
  [low, seen("cards", "cards", "begins", "scrolls", "returns")],
];

const LIST = "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, archived INTEGER, agent_role TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, name TEXT, title TEXT)";

it.skipIf(process.platform === "win32")("a Codex pane's chat never shows another conversation as certain, and never loses its own while the same process shows the same thread (#6935, #5490, #2426, #2430, #3582, #6932, #6606, #7640, #8884)", () => withTempDir("next-codex-", async (root) => {
  const NAMED = ["HOME", "USERPROFILE", "CODEX_HOME"], before = NAMED.map((name) => process.env[name]), platform = process.platform;
  for (const name of NAMED) process.env[name] = root;
  const sessions = join(root, "sessions");
  writeFileSync(join(root, "codex.sock"), "");
  using list = new Database(join(root, "state_5.sqlite"));
  // nothing of it is to last
  list.exec(`PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY; ${LIST}`);
  let pane!: Pane, runs = 0, time = Date.parse("2026-12-30T12:00:00.000Z");
  using _pane = spyOn(herdr, "paneGet").mockImplementation(async () => pane.own());
  using _info = spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: pane.shell, foreground_processes: pane.front() }) as never);
  using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: pane.text(), truncated: false }) as never);
  using _held = spyOn(locks, "heldThreadIds").mockImplementation(async () => pane.held());
  using _home = spyOn(homes, "certainProcessCodexHome").mockImplementation(async () => root);
  using _windowsHome = spyOn(homes, "windowsCodexHome").mockImplementation(async () => root);
  using _born = spyOn(starts, "processStartIdentity").mockImplementation((pid) => pid);
  using _alive = spyOn(starts, "processAlive").mockReturnValue(true);
  using _table = spyOn(windows, "tryWindowsProcessTable").mockImplementation(async () => pane.table());
  using _birth = spyOn(windows, "windowsProcessStarted").mockImplementation((pid) => pane.table().find((row) => row.pid === pid)?.started);
  using _server = spyOn(servers, "codexProcessArgv").mockImplementation((pid) => pid === 9 ? ["/opt/codex/bin/codex", "app-server", "--listen", `unix://${root}/codex.sock`] : null);
  using _socket = spyOn(sockets, "socketListener").mockImplementation(async (path, pid) => pid === 9 && path.endsWith("/codex.sock") ? "listens" : null);
  using _users = spyOn(restartManager, "windowsFileUsersAsync").mockResolvedValue([]);
  const later = (ms: number): void => { setSystemTime(time += ms); };
  using _sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => { later(Number(ms)); });
  try {
    await fc.assert(fc.asyncProperty(setting, fc.array(event, { minLength: 1, maxLength: 12 }), async (how, events) => {
      Object.defineProperty(process, "platform", { value: how.windows ? "win32" : "linux" });
      windows.forgetWindowsProcessTable();
      writeFileSync(join(root, "config.toml"), `[tui]\nstatus_line = ${JSON.stringify(LINES[how.line])}\n`);
      list.exec("DELETE FROM threads");
      rmSync(sessions, { recursive: true, force: true });
      mkdirSync(join(sessions, "2026", "12", "30"), { recursive: true });
      later(60_000);
      pane = new Pane(root, ++runs, how, list);
      // since this conversation came: whether its chat was certain of it, and had read its ID, and whether anything there told it from the one it was forked from
      let certain = false, byId = false, told = false, sure = false, seenAt = 0, trail = "";
      const look = async (): Promise<void> => {
        windows.forgetWindowsProcessTable();
        const { now, chats, named } = pane, found = await chats.find("p"), read = await chats.read("p", { once: true }), say = (what: string): string => `${what}\n${trail}\n${pane.toString()}`;
        const record = found.chat && !found.disputed ? basename(found.chat.record) : undefined, own = basename(now.path);
        // nothing that this PC has is of a server elsewhere, whatever words it shows
        if (pane.away) return expect([found.chat ?? null, read.from === "record" ? read.entries : []], say("shows one of this PC")).toEqual([null, []]);
        // a fork in which nobody has said anything is told by its ID alone, and so are two of which only the same words are in sight
        told ||= named || (pane.spoken && !pane.alike);
        if (found.chat?.sure && told) expect(found.chat.record, say("certain of another one")).toBe(now.path);
        if (named && pane.spoken && now.written) expect([record, found.chat?.sure], say("does not follow its ID")).toEqual([own, true]);
        // the words of its last exchange stand there, under whatever another one has left in the terminal
        if (pane.rests && pane.told && now.from === 0) expect([record, found.chat?.sure], say("not found by its last words")).toEqual([own, true]);
        // without an ID nobody can tell where it rests and nothing of it stands there, or somebody looks further up in it
        if (certain && (byId || (pane.told && !pane.up) || (pane.works && sure))) expect([read.from, record], say("lost its own")).toEqual(["record", own]);
        // a card that hides them all says nothing of whose it is, so it is the one that it was just now
        if (pane.covered && sure && time - seenAt < 3_000) expect([record, found.chat?.sure], say("lost behind a card")).toEqual([own, true]);
        // what is meant for it goes there, as the answer to a card, and nothing that is meant for the other pane's
        if (found.chat?.sure && (pane.works || (pane.told && !pane.up && now.from === 0 && !how.alike))) expect(await chats.hasLeft("p", nameOf(now.path)), say("takes nothing that is meant for it")).toBe(false);
        expect(await chats.hasLeft("p", nameOf(pane.other.path)), say("takes what is meant for another one")).toBe(true);
        sure = found.chat?.sure === true && found.chat.record === now.path;
        certain ||= sure;
        seenAt = time;
        byId ||= named && sure;
      };
      await look();
      for (const one of events) {
        const was = pane.now, { chats } = pane;
        if (!pane.does(one)) continue;
        if (pane.now !== was || pane.chats !== chats) certain = byId = told = sure = false;
        trail += ` ${one.does}${one.n}${one.looked ? "" : "(unseen)"}`;
        later(TAKES[one.does]);
        if (one.looked) await look();
      }
    }), { numRuns: 60, examples: EXAMPLES });
  } finally {
    setSystemTime();
    Object.defineProperty(process, "platform", { value: platform });
    NAMED.forEach((name, at) => { if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at]; });
  }
}), 60_000);
