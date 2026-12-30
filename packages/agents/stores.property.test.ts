import { Database } from "bun:sqlite";
import { afterAll, expect, spyOn, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Records } from "./agent.ts";
import { AGENTS } from "./index.ts";

const SHOP = "/shop", root = realpathSync(mkdtempSync(join(tmpdir(), "stores-")));
/** Every variable that leads one of them to another store than the usual one. */
const NAMES = ["HOME", "USERPROFILE", "CODEX_HOME", "HERMES_HOME", "XDG_DATA_HOME", "OPENCODE_DB", "ANTIGRAVITY_APP_DATA_DIR", "DEVIN_SESSIONS_DIR"], before = NAMES.map((name) => process.env[name]);
afterAll(() => {
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  for (const folder of foldersIn(root)) chmodSync(folder, 0o755);
  rmSync(root, { recursive: true, force: true });
});
const foldersIn = (folder: string): string[] => [folder, ...readdirSync(folder, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? foldersIn(join(folder, entry.name)) : [])];
/** All there is in a folder, each file with its size and when it was written. The index of a log is anybody's to write. */
const all = (folder: string): string[] => readdirSync(folder, { recursive: true }).map(String).sort().map((name) => {
  const { size, mtimeNs } = statSync(join(folder, name), { bigint: true });
  return name.endsWith("-shm") ? name : `${name} ${size} ${mtimeNs}`;
});
const put = (path: string, ...lines: object[]): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join("")); };

/** The least of an agent's database that is read, and how its program writes a conversation there: `home` is where `given` leads. */
interface Kept { given: string; at: string; tables: readonly string[]; says: (store: Database, home: string, n: number) => void }
const id = (n: number): string => `01a2a8d5-814c-7e90-9128-${String(n).padStart(12, "0")}`, title = (n: number): string => `Order ${n}`;
const KEPT: Readonly<Record<string, Kept>> = {
  codex: {
    given: "CODEX_HOME", at: "state_5.sqlite", tables: ["threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT, source TEXT, archived INTEGER, updated_at INTEGER)"],
    says(store, home, n) {
      const path = join(home, `sessions/2026/12/30/rollout-2026-12-30T10-00-00-${id(n)}.jsonl`);
      put(path, { timestamp: "2026-12-30T10:00:00.000Z", type: "session_meta", payload: { id: id(n), cwd: SHOP, source: "cli" } });
      store.run("INSERT INTO threads VALUES (?, ?, ?, ?, 'cli', 0, ?)", [id(n), path, SHOP, title(n), n]);
    },
  },
  hermes: {
    given: "HERMES_HOME", at: "state.db", tables: [
      "sessions (id TEXT PRIMARY KEY, source TEXT, model_config TEXT, session_key TEXT, parent_session_id TEXT, started_at REAL, ended_at REAL, end_reason TEXT, last_activity_at REAL, cwd TEXT, title TEXT)",
      "messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_call_id TEXT, tool_calls TEXT, timestamp REAL, active INTEGER DEFAULT 1, compacted INTEGER DEFAULT 0)",
    ],
    says(store, _, n) {
      store.run("INSERT INTO sessions (id, source, started_at, cwd, title) VALUES (?, 'cli', ?, ?, ?)", [id(n), n, SHOP, title(n)]);
      store.run("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'user', 'build it', ?)", [id(n), n]);
    },
  },
  opencode: {
    given: "XDG_DATA_HOME", at: "opencode/opencode.db", tables: ["session_v2 (id TEXT, revert TEXT, directory TEXT, parent_id TEXT, title TEXT, time_updated INTEGER)", "session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT)"],
    says(store, _, n) {
      store.run("INSERT INTO session_v2 VALUES (?, NULL, ?, NULL, ?, ?)", [`ses_${n}`, SHOP, title(n), n]);
      store.run("INSERT INTO session_message VALUES (?, ?, 'user', 1, ?)", [`msg_${n}`, `ses_${n}`, JSON.stringify({ text: "build it" })]);
    },
  },
  agy: {
    given: "ANTIGRAVITY_APP_DATA_DIR", at: "conversation_summaries.db", tables: ["conversation_summaries (conversation_id TEXT, parent_conversation_id TEXT DEFAULT '', nesting_depth INTEGER DEFAULT 0, workspace_uris TEXT, title TEXT)"],
    says(store, home, n) {
      put(join(home, "brain", id(n), ".system_generated/logs/transcript_full.jsonl"), { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "<USER_REQUEST>\nbuild it\n</USER_REQUEST>" });
      store.run("INSERT INTO conversation_summaries (conversation_id, workspace_uris, title) VALUES (?, ?, ?)", [id(n), JSON.stringify([pathToFileURL(SHOP).href]), title(n)]);
    },
  },
  devin: {
    given: "DEVIN_SESSIONS_DIR", at: "cli/sessions.db", tables: [
      "sessions (id TEXT PRIMARY KEY, working_directory TEXT, last_activity_at INTEGER, title TEXT, main_chain_id INTEGER, workspace_dirs TEXT, hidden INTEGER DEFAULT 0)",
      "message_nodes (session_id TEXT, node_id INTEGER, parent_node_id INTEGER, chat_message TEXT, metadata TEXT)", "subagent_heads (session_id TEXT, agent_id TEXT, chain_node_id INTEGER)",
    ],
    says(store, _, n) {
      store.run("INSERT INTO sessions (id, working_directory, last_activity_at, title, main_chain_id) VALUES (?, ?, ?, ?, 0)", [`fox-${n}`, SHOP, n, title(n)]);
      store.run("INSERT INTO message_nodes VALUES (?, 0, NULL, ?, NULL)", [`fox-${n}`, JSON.stringify({ message_id: "m0", role: "user", content: "build it", metadata: { created_at: "2026-12-30T10:00:00.000Z", telemetry: { source: "user" }, extensions: { "chisel/client-message-id": "c" } } })]);
    },
  },
  muse: {
    given: "XDG_DATA_HOME", at: "muse/session-index.db", tables: ["sessions (session_id TEXT, session_log_path TEXT, updated_at_us INTEGER, workspace_root TEXT, session_name TEXT, effective_long_title TEXT)"],
    says(store, home, n) {
      const path = join(home, "muse/sessions/2026/12/30", id(n), "session.jsonl");
      mkdirSync(dirname(path), { recursive: true });
      cpSync(join(import.meta.dir, "muse/recordings/1.5.5-talk.jsonl"), path);
      store.run("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, NULL)", [id(n), path, n, SHOP, title(n)]);
    },
  },
};
const recordsOf = (agent: string): Records => AGENTS.find((one) => one.id === agent)!.records!;

/** What the list of earlier conversations of a folder reads of an agent, and then the chat of each: their names. */
async function listed(records: Records): Promise<string[]> {
  const found = await records.of({ folder: SHOP, processes: [], session: null, past: true });
  return (await Promise.all(found.map(async (record) => {
    await Promise.all([records.mark(record), records.read(record), records.first?.(record)]);
    return (await records.about(record))?.title ?? [];
  }))).flat().sort();
}

/**
 * Who has the store: its program has ended, and took the log along; it has it open; it was killed, and both files of the log
 * are left; or somebody put back a copy without the index, and nobody can read the log in it without making one.
 */
const HOLDS = ["ended", "open", "killed", "copied"] as const;
const place = fc.string({ unit: fc.constantFrom("a", " ", "%", "#", "?", "&", "+", "'", "é", "한", "%41"), minLength: 1, maxLength: 6 }).map((name) => `${name}s`);

let runs = 0;
test.skipIf(process.platform === "win32")("whatever is read of an agent's own database leaves nothing beside it, and tells all that its program wrote, also where nobody may write (#1499, #2446)", async () => {
  const mayAll = process.getuid?.() === 0;
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(KEPT)), fc.boolean(), fc.constantFrom(...HOLDS), fc.boolean(), fc.boolean(), fc.nat(2), fc.nat(2), place, async (agent, logs, holds, linked, closed, more, last, name) => {
    const kept = KEPT[agent]!, folder = join(root, `${++runs}`), home = join(folder, name), path = join(home, kept.at), real = linked ? join(folder, "elsewhere", basename(path)) : path, made = join(folder, "made");
    for (const each of [dirname(path), dirname(real)]) mkdirSync(each, { recursive: true });
    const writes = new Database(made);
    for (const words of [`journal_mode = ${logs ? "WAL" : "DELETE"}`, "synchronous = OFF", "wal_autocheckpoint = 0"]) writes.run(`PRAGMA ${words}`);
    for (const table of kept.tables) writes.run(`CREATE TABLE ${table}`);
    const says = (from: number, to: number): void => { for (let n = from; n < to; n++) kept.says(writes, home, n); };
    says(0, 1 + more);
    writes.run("PRAGMA wal_checkpoint(TRUNCATE)");
    // the last ones stand in the log alone, until its program ends
    says(1 + more, 1 + more + last);
    if (holds === "ended") writes.close();
    for (const end of ["", ...!logs || holds === "ended" ? [] : holds === "copied" ? ["-wal"] : ["-wal", "-shm"]]) cpSync(made + end, real + end);
    if (holds !== "ended") writes.close();
    if (linked) symlinkSync(real, path);
    const program = holds === "open" ? new Database(real) : null;
    program?.query("SELECT count(*) FROM sqlite_master").all();
    if (closed && !mayAll) chmodSync(dirname(real), 0o555);
    for (const each of NAMES) delete process.env[each];
    process.env["HOME"] = folder;
    process.env[kept.given] = home;
    try {
      const stood = all(folder);
      expect(await listed(recordsOf(agent))).toEqual(Array.from({ length: 1 + more + (logs && holds === "copied" ? 0 : last) }, (_, n) => title(n)));
      expect(all(folder)).toEqual(stood);
    } finally { program?.close(); }
  }), { numRuns: 80, examples: Object.keys(KEPT).flatMap((agent) => [[agent, true, "ended", false, false, 1, 0, "home"], [agent, true, "ended", false, true, 1, 0, "home"], [agent, true, "open", true, false, 0, 1, "home"]]) });
});

test("no agent's folder opens a database by itself: how that is done stands in one place (#1499, #2446)", () => {
  const opens = [...new Bun.Glob("**/*.ts").scanSync({ cwd: import.meta.dir })].filter((name) => !/\.test\.ts$/.test(name) && /\bnew Database\(/.test(readFileSync(join(import.meta.dir, name), "utf8")));
  expect(opens).toEqual(["stores.ts"]);
});

test.skipIf(process.platform === "win32")("a conversation is told as it stood at one time, also where its program writes all of it anew and ends while it is read (#1499, #2446)", async () => {
  const long = "a line of the order that nobody reads to its end ".repeat(40), words = (time: string, n: number): string => `${time} ${n} ${long}`;
  await fc.assert(fc.asyncProperty(fc.constantFrom("hermes", "opencode"), fc.integer({ min: 1, max: 60 }), fc.integer({ min: 1, max: 4 }), fc.boolean(), async (agent, many, when, stays) => {
    const kept = KEPT[agent]!, home = join(root, `${++runs}`), path = join(home, kept.at), record = `${path}#one`;
    mkdirSync(dirname(path), { recursive: true });
    const writes = (time: string): Database => {
      const store = new Database(path);
      for (const pragma of ["journal_mode = WAL", "synchronous = OFF"]) store.run(`PRAGMA ${pragma}`);
      for (const table of kept.tables) store.run(`CREATE TABLE IF NOT EXISTS ${table}`);
      store.transaction(() => {
        for (const table of kept.tables) store.run(`DELETE FROM ${table.split(" ")[0]!}`);
        // it stands elsewhere in the file each time
        store.run(`CREATE TABLE ${time} AS SELECT * FROM sqlite_master`);
        store.run(agent === "hermes" ? "INSERT INTO sessions (id, source, started_at, cwd) VALUES ('one', 'cli', 1, '/shop')" : "INSERT INTO session_v2 VALUES ('one', NULL, '/shop', NULL, NULL, 1)");
        for (let n = 1; n <= many; n++) if (agent === "hermes") store.run("INSERT INTO messages (id, session_id, role, content, timestamp) VALUES (?, 'one', 'user', ?, 1)", [n, words(time, n)]);
          else store.run("INSERT INTO session_message VALUES (?, 'one', 'user', ?, ?)", [`msg_${n}`, n, JSON.stringify({ text: words(time, n) })]);
      })();
      store.run("PRAGMA wal_checkpoint(TRUNCATE)");
      return store;
    };
    writes("before").close();
    let asked = 0, program: Database | null = null;
    const query = Reflect.get(Database.prototype, "query") as (this: Database, sql: string) => unknown, asks = spyOn(Database.prototype, "query").mockImplementation(function (this: Database, sql: string) {
      if (++asked === when) { program = writes("since"); if (!stays) program.close(); }
      return query.call(this, sql);
    } as never);
    try {
      const { entries } = (await recordsOf(agent).read(record))!, told = entries.map((entry) => "text" in entry ? entry.text : ""), time = asked < when || told[0]?.startsWith("before") ? "before" : "since";
      expect(told).toEqual(Array.from({ length: many }, (_, n) => words(time, n + 1).trim()).slice(-told.length));
      expect(told.length).toBeGreaterThanOrEqual(Math.min(many, 40));
    } finally { asks.mockRestore(); if (stays) (program as Database | null)?.close(); }
  }), { numRuns: 40, examples: [["hermes", 60, 1, false], ["opencode", 60, 2, false]] });
});
