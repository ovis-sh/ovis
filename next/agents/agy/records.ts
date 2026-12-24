import { Database } from "bun:sqlite";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Records } from "../agent.ts";
import { type Json, jsonlRecords, type Named, type Told } from "../jsonl.ts";

const HOME = join(homedir(), ".gemini", "antigravity-cli");
export const BRAIN = join(HOME, "brain");

/** How a side question begins: never the conversation of a pane, whatever words of one stand in it. */
export const BESIDE = "<ovis-side-question/>";
/** Whether it is one, by its path, once its first line is there. */
const beside = new Map<string, boolean>();
async function isBeside(path: string): Promise<boolean> {
  const known = beside.get(path);
  if (known !== undefined) return known;
  const head = await Bun.file(path).slice(0, 1_000).text().catch(() => ""), is = head.split(`"content":"<USER_REQUEST>\\n`)[1]?.startsWith(BESIDE) ?? false;
  if (is || head.length > 500) beside.set(path, is);
  return is;
}

/** The one herdr names, then the newest of all: in Antigravity's own list, which knows the folders, one stands only later. */
const of: Records["of"] = async ({ session, folder, past }) => {
  const here = past && inFolder(folder);
  const found = await Promise.all((await readdir(BRAIN).catch(() => [])).filter((name) => !here || here.has(name)).map(async (name) => {
    const path = join(BRAIN, name, ".system_generated", "logs", "transcript_full.jsonl");
    return await stat(path).then(({ mtimeMs }) => ({ path, at: name === session ? Infinity : mtimeMs }), () => null);
  }));
  const newest = found.flatMap((file) => file ?? []).sort((a, b) => b.at - a.at).slice(0, 60).map(({ path }) => path), aside = await Promise.all(newest.map(isBeside));
  return newest.filter((_, i) => !aside[i]).slice(0, 40);
};

/** `file:` and each folder it works in, in the list's words. */
function foldersIn(uris: string | null): string[] {
  try { return (JSON.parse(uris || "[]") as string[]).flatMap((uri) => uri.startsWith("file:") ? [fileURLToPath(uri)] : []); } catch { return []; }
}

/** On Windows letters are the same in either case, and so are `/` and `\\`. */
const same = (folder: string): string => process.platform === "win32" ? resolve(folder).toLowerCase() : folder;

function inFolder(folder: string): Set<string> {
  try {
    using list = new Database(join(HOME, "conversation_summaries.db"), { readonly: true });
    const rows = list.query<{ id: string; uris: string | null }, []>("SELECT conversation_id AS id, workspace_uris AS uris FROM conversation_summaries").all();
    return new Set(rows.filter(({ uris }) => foldersIn(uris).some((one) => same(one) === same(folder))).map(({ id }) => id));
  } catch { return new Set(); /* no such list yet */ }
}

/** Its folder is only in Antigravity's own list, which it writes later than the conversation. */
function about(record: string): Named | null {
  const resume = basename(join(record, "../../.."));
  using list = new Database(join(HOME, "conversation_summaries.db"), { readonly: true });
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
      ...line["tool_calls"]?.length ? [] : [{ type: "over" as const }],
      ...((line["tool_calls"] ?? []) as Json[]).flatMap(({ name, args }) => name !== "manage_subagents" ? [] : args?.Action === "kill_all" ? over(null) : args?.Action === "kill" ? (args.ConversationIds as string[]).flatMap(over) : []),
      // whatever it waited for, it goes on by now
      ...over(SWARM),
    ];
    // a command that goes on in the background is RUNNING, and has answered all the same
    case "GENERIC": return [{ type: "answer", call: String(step), ok: line["status"] === "RUNNING" ? null : line["status"] === "DONE" && !line["exit_code"], text: words || (line["error"] ?? ""), background: startedBy(line["status"], words), ...line["status"] === "DONE" && /^Created file\.$/m.test(words) && { edits: "added" as const } }, ...over(stoppedBy(words))];
    case "SYSTEM_MESSAGE": return over(endedBy(words));
    case "ERROR_MESSAGE": return failed(line["error"]);
    default: return [];
  }
}

const over = (background: string | null | undefined): Told[] => background === undefined ? [] : [{ type: "ended", background }];
/**
 * What a call says of what it starts. Nobody waits for a daemon, as a server is one and whatever comes back every few
 * minutes. A timer that waits for something else too is over without a word once that has come.
 */
const startsBy = (name: string, { Recipient, IsDaemon, CronExpression, DurationSeconds }: Json, at: number | null): Pick<Extract<Told, { type: "call" }>, "to" | "apart" | "until"> => ({
  ...name === "send_message" && { to: Recipient }, ...(IsDaemon === true || CronExpression) && { apart: true }, ...name === "schedule" && at !== null && DurationSeconds > 0 && { until: at + (Number(DurationSeconds) + 10) * 1_000 },
});
/** The word of the others in its swarm, which it stops for: not a task of its own, but no end of its work either. */
const SWARM = "swarm";
/** A command or a timer, or a helper: only its first words say so, a file it read may hold the same. */
const startedBy = (status: string, words: string): string | undefined => /^Waiting for a message that calls on you\b/.test(timeless(words)) ? SWARM
  : (status === "RUNNING" ? /^Tool is running as a background task with task id: (\S+\/task-\d+)/ : /^Created the following subagent:\s*\{[^]*?"conversationId"\s*:\s*"([\da-f-]{36})"/).exec(timeless(words))?.[1];
/** What it stopped itself, or asked after and found ended. */
const stoppedBy = (words: string): string | undefined => { const [, one, other] = /^(?:Task "(\S+\/task-\d+)" cancell?ed|Task: (\S+\/task-\d+)\s+Status: (?!RUNNING))/.exec(timeless(words)) ?? []; return one ?? other; };
const timeless = (words: string): string => words.replace(/^(?:(?:Created|Completed) At:.*\n)+/, "");
/** What a message of its own to the model says has ended: null for all of it, as after a new start. */
function endedBy(words: string): string | null | undefined {
  const [, sender, text = ""] = /\[Message\][ \t]+(?:timestamp=\S+[ \t]+)?sender=(\S+)[ \t]+(?:priority=\S+[ \t]+)?content=([^]*)/.exec(words) ?? [];
  if (sender === "system") return /^\[Notice\] All your (?:subagents and )?background tasks have been stopped/.test(text) ? null
    : /^Subagent "?([\da-f-]{36})"? (?:has gone idle|(?:was |has been )?(?:explicitly )?(?:killed|terminated|cancell?ed|failed|errored))\b/.exec(text)?.[1] ?? /^The subagent .{0,200}? with id "([\da-f-]{36})" encountered an error\b/.exec(text)?.[1];
  // a helper reports with a message of its own, and ends with that: of 57 real ones 51 did
  if (sender && /^[\da-f-]{36}$/.test(sender)) return sender;
  return sender && /\/task-\d+$/.test(sender) && !/^Background command is still running after \d+s\b/.test(text) ? sender : undefined;
}

const EDITS = /^(?:write|edit)_file$/;
const inputOf = ({ CommandLine, Path, toolSummary, ...rest }: Json): Json => ({
  ...CommandLine === undefined ? {} : { command: CommandLine }, ...Path === undefined ? {} : { path: Path }, ...toolSummary === undefined ? {} : { description: toolSummary }, ...rest,
});

export const records: Records = { ...jsonlRecords({
  of, tell, about, steers: true,
  // going back to an earlier message counts on from its step
  place: (line) => ({ id: String(line["step_index"]), parent: line["step_index"] > 0 ? String(line["step_index"] - 1) : null, prompt: line["type"] === "USER_INPUT" }),
}), anywhere: true };
