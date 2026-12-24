import { Database } from "bun:sqlite";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Records } from "../agent.ts";
import { type Json, jsonlRecords, type Named, planOf, type Told } from "../jsonl.ts";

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
      ...((line["tool_calls"] ?? []) as Json[]).map((call, index): Told => ({ type: "call", at, call: String(step + 1 + index), name: call["name"], input: inputOf(call["args"] ?? {}), ...call["name"] === "send_message" && { to: call["args"]?.Recipient }, ...EDITS.test(call["name"]) && { edits: [call["args"]?.Path] } })),
      ...((line["tool_calls"] ?? []) as Json[]).flatMap((call) => call["name"] === "update_steps" ? planOf(at, call["args"]?.steps, "title") : []),
      ...failed(line["error"]),
      ...line["tool_calls"]?.length ? [] : [{ type: "over" as const }],
    ];
    // a command that goes on in the background is RUNNING, and has answered all the same
    case "GENERIC": return [{ type: "answer", call: String(step), ok: line["status"] === "RUNNING" ? null : line["status"] === "DONE" && !line["exit_code"], text: words || (line["error"] ?? ""), background: startedBy(line["status"], words), ...line["status"] === "DONE" && /^Created file\.$/m.test(words) && { edits: "added" as const } }, ...over(stoppedBy(words, at))];
    case "SYSTEM_MESSAGE": return over(endedBy(words, at));
    case "ERROR_MESSAGE": return failed(line["error"]);
    default: return [];
  }
}

type End = Extract<Told, { type: "ended" }>;
const over = (end: End | undefined): Told[] => end ? [end] : [];
/** A command or a timer, or a helper: only its first words say so, a file it read may hold the same. */
const startedBy = (status: string, words: string): string | undefined => (status === "RUNNING" ? /^Tool is running as a background task with task id: (\S+\/task-\d+)/ : /^Created the following subagent:\s*\{[^]*?"conversationId"\s*:\s*"([\da-f-]{36})"/).exec(timeless(words))?.[1];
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
    if (text.startsWith("[Notice] All your subagents and background tasks have been stopped")) return { type: "ended", background: null, at, how: "lost" };
    const [, helper, how] = /^Subagent ([\da-f-]{36}) (?:has gone idle|(?:was |has been )?(killed|terminated|cancell?ed|failed|errored))\b/.exec(text) ?? [];
    return helper ? { type: "ended", background: helper, at, how: !how ? undefined : /^(?:failed|errored)$/.test(how) ? "failed" : "cancelled" } : undefined;
  }
  if (!sender || !/\/task-\d+$/.test(sender) || /^Background command is still running after \d+s\b/.test(text)) return undefined;
  return { type: "ended", background: sender, at, how: /^Task id "[^"]+" was canceled/.test(text) ? "cancelled" : /^Task id "[^"]+" finished with result:\s*Command exited with code [1-9]/.test(text) ? "failed" : undefined };
}

const EDITS = /^(?:write|edit)_file$/;
const inputOf = ({ CommandLine, Path, toolSummary, ...rest }: Json): Json => ({
  ...CommandLine === undefined ? {} : { command: CommandLine }, ...Path === undefined ? {} : { path: Path }, ...toolSummary === undefined ? {} : { description: toolSummary }, ...rest,
});

export const records: Records = { ...jsonlRecords({
  of, tell, about,
  // going back to an earlier message counts on from its step
  place: (line) => ({ id: String(line["step_index"]), parent: line["step_index"] > 0 ? String(line["step_index"] - 1) : null, prompt: line["type"] === "USER_INPUT" }),
}), anywhere: true };
