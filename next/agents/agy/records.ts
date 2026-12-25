import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Records, Running } from "../agent.ts";
import { homedir } from "../homes.ts";
import { type Json, jsonlRecords, type Named, planOf, type Told } from "../jsonl.ts";
import { ownedLock, recordFromLock } from "./presence.ts";

const homeDir = (): string => process.env["ANTIGRAVITY_APP_DATA_DIR"] || join(homedir(), ".gemini", "antigravity-cli");
export const brain = (): string => join(homeDir(), "brain");
/** The record of a conversation, in its folder there. */
const LOG = join(".system_generated", "logs", "transcript_full.jsonl");

/** How a side question begins: never the conversation of a pane, whatever words of one stand in it. */
export const BESIDE = "<ovis-side-question/>";
/** Whether a transcript is a side question or a helper's (first line SYSTEM_MESSAGE), cached once line 1 is written. */
const ignored = new Map<string, boolean>();
async function isIgnored(path: string): Promise<boolean> {
  const known = ignored.get(path);
  if (known !== undefined) return known;
  const head = await Bun.file(path).slice(0, 1_000).text().catch(() => ""), first = head.split("\n", 1)[0] ?? "";
  const isBeside = head.split(`"content":"<USER_REQUEST>\\n`)[1]?.startsWith(BESIDE) === true || head.split(`"content":"`)[1]?.startsWith(BESIDE) === true;
  const meta = first.split(`"content":`, 1)[0] ?? "";
  let isHelperLine = /"step_index"\s*:\s*0\b/.test(meta) && /"source"\s*:\s*"SYSTEM"/.test(meta) && /"type"\s*:\s*"SYSTEM_MESSAGE"/.test(meta);
  if (!isHelperLine && head.includes("\n")) {
    try { const line = JSON.parse(first) as Json; isHelperLine = line["step_index"] === 0 && line["source"] === "SYSTEM" && line["type"] === "SYSTEM_MESSAGE"; } catch { /* truncated */ }
  }
  const is = isBeside || isHelperLine;
  if (is || head.includes("\n") || head.length > 500) {
    if (ignored.size > 1_000) ignored.clear();
    ignored.set(path, is);
  }
  return is;
}

/** By `root\0session`, whether conversation_summaries.db marks it as a helper; cached once a row exists, or by db mtime on miss. */
const helperDb = new Map<string, boolean | number>();
function isHelperInDb(root: string, session: string): boolean {
  const key = `${root}\0${session}`, known = helperDb.get(key);
  if (typeof known === "boolean") return known;
  const dbPath = join(root, "conversation_summaries.db");
  let mtime: number;
  try { mtime = statSync(dbPath).mtimeMs; } catch { return false; }
  if (known === mtime) return false;
  try {
    using list = new Database(dbPath, { readonly: true });
    const row = list.query<{ parent: string | null; depth: number | null }, [string]>("SELECT parent_conversation_id AS parent, nesting_depth AS depth FROM conversation_summaries WHERE conversation_id = ?").get(session);
    if (helperDb.size > 2_000) helperDb.clear();
    if (!row) { helperDb.set(key, mtime); return false; }
    const is = Boolean(row.parent || row.depth);
    helperDb.set(key, is);
    return is;
  } catch { return false; }
}

function helpersIn(home: string): Set<string> {
  try {
    using list = new Database(join(home, "conversation_summaries.db"), { readonly: true });
    const rows = list.query<{ id: string }, []>("SELECT conversation_id AS id FROM conversation_summaries WHERE parent_conversation_id != '' OR nesting_depth > 0").all();
    return new Set(rows.map(({ id }) => id));
  } catch { return new Set(); }
}

/** The conversation this pane's process locks now: a path, "" for unwritten, null for none, undefined when unknown. */
async function ownRecord(running: Running): Promise<string | null | undefined> {
  const found = await ownedLock(running, homeDir());
  if (found.status === "unknown") return undefined;
  if (found.status === "none") return null;
  const record = recordFromLock(found.lock);
  if (!record || isHelperInDb(record.root, record.session)) return undefined;
  if (!record.exists) return "";
  return await isIgnored(record.path) ? undefined : record.path;
}

/** The one this process locks or herdr names, then the newest of all: in Antigravity's own list, which knows the folders, one stands only later. */
const of: Records["of"] = async ({ session, folder, past, processes }) => {
  const home = homeDir(), dir = join(home, "brain");
  const own = !past && processes.length > 0 ? await ownRecord({ folder, processes, session }) : undefined;
  const here = past && inFolder(home, folder), helpers = helpersIn(home);
  const found = await Promise.all((await readdir(dir).catch(() => [])).filter((name) => (!here || here.has(name)) && !helpers.has(name)).map(async (name) => {
    const path = join(dir, name, LOG);
    return await lstat(path).then((file) => file.isFile() && file.nlink === 1 ? { path, at: name === session ? Infinity : file.mtimeMs } : null, () => null);
  }));
  const newest = found.flatMap((file) => file ?? []).sort((a, b) => b.at - a.at).slice(0, 60).map(({ path }) => path), skip = await Promise.all(newest.map(isIgnored));
  const list = newest.filter((_, i) => !skip[i]).slice(0, 40);
  return typeof own === "string" && own ? [own, ...list.filter((path) => path !== own)] : list;
};

/** `file:` and each folder it works in, in the list's words. */
function foldersIn(uris: string | null): string[] {
  try { return (JSON.parse(uris || "[]") as string[]).flatMap((uri) => uri.startsWith("file:") ? [fileURLToPath(uri)] : []); } catch { return []; }
}

/** On Windows letters are the same in either case, and so are `/` and `\\`. */
const same = (folder: string): string => process.platform === "win32" ? resolve(folder).toLowerCase() : folder;

function inFolder(home: string, folder: string): Set<string> {
  try {
    using list = new Database(join(home, "conversation_summaries.db"), { readonly: true });
    const rows = list.query<{ id: string; uris: string | null }, []>("SELECT conversation_id AS id, workspace_uris AS uris FROM conversation_summaries").all();
    return new Set(rows.filter(({ uris }) => foldersIn(uris).some((one) => same(one) === same(folder))).map(({ id }) => id));
  } catch { return new Set(); /* no such list yet */ }
}

/** Its folder is only in Antigravity's own list, which it writes later than the conversation. */
function about(record: string): Named | null {
  const resume = basename(join(record, "../../..")), home = join(record, "../../../../..");
  using list = new Database(join(home, "conversation_summaries.db"), { readonly: true });
  const row = list.query<Json, [string]>("SELECT * FROM conversation_summaries WHERE conversation_id = ?").get(resume), [folder, ...others] = foldersIn(row?.["workspace_uris"] ?? null);
  // a helper's has a parent
  return folder === undefined || row!["parent_conversation_id"] || row!["nesting_depth"] ? null : { resume, folder, others, title: row!["title"] };
}

/** Each line is a step. The answers to a step's calls are the steps right after it, in the order of the calls. */
function tell(line: Json): Told[] {
  const at = Date.parse(line["created_at"]) || null, step: number = line["step_index"];
  const words: string = line["content"] ?? "";
  const note = (text: unknown): Told[] => typeof text === "string" && text.trim() ? [{ type: "note", at, text: text.trim() }] : [];
  const failed = (error: unknown): Told[] => note(error).map((told) => ({ ...told, failed: true }));
  switch (line["type"]) {
    case "USER_INPUT": {
      const text = (/^<USER_REQUEST>([^]*)<\/USER_REQUEST>/.exec(words)?.[1] ?? words).trim();
      return text ? [{ type: "user", at, text, files: [] }] : [];
    }
    case "PLANNER_RESPONSE": return [
      ...line["thinking"]?.trim() ? [{ type: "thinking" as const, at, text: line["thinking"].trim() }] : [],
      ...words.trim() ? [{ type: "text" as const, at, text: words.trim() }] : [],
      ...((line["tool_calls"] ?? []) as Json[]).map((call, index): Told => ({ type: "call", at, call: String(step + 1 + index), name: call["name"], input: inputOf(call["args"] ?? {}), ...startsBy(call["name"], call["args"] ?? {}, at), ...EDITS.test(call["name"]) && { edits: [call["args"]?.Path] } })),
      ...failed(line["error"]),
      ...line["status"] === "CANCELED" ? [{ type: "note" as const, at, text: "Stopped", of: "stop" as const }, { type: "over" as const }] : line["tool_calls"]?.length ? [] : [{ type: "over" as const }],
      ...((line["tool_calls"] ?? []) as Json[]).flatMap((call) => changedBy(call, at)),
    ];
    // a command that goes on in the background is RUNNING, and has answered all the same
    case "GENERIC": return [{ type: "answer", call: String(step), ok: line["status"] === "RUNNING" ? null : line["status"] === "DONE" && !line["exit_code"], text: timeless(words) || (line["error"] ?? ""), background: startedBy(line["status"], words), makes: CREATED.test(timeless(words)), ...WAITS.test(timeless(words)) && { waits: true }, ...line["status"] === "DONE" && /^Created file\.$/m.test(words) && { edits: "added" as const } }, ...over(stoppedBy(words, at))];
    case "SYSTEM_MESSAGE": return over(endedBy(words, at));
    case "ERROR_MESSAGE": return failed(line["error"]);
    default: return [];
  }
}

type End = Extract<Told, { type: "ended" }>;
const over = (end: End | undefined): Told[] => end ? [end] : [];
/** What a call changes at once: the plan, or helpers that are stopped. */
const changedBy = ({ name, args }: Json, at: number | null): Told[] => name === "update_steps" ? planOf(at, args?.steps, "title") : name !== "manage_subagents" ? []
  : (args?.Action === "kill_all" ? [null] : args?.Action === "kill" ? args.ConversationIds as string[] : []).map((background) => ({ type: "ended", background, at, how: "cancelled" }));
/**
 * What a call says of what it starts. Nobody waits for a daemon, as a server is one and whatever comes back every few
 * minutes. A timer that waits for something else too is over without a word once that has come.
 */
const startsBy = (name: string, { IsDaemon, CronExpression, DurationSeconds }: Json, at: number | null): Pick<Extract<Told, { type: "call" }>, "apart" | "until"> => ({
  ...(IsDaemon === true || CronExpression) && { apart: true }, ...name === "schedule" && at !== null && DurationSeconds > 0 && { until: at + (Number(DurationSeconds) + 10) * 1_000 },
});
const CREATED = /^Created the following subagent:/;
/** A command or a timer, or a helper, also one that goes on by a message: only its first words say so, a file it read may hold the same. */
const startedBy = (status: string, words: string): string | undefined => (status === "RUNNING" ? /^Tool is running as a background task with task id: (\S+\/task-\d+)/ : /^(?:Created the following subagent:\s*\{[^]*?"conversationId"\s*:\s*|Message sent to )"([\da-f-]{36})"/).exec(timeless(words))?.[1];
/** It has stopped for the word of the others in its swarm. */
const WAITS = /^Waiting for a message that calls on you\b/;
/** What it stopped itself, or asked after and found ended. */
function stoppedBy(words: string, at: number | null): End | undefined {
  const [, stopped, asked, status = ""] = /^(?:Task "(\S+\/task-\d+)" cancell?ed|Task: (\S+\/task-\d+)\s+Status: (?!RUNNING)(\w+))/.exec(timeless(words)) ?? [], background = stopped ?? asked;
  return background ? { type: "ended", background, at, how: stopped || /^(?:CANCELL?ED|KILLED)$/.test(status) ? "cancelled" : /^(?:FAILED|ERROR)$/.test(status) ? "failed" : undefined } : undefined;
}
const timeless = (words: string): string => words.replace(/^(?:(?:Created|Completed) At:.*\n)+/, "");
/** What a message of its own to the model says has ended: all of it after a new start. */
function endedBy(words: string, at: number | null): End | undefined {
  const [, sender, text = ""] = /\[Message\][ \t]+(?:timestamp=\S+[ \t]+)?sender=(\S+)[ \t]+(?:priority=\S+[ \t]+)?content=([^]*)/.exec(words) ?? [];
  if (sender === "system") {
    if (/^\[Notice\] All your (?:subagents and )?background tasks have been stopped/.test(text)) return { type: "ended", background: null, at, how: "lost" };
    const [, idle, stopped, failed] = /^Subagent (?:([\da-f-]{36}) has gone idle|"?([\da-f-]{36})"? (?:was |has been )?(?:explicitly )?(?:killed|terminated|cancell?ed)|([\da-f-]{36}) (?:has )?(?:failed|errored))\b/.exec(text) ?? [];
    const helper = idle ?? stopped ?? failed ?? /^The subagent .{0,200}? with id "([\da-f-]{36})" encountered an error\b/.exec(text)?.[1];
    return helper ? { type: "ended", background: helper, at, how: idle ? undefined : stopped ? "cancelled" : "failed" } : undefined;
  }
  // a helper reports with a message of its own, and ends with that: of 57 real ones 51 did
  if (sender && /^[\da-f-]{36}$/.test(sender)) return { type: "ended", background: sender, at };
  if (!sender || !/\/task-\d+$/.test(sender) || /^Background command is still running after \d+s\b/.test(text)) return undefined;
  const [, end] = /^Task id "[^"]+" (was canceled|failed|finished)/.exec(text) ?? [];
  // the code stands in one of the first lines, after how long it took and what was left out
  return { type: "ended", background: sender, at, how: end === "was canceled" ? "cancelled" : end === "failed" || (/^(?:.*\n){1,7}?Command exited with code (-?\d+)/.exec(text)?.[1] ?? "0") !== "0" ? "failed" : undefined, ...!end && { rang: true } };
}

const EDITS = /^(?:write|edit)_file$/;
const inputOf = ({ CommandLine, Path, toolSummary, ...rest }: Json): Json => ({
  ...CommandLine === undefined ? {} : { command: CommandLine }, ...Path === undefined ? {} : { path: Path }, ...toolSummary === undefined ? {} : { description: toolSummary }, ...rest,
});

const kept = jsonlRecords({
  of, tell, about, steers: true,
  // going back to an earlier message counts on from its step
  place: (line) => ({ id: String(line["step_index"]), parent: line["step_index"] > 0 ? String(line["step_index"] - 1) : null, prompt: line["type"] === "USER_INPUT" }),
});
export const records: Records = {
  ...kept, anywhere: true, holds: true, own: ownRecord,
  async helper(record, task) {
    // the conversations of everybody lie side by side, and a helper writes to who made it, as that one writes to the helper
    const isIts = (await kept.work!(record, true)).made.has(task), path = join(record, "../../../..", task, LOG);
    return isIts && await stat(path).then(() => true, () => false) ? path : null;
  },
};
