import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Records } from "../agent.ts";
import { type Json, jsonlRecords, type Told } from "../jsonl.ts";

export const BRAIN = join(homedir(), ".gemini", "antigravity-cli", "brain");

/** How a side question begins: never the conversation of a pane, whatever words of one stand in it. */
export const BESIDE = "<ovis-side-question/>";
/** Whether it is one, by its path, once its first line is there. */
const beside = new Map<string, boolean>();
async function isBeside(path: string): Promise<boolean> {
  const known = beside.get(path);
  if (known !== undefined) return known;
  const head = await Bun.file(path).slice(0, 1_000).text().catch(() => ""), is = head.includes(`"content":"<USER_REQUEST>\\n${BESIDE}`);
  if (is || head.length > 500) beside.set(path, is);
  return is;
}

/** The one herdr names, then the newest of all: Antigravity does not say in which folder a conversation was. */
const of: Records["of"] = async ({ session }) => {
  const found = await Promise.all((await readdir(BRAIN).catch(() => [])).map(async (name) => {
    const path = join(BRAIN, name, ".system_generated", "logs", "transcript_full.jsonl");
    return await stat(path).then(({ mtimeMs }) => ({ path, at: name === session ? Infinity : mtimeMs }), () => null);
  }));
  const newest = found.flatMap((file) => file ?? []).sort((a, b) => b.at - a.at).slice(0, 60).map(({ path }) => path), aside = await Promise.all(newest.map(isBeside));
  return newest.filter((_, i) => !aside[i]).slice(0, 40);
};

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
      ...((line["tool_calls"] ?? []) as Json[]).map((call, index): Told => ({ type: "call", at, call: String(step + 1 + index), name: call["name"], input: inputOf(call["args"] ?? {}), ...EDITS.test(call["name"]) && { edits: [call["args"]?.Path] } })),
      ...failed(line["error"]),
      ...line["tool_calls"]?.length ? [] : [{ type: "over" as const }],
    ];
    // a command that goes on in the background is RUNNING, and has answered all the same
    case "GENERIC": return [{ type: "answer", call: String(step), ok: line["status"] === "RUNNING" ? null : line["status"] === "DONE" && !line["exit_code"], text: words || (line["error"] ?? ""), ...line["status"] === "DONE" && /^Created file\.$/m.test(words) && { edits: "added" as const } }];
    case "ERROR_MESSAGE": return failed(line["error"]);
    default: return [];
  }
}

const EDITS = /^(?:write|edit)_file$/;
const inputOf = ({ CommandLine, Path, toolSummary, ...rest }: Json): Json => ({
  ...CommandLine === undefined ? {} : { command: CommandLine }, ...Path === undefined ? {} : { path: Path }, ...toolSummary === undefined ? {} : { description: toolSummary }, ...rest,
});

export const records = jsonlRecords({
  of, tell,
  // going back to an earlier message counts on from its step
  place: (line) => ({ id: String(line["step_index"]), parent: line["step_index"] > 0 ? String(line["step_index"] - 1) : null, prompt: line["type"] === "USER_INPUT" }),
});
